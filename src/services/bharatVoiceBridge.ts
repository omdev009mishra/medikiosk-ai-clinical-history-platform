import {
  AudioRecorder,
  ContinuousAudioRecorder,
  ContinuousRecordingResult,
  SpeechService,
  getExtensionFromMimeType,
} from './speech';
import { getApiBaseUrl } from './api';

export interface VoiceCapabilities {
  speechRecognition: boolean;
  speechSynthesis: boolean;
  mediaRecorder: boolean;
  statusNoticeEn: string;
  statusNoticeHi: string;
}

export interface SingleTurnVoiceHandle {
  stop: () => void;
  abort: () => void;
}

export type AsrProviderId = 'ai4bharat_indic_conformer' | 'browser_web_speech' | 'text_fallback';

export type AsrErrorCode =
  | 'not-allowed'
  | 'audio-capture'
  | 'network'
  | 'unsupported'
  | 'aborted'
  | 'unknown';

export interface AsrTurnCallbacks {
  onListeningStart?: () => void;
  onInterim?: (text: string) => void;
  onFinal?: (result: {
    transcript: string;
    confidence?: number;
    provider: AsrProviderId;
    language: string;
  }) => void;
  onEmptyOrSilence?: (reason: 'no-speech' | 'empty') => void;
  onError?: (err: { code: AsrErrorCode; message: string }) => void;
}

const BCP47_LANGUAGE_MAP: Record<string, string> = {
  hi: 'hi-IN',
  hinglish: 'hi-IN',
  'hi-en': 'hi-IN',
  'en-hi': 'hi-IN',
  en: 'en-IN',
  mr: 'mr-IN',
  bn: 'bn-IN',
  ta: 'ta-IN',
  te: 'te-IN',
  gu: 'gu-IN',
  pa: 'pa-IN',
  kn: 'kn-IN',
  ml: 'ml-IN',
  ur: 'ur-IN',
};

function normalizeRecognitionLang(language: string): {
  speechServiceArg: string;
  bcp47: string;
  apiLanguage: string;
} {
  const normalized = (language || 'en').trim().toLowerCase();
  if (normalized === 'hinglish' || normalized === 'hi-en' || normalized === 'en-hi') {
    return { speechServiceArg: 'hi', bcp47: 'hi-IN', apiLanguage: 'hinglish' };
  }
  const shortCode = normalized.split(/[-_]/)[0] || 'en';
  const bcp47 = BCP47_LANGUAGE_MAP[normalized] || BCP47_LANGUAGE_MAP[shortCode] || (normalized.includes('-') ? language.trim() : 'en-IN');
  const speechServiceArg = shortCode === 'hi' ? 'hi' : 'en';
  return { speechServiceArg, bcp47, apiLanguage: shortCode };
}

function mapRecognitionError(err: unknown): string {
  const rawCode =
    typeof err === 'string'
      ? err
      : (err as any)?.error || (err as any)?.message || 'speech-recognition-error';

  switch (rawCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Please allow microphone access or type your response.';
    case 'no-speech':
      return 'No speech was detected. Please try speaking again or type your response.';
    case 'audio-capture':
      return 'No microphone was found. Please check your microphone or type your response.';
    case 'network':
      return 'Browser speech recognition requires network connectivity. Please type your response.';
    case 'language-not-supported':
      return 'Selected language is not supported by browser speech recognition.';
    case 'aborted':
      return 'Voice recognition was aborted.';
    default:
      return String(rawCode);
  }
}

function mapToAsrErrorCode(err: unknown): AsrErrorCode {
  const rawCode =
    typeof err === 'string'
      ? err
      : (err as any)?.error || (err as any)?.code || (err as any)?.name || '';
  const lowerMsg = String((err as any)?.message || err || '').toLowerCase();

  switch (rawCode) {
    case 'not-allowed':
    case 'service-not-allowed':
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'not-allowed';
    case 'audio-capture':
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'NotReadableError':
    case 'TrackStartError':
      return 'audio-capture';
    case 'network':
    case 'NETWORK_ERROR':
    case 'SPEECH_SERVICE_UNAVAILABLE':
    case 'ENDPOINT_UNREACHABLE':
      return 'network';
    case 'language-not-supported':
    case 'NOT_CONFIGURED':
      return 'unsupported';
    case 'aborted':
    case 'AbortError':
      return 'aborted';
    default:
      if (lowerMsg.includes('permission') || lowerMsg.includes('denied') || lowerMsg.includes('security')) {
        return 'not-allowed';
      }
      if (lowerMsg.includes('no microphone') || lowerMsg.includes('busy')) {
        return 'audio-capture';
      }
      if (lowerMsg.includes('not supported') || lowerMsg.includes('secure context')) {
        return 'unsupported';
      }
      if (lowerMsg.includes('network') || lowerMsg.includes('connect') || lowerMsg.includes('unavailable')) {
        return 'network';
      }
      return 'unknown';
  }
}

class TurnAudioRecorder extends ContinuousAudioRecorder {
  private aborted = false;
  private resolveAbort: (() => void) | null = null;
  private onMicReady?: () => void;

  constructor(onMicReady?: () => void) {
    super();
    this.onMicReady = onMicReady;
  }

  override async start(): Promise<boolean> {
    const started = await super.start();
    if (started && !this.aborted) {
      this.onMicReady?.();
    }
    return started;
  }

  async recordUntilSilence(): Promise<ContinuousRecordingResult | null> {
    const abortPromise = new Promise<null>((resolve) => {
      this.resolveAbort = () => resolve(null);
    });
    return Promise.race([this.startContinuousListening(), abortPromise]);
  }

  abort(): void {
    if (this.aborted) return;
    this.aborted = true;
    this.cleanupAudioDetection();
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.onstop = null;
        this.mediaRecorder.stop();
      } catch {
        // Ignore if MediaRecorder is already inactive
      }
    }
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    this.resolveAbort?.();
    this.resolveAbort = null;
  }
}

/**
 * Detects browser speech recognition, speech synthesis, and MediaRecorder
 * capabilities without fabricating unsupported features.
 */
export function detectVoiceCapabilities(): VoiceCapabilities {
  const speechRecognition = SpeechService.isRecognitionSupported();
  const speechSynthesis =
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    Boolean(window.speechSynthesis);
  const mediaRecorder = AudioRecorder.isRecordingSupported();

  if (!speechRecognition) {
    return {
      speechRecognition,
      speechSynthesis,
      mediaRecorder,
      statusNoticeEn: 'Browser voice input is unavailable in this browser.',
      statusNoticeHi: 'इस ब्राउज़र में वॉइस इनपुट उपलब्ध नहीं है। कृपया टाइप करें या विकल्प चुनें।',
    };
  }

  return {
    speechRecognition,
    speechSynthesis,
    mediaRecorder,
    statusNoticeEn: speechSynthesis
      ? 'Browser voice input and speech output are ready.'
      : 'Browser voice input is ready; speech output is unavailable in this browser.',
    statusNoticeHi: speechSynthesis
      ? 'ब्राउज़र वॉइस इनपुट और स्पीच आउटपुट तैयार हैं।'
      : 'ब्राउज़र वॉइस इनपुट तैयार है; इस ब्राउज़र में स्पीच आउटपुट उपलब्ध नहीं है।',
  };
}

/**
 * Starts a single-turn Web Speech recognition session wrapping SpeechService.createRecognition()
 * with immediate TTS barge-in via SpeechService.stopSpeaking() before listening begins.
 */
export function startSingleTurnVoiceRecognition(
  language: string,
  onInterim?: (transcript: string) => void,
  onFinal?: (transcript: string) => void,
  onError?: (error: string) => void
): SingleTurnVoiceHandle | null {
  SpeechService.stopSpeaking();

  if (!SpeechService.isRecognitionSupported()) {
    onError?.('Browser voice input is unavailable in this browser.');
    return null;
  }

  const { speechServiceArg, bcp47 } = normalizeRecognitionLang(language);

  let latestTranscript = '';
  let hasFinalized = false;
  let handledViaEvent = false;
  let stoppedByCaller = false;

  const rec = SpeechService.createRecognition(
    speechServiceArg,
    (text: string) => {
      const trimmed = (text || '').trim();
      if (!trimmed) return;
      latestTranscript = trimmed;
      if (!handledViaEvent) {
        onInterim?.(trimmed);
      }
    },
    (err: unknown) => {
      const rawCode = typeof err === 'string' ? err : (err as any)?.error || (err as any)?.message;
      if (rawCode === 'aborted' && stoppedByCaller) return;
      onError?.(mapRecognitionError(err));
    }
  );

  if (!rec) {
    onError?.('Browser voice input is unavailable in this browser.');
    return null;
  }

  rec.lang = bcp47;

  const baseOnResult = rec.onresult;
  rec.onresult = (event: any) => {
    handledViaEvent = true;
    if (typeof baseOnResult === 'function') {
      baseOnResult(event);
    }

    const results = event?.results;
    if (!results) return;

    let transcript = '';
    let isFinal = false;
    for (let i = 0; i < results.length; i += 1) {
      const item = results[i];
      if (item?.[0]?.transcript) {
        transcript += item[0].transcript;
      }
      if (item?.isFinal) {
        isFinal = true;
      }
    }

    const trimmed = transcript.trim();
    if (!trimmed) return;
    latestTranscript = trimmed;

    if (isFinal) {
      if (!hasFinalized) {
        hasFinalized = true;
        onFinal?.(trimmed);
      }
    } else {
      onInterim?.(trimmed);
    }
  };

  const baseOnEnd = rec.onend;
  rec.onend = () => {
    if (typeof baseOnEnd === 'function') {
      baseOnEnd();
    }
    if (!hasFinalized && latestTranscript) {
      hasFinalized = true;
      onFinal?.(latestTranscript);
    }
  };

  try {
    rec.start();
  } catch (err: any) {
    onError?.(err?.message || 'Unable to start browser voice recognition.');
    return null;
  }

  return {
    stop: () => {
      stoppedByCaller = true;
      try {
        rec.stop();
      } catch {
        // Ignore if recognition is already inactive
      }
    },
    abort: () => {
      stoppedByCaller = true;
      try {
        rec.abort();
      } catch {
        // Ignore if recognition is already aborted
      }
    },
  };
}

/**
 * Single-session hands-free ASR controller supporting honest provider routing:
 * - 'ai4bharat_indic_conformer' ONLY when localIndicAsrReady === true
 * - 'browser_web_speech' when Web SpeechRecognition is available
 * - 'text_fallback' otherwise
 */
export class HandsFreeAsrController {
  public activeProvider: AsrProviderId;
  private localIndicAsrReady: boolean;
  private listening = false;
  private turnSeq = 0;
  private activeRecognition: any = null;
  private activeRecorder: TurnAudioRecorder | null = null;
  private activeUploadAbort: AbortController | null = null;
  private stoppedByCaller = false;
  private abortedByCaller = false;

  constructor(options?: { localIndicAsrReady?: boolean } | boolean) {
    if (typeof options === 'boolean') {
      this.localIndicAsrReady = options === true;
    } else {
      this.localIndicAsrReady = options?.localIndicAsrReady === true;
    }
    this.activeProvider = this.resolveActiveProvider();
  }

  private resolveActiveProvider(): AsrProviderId {
    if (this.localIndicAsrReady === true) {
      return 'ai4bharat_indic_conformer';
    }
    if (SpeechService.isRecognitionSupported()) {
      return 'browser_web_speech';
    }
    return 'text_fallback';
  }

  setLocalIndicAsrReady(ready: boolean): AsrProviderId {
    this.localIndicAsrReady = ready === true;
    this.activeProvider = this.resolveActiveProvider();
    return this.activeProvider;
  }

  getActiveProvider(): AsrProviderId {
    this.activeProvider = this.resolveActiveProvider();
    return this.activeProvider;
  }

  isListening(): boolean {
    return this.listening;
  }

  stopTurn(): void {
    this.stoppedByCaller = true;
    if (this.activeRecorder) {
      this.activeRecorder.stopListening();
    }
    if (this.activeRecognition) {
      try {
        this.activeRecognition.stop();
      } catch {
        // Ignore if recognition is already inactive
      }
    }
  }

  abortTurn(): void {
    this.turnSeq += 1;
    this.abortedByCaller = true;
    this.stoppedByCaller = true;
    this.listening = false;

    if (this.activeUploadAbort) {
      this.activeUploadAbort.abort();
      this.activeUploadAbort = null;
    }

    if (this.activeRecorder) {
      this.activeRecorder.abort();
      this.activeRecorder = null;
    }

    if (this.activeRecognition) {
      const rec = this.activeRecognition;
      this.activeRecognition = null;
      try {
        rec.abort();
      } catch {
        // Ignore if recognition is already aborted
      }
    }
  }

  startTurn(language: string, callbacks: AsrTurnCallbacks = {}): void {
    // Strictly enforce one active recognition session at a time
    this.abortTurn();

    const myTurnSeq = this.turnSeq;
    this.stoppedByCaller = false;
    this.abortedByCaller = false;

    const provider = this.getActiveProvider();
    const { speechServiceArg, bcp47, apiLanguage } = normalizeRecognitionLang(language);

    // Immediate TTS barge-in before opening microphone
    SpeechService.stopSpeaking();

    if (provider === 'text_fallback') {
      this.listening = false;
      callbacks.onError?.({
        code: 'unsupported',
        message: 'Voice recognition is unavailable in this browser. Please type your response.',
      });
      return;
    }

    if (provider === 'ai4bharat_indic_conformer') {
      void this.runIndicConformerTurn(myTurnSeq, bcp47, apiLanguage, callbacks);
      return;
    }

    this.runWebSpeechTurn(myTurnSeq, speechServiceArg, bcp47, callbacks);
  }

  private runWebSpeechTurn(
    myTurnSeq: number,
    speechServiceArg: string,
    bcp47: string,
    callbacks: AsrTurnCallbacks
  ): void {
    if (!SpeechService.isRecognitionSupported()) {
      this.listening = false;
      callbacks.onError?.({
        code: 'unsupported',
        message: 'Browser voice input is unavailable in this browser.',
      });
      return;
    }

    let latestTranscript = '';
    let latestConfidence: number | undefined;
    let hasFinalized = false;
    let handledTerminal = false;
    let didNotifyStart = false;

    const rec = SpeechService.createRecognition(
      speechServiceArg,
      () => {
        // Handled cleanly via rec.onresult below so confidence and finality are preserved
      },
      () => {
        // Handled cleanly via rec.onerror below
      }
    );

    if (!rec) {
      this.listening = false;
      callbacks.onError?.({
        code: 'unsupported',
        message: 'Browser voice input is unavailable in this browser.',
      });
      return;
    }

    rec.lang = bcp47;
    this.activeRecognition = rec;
    this.listening = true;

    const notifyStartOnce = () => {
      if (myTurnSeq !== this.turnSeq || didNotifyStart) return;
      didNotifyStart = true;
      callbacks.onListeningStart?.();
    };

    rec.onstart = () => {
      notifyStartOnce();
    };

    rec.onresult = (event: any) => {
      if (myTurnSeq !== this.turnSeq) return;
      notifyStartOnce();

      const results = event?.results;
      if (!results) return;

      let transcript = '';
      let isFinal = false;
      let confSum = 0;
      let confCount = 0;

      for (let i = 0; i < results.length; i += 1) {
        const item = results[i];
        const alt = item?.[0];
        if (alt?.transcript) {
          transcript += alt.transcript;
        }
        if (item?.isFinal) {
          isFinal = true;
          if (typeof alt?.confidence === 'number' && Number.isFinite(alt.confidence) && alt.confidence > 0) {
            confSum += alt.confidence;
            confCount += 1;
          }
        }
      }

      const trimmed = transcript.trim();
      if (!trimmed) {
        return;
      }

      latestTranscript = trimmed;
      if (confCount > 0) {
        latestConfidence = Number((confSum / confCount).toFixed(4));
      }

      if (isFinal) {
        if (!hasFinalized) {
          hasFinalized = true;
          handledTerminal = true;
          this.listening = false;
          if (this.activeRecognition === rec) {
            this.activeRecognition = null;
          }
          callbacks.onFinal?.({
            transcript: trimmed,
            confidence: latestConfidence,
            provider: 'browser_web_speech',
            language: bcp47,
          });
        }
      } else {
        callbacks.onInterim?.(trimmed);
      }
    };

    rec.onerror = (err: unknown) => {
      if (myTurnSeq !== this.turnSeq) return;
      this.listening = false;
      if (this.activeRecognition === rec) {
        this.activeRecognition = null;
      }

      const rawCode =
        typeof err === 'string'
          ? err
          : (err as any)?.error || (err as any)?.message || 'unknown';

      if (rawCode === 'no-speech') {
        if (!hasFinalized && !handledTerminal) {
          handledTerminal = true;
          callbacks.onEmptyOrSilence?.('no-speech');
        }
        return;
      }

      if (rawCode === 'aborted' && (this.abortedByCaller || this.stoppedByCaller)) {
        handledTerminal = true;
        return;
      }

      if (!handledTerminal) {
        handledTerminal = true;
        callbacks.onError?.({
          code: mapToAsrErrorCode(err),
          message: mapRecognitionError(err),
        });
      }
    };

    rec.onend = () => {
      if (myTurnSeq !== this.turnSeq) return;
      this.listening = false;
      if (this.activeRecognition === rec) {
        this.activeRecognition = null;
      }

      if (hasFinalized || handledTerminal) {
        return;
      }

      if (latestTranscript) {
        hasFinalized = true;
        handledTerminal = true;
        callbacks.onFinal?.({
          transcript: latestTranscript,
          confidence: latestConfidence,
          provider: 'browser_web_speech',
          language: bcp47,
        });
      } else if (!this.abortedByCaller) {
        handledTerminal = true;
        callbacks.onEmptyOrSilence?.('empty');
      }
    };

    try {
      rec.start();
    } catch (err: any) {
      if (myTurnSeq !== this.turnSeq) return;
      this.listening = false;
      this.activeRecognition = null;
      callbacks.onError?.({
        code: mapToAsrErrorCode(err),
        message: err?.message || 'Unable to start browser voice recognition.',
      });
    }
  }

  private async runIndicConformerTurn(
    myTurnSeq: number,
    bcp47: string,
    apiLanguage: string,
    callbacks: AsrTurnCallbacks
  ): Promise<void> {
    if (!AudioRecorder.isRecordingSupported()) {
      this.listening = false;
      callbacks.onError?.({
        code: 'unsupported',
        message: 'Microphone recording is not supported in this browser environment.',
      });
      return;
    }

    const recorder = new TurnAudioRecorder(() => {
      if (myTurnSeq !== this.turnSeq) return;
      callbacks.onListeningStart?.();
    });
    this.activeRecorder = recorder;
    this.listening = true;

    let recording: ContinuousRecordingResult | null = null;
    try {
      recording = await recorder.recordUntilSilence();
    } catch (err: any) {
      if (myTurnSeq !== this.turnSeq) return;
      this.listening = false;
      if (this.activeRecorder === recorder) {
        this.activeRecorder = null;
      }
      callbacks.onError?.({
        code: mapToAsrErrorCode(err),
        message: err?.message || 'Unable to access microphone.',
      });
      return;
    }

    if (myTurnSeq !== this.turnSeq || !recording) {
      return;
    }

    this.listening = false;
    if (this.activeRecorder === recorder) {
      this.activeRecorder = null;
    }

    if (!recording.hasSpoken || !recording.blob || recording.blob.size === 0 || recording.reason === 'NO_SPEECH') {
      callbacks.onEmptyOrSilence?.('no-speech');
      return;
    }

    const uploadAbort = new AbortController();
    this.activeUploadAbort = uploadAbort;

    try {
      const formData = new FormData();
      const ext = getExtensionFromMimeType(recording.mimeType || recording.blob.type || 'audio/webm');
      const fileName = recording.fileName || `recording.${ext}`;
      formData.append('audio', recording.blob, fileName);
      formData.append('language', apiLanguage);

      const res = await fetch(`${getApiBaseUrl()}/speech/transcribe`, {
        method: 'POST',
        credentials: 'include',
        body: formData,
        signal: uploadAbort.signal,
      });

      if (myTurnSeq !== this.turnSeq) return;

      const payload: any = await res.json().catch(() => ({}));

      if (!res.ok || payload?.success === false) {
        const errCode = payload?.error?.code;
        const serverMessage = payload?.error?.message;

        if (res.status === 503 || errCode === 'SPEECH_SERVICE_UNAVAILABLE' || errCode === 'ENDPOINT_UNREACHABLE') {
          callbacks.onError?.({
            code: 'network',
            message:
              serverMessage ||
              'AI4Bharat speech transcription service is currently unavailable (503). Please use Browser Voice or type your response.',
          });
          return;
        }

        if (errCode === 'NOT_CONFIGURED') {
          callbacks.onError?.({
            code: 'unsupported',
            message: serverMessage || 'AI4Bharat speech recognition is not configured.',
          });
          return;
        }

        callbacks.onError?.({
          code: res.status >= 500 ? 'network' : mapToAsrErrorCode(errCode || serverMessage),
          message: serverMessage || `Speech transcription failed (${res.status}).`,
        });
        return;
      }

      const rawTranscript = String(
        payload?.data?.normalizedTranscript ||
          payload?.data?.transcript ||
          payload?.data?.text ||
          ''
      ).trim();

      if (!rawTranscript) {
        callbacks.onEmptyOrSilence?.('empty');
        return;
      }

      const rawConfidence = payload?.data?.confidence;
      const confidence =
        typeof rawConfidence === 'number' && Number.isFinite(rawConfidence) && rawConfidence > 0
          ? rawConfidence
          : undefined;

      callbacks.onFinal?.({
        transcript: rawTranscript,
        confidence,
        provider: 'ai4bharat_indic_conformer',
        language: bcp47,
      });
    } catch (err: any) {
      if (myTurnSeq !== this.turnSeq) return;
      if (err?.name === 'AbortError' && this.abortedByCaller) {
        return;
      }
      callbacks.onError?.({
        code: err?.name === 'AbortError' ? 'aborted' : 'network',
        message: 'Could not connect to AI4Bharat speech transcription service.',
      });
    } finally {
      if (this.activeUploadAbort === uploadAbort) {
        this.activeUploadAbort = null;
      }
    }
  }
}
