export type InterviewMachineState =
  | 'IDLE'
  | 'INITIALIZING'
  | 'SPEAKING'
  | 'LISTENING'
  | 'PROCESSING'
  | 'WAITING_FOR_CLARIFICATION'
  | 'CONFIRMING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'ERROR';

export type InterviewLanguage = 'hi' | 'en' | 'hinglish';

export interface ChatMessage {
  role: 'PATIENT' | 'ASSISTANT';
  content: string;
  timestamp: string;
}

export interface InterviewOptionItem {
  id: string;
  label: string;
  value: string;
}

export interface InterviewSnapshot {
  state: InterviewMachineState;
  language: InterviewLanguage;
  encounterId: string;
  currentQuestion: string;
  options: Array<{ id: string; label: string; value: string }>;
  messages: ChatMessage[];
  interimTranscript: string;
  lastTranscript: string;
  ttsProvider: string;
  asrProvider: string;
  isSpeakerMuted: boolean;
  isMicMuted: boolean;
  speechRate: number;
  selectedVoice: string;
  structuredHistory: Record<string, any>;
  awaitingConfirmation: boolean;
  confirmationSummary: string;
  emergencyData: { detected: boolean; alert?: any; message?: string } | null;
  error: { code: string; message: string; recoverable: boolean } | null;
  statusNotice: string;
}

export interface VoiceInterviewDeps {
  unlockAudio: () => Promise<boolean>;
  tts: {
    speak: (
      text: string,
      opts: { language: string; voice?: string; rate?: number; muted?: boolean }
    ) => Promise<{
      played: boolean;
      provider: string;
      usedFallback: boolean;
      cancelled?: boolean;
      error?: string;
    }>;
    stopAll: () => void;
    getActiveProvider?: () => string;
  };
  asr: {
    startTurn: (
      language: string,
      callbacks: {
        onInterim?: (t: string) => void;
        onFinal?: (res: { transcript: string; confidence?: number; provider: string }) => void;
        onEmptyOrSilence?: (reason: 'no-speech' | 'empty') => void;
        onError?: (err: { code: string; message: string }) => void;
      }
    ) => boolean | Promise<boolean>;
    stopTurn: () => void;
    abortTurn: () => void;
    getActiveProvider?: () => string;
  };
  api: {
    startInterview: (encounterId: string, language: string) => Promise<any>;
    respondInterview: (encounterId: string, answer: string, language: string) => Promise<any>;
    confirmOrCorrect: (encounterId: string, payload: any) => Promise<any>;
    completeInterview: (encounterId: string) => Promise<any>;
  };
  echoGuardDelayMs?: number;
  maxSilentRetries?: number;
}

export interface VoiceInterviewControllerOptions {
  language?: InterviewLanguage;
  isSpeakerMuted?: boolean;
  isMicMuted?: boolean;
  speechRate?: number;
  selectedVoice?: string;
}

export interface ConfirmOrCorrectInput {
  action: 'confirm' | 'correct' | 'repeat';
  field?: string;
  value?: string;
  transcript?: string;
}

const DEFAULT_ECHO_GUARD_DELAY_MS = 250;
const DEFAULT_MAX_SILENT_RETRIES = 2;
const DUPLICATE_TRANSCRIPT_WINDOW_MS = 3000;

function getLocalizedText(
  language: InterviewLanguage,
  texts: { en: string; hi: string; hinglish?: string }
): string {
  if (language === 'hi') return texts.hi;
  if (language === 'hinglish') return texts.hinglish || texts.hi;
  return texts.en;
}

function unwrapApiResponse(raw: any): { ok: boolean; data: Record<string, any>; errorMessage?: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, data: {}, errorMessage: 'Invalid response from interview server.' };
  }
  if (raw.success === false) {
    return {
      ok: false,
      data: raw.data && typeof raw.data === 'object' ? raw.data : {},
      errorMessage: raw.error?.message || raw.message || 'Interview request failed.',
    };
  }
  const data = raw.data && typeof raw.data === 'object' ? raw.data : raw;
  return { ok: true, data };
}

function normalizeOptions(rawOptions: unknown): InterviewOptionItem[] {
  if (!Array.isArray(rawOptions)) return [];
  return rawOptions
    .map((item, idx) => {
      if (typeof item === 'string') {
        const trimmed = item.trim();
        if (!trimmed) return null;
        return { id: `opt_${idx}`, label: trimmed, value: trimmed };
      }
      if (item && typeof item === 'object') {
        const obj = item as Record<string, any>;
        const label = String(obj.label ?? obj.value ?? obj.id ?? '').trim();
        const value = String(obj.value ?? obj.label ?? obj.id ?? '').trim();
        if (!label && !value) return null;
        return {
          id: String(obj.id || `opt_${idx}`),
          label: label || value,
          value: value || label,
        };
      }
      return null;
    })
    .filter((v): v is InterviewOptionItem => v !== null);
}

function extractReplyText(payload: Record<string, any>): string {
  const candidates = [
    payload.readBackMessage,
    payload.nextQuestion,
    payload.aiResponse?.question,
    payload.aiResponse?.message,
    payload.question?.question,
    payload.question?.text,
    payload.assistantMessage,
    payload.message,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim();
    }
  }
  return '';
}

function mapAsrErrorMessage(
  code: string,
  fallbackMessage: string,
  language: InterviewLanguage
): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return getLocalizedText(language, {
        en: 'Microphone permission was denied. Please allow microphone access or type your answer below.',
        hi: 'माइक्रोफ़ोन की अनुमति नहीं मिली। कृपया माइक की अनुमति दें या नीचे टाइप करके जवाब दें।',
      });
    case 'audio-capture':
      return getLocalizedText(language, {
        en: 'No microphone was detected. Please check your microphone or type your answer below.',
        hi: 'माइक्रोफ़ोन नहीं मिला। कृपया माइक जांचें या नीचे टाइप करके जवाब दें।',
      });
    case 'unsupported':
      return getLocalizedText(language, {
        en: 'Voice recognition is not supported in this browser. You can continue by typing your answers below.',
        hi: 'इस ब्राउज़र में वॉइस इनपुट उपलब्ध नहीं है। आप नीचे टाइप करके बातचीत जारी रख सकते हैं।',
      });
    case 'network':
      return getLocalizedText(language, {
        en: 'Network error during voice recognition. Please try again or type your answer below.',
        hi: 'वॉइस पहचान के दौरान नेटवर्क समस्या आई। कृपया फिर से कोशिश करें या नीचे टाइप करें।',
      });
    default:
      return (
        fallbackMessage ||
        getLocalizedText(language, {
          en: 'Voice input encountered an issue. Please tap retry or type your answer below.',
          hi: 'वॉइस इनपुट में समस्या आई। कृपया फिर से कोशिश करें या नीचे टाइप करें।',
        })
      );
  }
}

export class VoiceInterviewController {
  private readonly deps: VoiceInterviewDeps;
  private readonly echoGuardDelayMs: number;
  private readonly maxSilentRetries: number;
  private readonly listeners = new Set<(snapshot: InterviewSnapshot) => void>();

  private snapshot: InterviewSnapshot;
  private sessionToken = 0;
  private mediaToken = 0;
  private turnCounter = 0;
  private silentRetryCount = 0;
  private readonly spokenTurnKeys = new Set<string>();

  private echoGuardTimer: ReturnType<typeof setTimeout> | null = null;
  private resolveEchoGuardWait: ((completed: boolean) => void) | null = null;

  private lastRecognizedNormalized = '';
  private lastRecognizedAt = 0;

  private pausedFromState: InterviewMachineState | null = null;
  private wasAwaitingConfirmationBeforePause = false;
  private isHandlingAsrAbort = false;

  constructor(
    encounterId: string,
    deps: VoiceInterviewDeps,
    options: VoiceInterviewControllerOptions = {}
  ) {
    this.deps = deps;
    this.echoGuardDelayMs =
      typeof deps.echoGuardDelayMs === 'number' && deps.echoGuardDelayMs >= 0
        ? deps.echoGuardDelayMs
        : DEFAULT_ECHO_GUARD_DELAY_MS;
    this.maxSilentRetries =
      typeof deps.maxSilentRetries === 'number' && deps.maxSilentRetries >= 0
        ? deps.maxSilentRetries
        : DEFAULT_MAX_SILENT_RETRIES;

    this.snapshot = {
      state: 'IDLE',
      language: options.language || 'en',
      encounterId,
      currentQuestion: '',
      options: [],
      messages: [],
      interimTranscript: '',
      lastTranscript: '',
      ttsProvider: deps.tts.getActiveProvider?.() || 'none',
      asrProvider: deps.asr.getActiveProvider?.() || 'none',
      isSpeakerMuted: Boolean(options.isSpeakerMuted),
      isMicMuted: Boolean(options.isMicMuted),
      speechRate: typeof options.speechRate === 'number' ? options.speechRate : 1.0,
      selectedVoice: options.selectedVoice || '',
      structuredHistory: {},
      awaitingConfirmation: false,
      confirmationSummary: '',
      emergencyData: null,
      error: null,
      statusNotice: '',
    };
  }

  getSnapshot(): InterviewSnapshot {
    return {
      ...this.snapshot,
      options: this.snapshot.options.map((opt) => ({ ...opt })),
      messages: this.snapshot.messages.map((msg) => ({ ...msg })),
      structuredHistory: { ...this.snapshot.structuredHistory },
      emergencyData: this.snapshot.emergencyData ? { ...this.snapshot.emergencyData } : null,
      error: this.snapshot.error ? { ...this.snapshot.error } : null,
    };
  }

  subscribe(listener: (snapshot: InterviewSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  setLanguage(language: InterviewLanguage): void {
    if (this.snapshot.language === language) return;
    this.patchSnapshot({ language });
  }

  setEncounterId(encounterId: string): void {
    if (this.snapshot.encounterId === encounterId) return;
    this.patchSnapshot({ encounterId });
  }

  setSpeakerMuted(muted: boolean): void {
    if (muted) {
      this.deps.tts.stopAll();
    }
    this.patchSnapshot({ isSpeakerMuted: muted });
  }

  setMicMuted(muted: boolean): void {
    if (muted && (this.snapshot.state === 'LISTENING' || this.snapshot.state === 'CONFIRMING')) {
      this.mediaToken += 1;
      this.clearTimers();
      this.abortAsrSafely();
      this.patchSnapshot({
        isMicMuted: true,
        interimTranscript: '',
        statusNotice: getLocalizedText(this.snapshot.language, {
          en: 'Microphone muted. Unmute or type your answer below.',
          hi: 'माइक्रोफ़ोन म्यूट है। बोलने के लिए अनम्यूट करें या नीचे टाइप करें।',
        }),
      });
      return;
    }

    this.patchSnapshot({ isMicMuted: muted });
  }

  setSpeechRate(rate: number): void {
    const clamped = Math.max(0.5, Math.min(2.0, Number.isFinite(rate) ? rate : 1.0));
    this.patchSnapshot({ speechRate: clamped });
  }

  setSelectedVoice(voice: string): void {
    this.patchSnapshot({ selectedVoice: voice });
  }

  clearError(): void {
    if (!this.snapshot.error) return;
    this.patchSnapshot({ error: null });
  }

  async startInterview(languageOverride?: InterviewLanguage): Promise<void> {
    this.sessionToken += 1;
    this.mediaToken += 1;
    const token = this.sessionToken;
    const activeMediaToken = this.mediaToken;

    this.cleanupMedia();
    this.spokenTurnKeys.clear();
    this.silentRetryCount = 0;
    this.turnCounter = 0;
    this.pausedFromState = null;
    this.wasAwaitingConfirmationBeforePause = false;
    this.lastRecognizedNormalized = '';
    this.lastRecognizedAt = 0;

    const language = languageOverride || this.snapshot.language;

    // Trigger audio unlock immediately inside user-gesture call stack
    const unlockPromise = this.safeUnlockAudio();

    this.patchSnapshot({
      state: 'INITIALIZING',
      language,
      currentQuestion: '',
      options: [],
      messages: [],
      interimTranscript: '',
      lastTranscript: '',
      structuredHistory: {},
      awaitingConfirmation: false,
      confirmationSummary: '',
      emergencyData: null,
      error: null,
      statusNotice: getLocalizedText(language, {
        en: 'Starting your clinical voice interview...',
        hi: 'आपकी क्लिनिकल वॉइस बातचीत शुरू की जा रही है...',
      }),
    });

    await unlockPromise;
    if (!this.isActiveTurn(token, activeMediaToken)) return;

    let rawResponse: any;
    try {
      rawResponse = await this.deps.api.startInterview(this.snapshot.encounterId, language);
    } catch (err: any) {
      if (!this.isActiveTurn(token, activeMediaToken)) return;
      this.transitionToError(
        'START_INTERVIEW_FAILED',
        err?.message ||
          getLocalizedText(language, {
            en: 'Unable to start the clinical interview. Please try again.',
            hi: 'बातचीत शुरू करने में समस्या आई। कृपया फिर से कोशिश करें।',
          }),
        true
      );
      return;
    }

    if (!this.isActiveTurn(token, activeMediaToken)) return;

    const parsed = unwrapApiResponse(rawResponse);
    if (!parsed.ok) {
      this.transitionToError(
        'START_INTERVIEW_FAILED',
        parsed.errorMessage ||
          getLocalizedText(language, {
            en: 'Unable to start the clinical interview. Please try again.',
            hi: 'बातचीत शुरू करने में समस्या आई। कृपया फिर से कोशिश करें।',
          }),
        true
      );
      return;
    }

    const payload = parsed.data;
    const greetingText =
      extractReplyText(payload) ||
      getLocalizedText(language, {
        en: 'Hello, I am here to help record your symptoms for the doctor. What brings you in today?',
        hi: 'नमस्ते, मैं डॉक्टर के लिए आपकी समस्या दर्ज करने में मदद करूँगा। आज आपको क्या तकलीफ़ है?',
      });
    const options = normalizeOptions(
      payload.aiResponse?.options ?? payload.question?.options ?? payload.options
    );
    const structuredHistory =
      payload.structuredHistory ?? payload.state?.knownInformation ?? {};
    const questionId = payload.question?.questionId || payload.question?.id || 'turn_1';
    const turnKey = `start:${questionId}:${greetingText}`;

    const initialMessages: ChatMessage[] = Array.isArray(payload.state?.conversationHistory) &&
      payload.state.conversationHistory.length > 0
      ? payload.state.conversationHistory.map((m: any) => ({
          role: m.role === 'PATIENT' ? 'PATIENT' : 'ASSISTANT',
          content: String(m.content || ''),
          timestamp: String(m.timestamp || new Date().toISOString()),
        }))
      : [
          {
            role: 'ASSISTANT',
            content: greetingText,
            timestamp: new Date().toISOString(),
          },
        ];

    this.turnCounter = 1;
    this.patchSnapshot({
      currentQuestion: greetingText,
      options,
      messages: initialMessages,
      structuredHistory:
        structuredHistory && typeof structuredHistory === 'object' ? { ...structuredHistory } : {},
      awaitingConfirmation: Boolean(structuredHistory?.awaitingConfirmation),
      confirmationSummary: String(structuredHistory?.confirmationSummary || ''),
    });

    await this.speakAndThenListen(greetingText, turnKey, 'LISTENING', token, activeMediaToken);
  }

  async speakAndThenListen(
    text: string,
    turnKey: string,
    targetNextState: InterviewMachineState = 'LISTENING',
    expectedSessionToken: number = this.sessionToken,
    expectedMediaToken: number = this.mediaToken,
    options: { bypassDuplicateGuard?: boolean; startListening?: boolean } = {}
  ): Promise<void> {
    if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;

    const trimmedText = (text || '').trim();
    const shouldListen = options.startListening !== false;

    if (!options.bypassDuplicateGuard && this.spokenTurnKeys.has(turnKey)) {
      if (this.snapshot.state === 'SPEAKING' || this.snapshot.state === targetNextState) {
        return;
      }
      if (shouldListen) {
        await this.enterListeningPhase(targetNextState, expectedSessionToken, expectedMediaToken);
      } else {
        this.patchSnapshot({ state: targetNextState, interimTranscript: '' });
      }
      return;
    }

    this.spokenTurnKeys.add(turnKey);

    // Never listen while AI is speaking
    this.clearTimers();
    this.abortAsrSafely();

    if (!trimmedText) {
      if (shouldListen) {
        await this.enterListeningPhase(targetNextState, expectedSessionToken, expectedMediaToken);
      } else {
        this.patchSnapshot({ state: targetNextState });
      }
      return;
    }

    this.patchSnapshot({
      state: 'SPEAKING',
      interimTranscript: '',
      error: null,
      statusNotice: this.snapshot.isSpeakerMuted
        ? getLocalizedText(this.snapshot.language, {
            en: 'Speaker muted — reading question on screen.',
            hi: 'स्पीकर म्यूट है — कृपया स्क्रीन पर सवाल पढ़ें।',
          })
        : getLocalizedText(this.snapshot.language, {
            en: 'Assistant is speaking...',
            hi: 'सहायक बोल रहे हैं...',
          }),
    });

    try {
      const ttsResult = await this.deps.tts.speak(trimmedText, {
        language: this.snapshot.language,
        voice: this.snapshot.selectedVoice || undefined,
        rate: this.snapshot.speechRate,
        muted: this.snapshot.isSpeakerMuted,
      });

      if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;

      const resolvedProvider =
        ttsResult?.provider || this.deps.tts.getActiveProvider?.() || this.snapshot.ttsProvider;
      if (resolvedProvider && resolvedProvider !== this.snapshot.ttsProvider) {
        this.patchSnapshot({ ttsProvider: resolvedProvider });
      }

      if (ttsResult?.cancelled) {
        return;
      }
    } catch {
      // Never leave state machine stuck if TTS throws
      if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;
    }

    if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;
    if (
      this.snapshot.state === 'PAUSED' ||
      this.snapshot.state === 'COMPLETED' ||
      this.snapshot.state === 'IDLE'
    ) {
      return;
    }

    if (!shouldListen) {
      this.patchSnapshot({
        state: targetNextState,
        interimTranscript: '',
      });
      return;
    }

    const delayPassed = await this.waitCancelable(
      this.echoGuardDelayMs,
      expectedSessionToken,
      expectedMediaToken
    );
    if (!delayPassed || !this.isActiveTurn(expectedSessionToken, expectedMediaToken)) {
      return;
    }

    await this.enterListeningPhase(targetNextState, expectedSessionToken, expectedMediaToken);
  }

  async handleRecognizedAnswer(
    transcript: string,
    source: 'voice' | 'text' = 'voice'
  ): Promise<void> {
    const cleaned = (transcript || '').trim();
    if (!cleaned) return;

    if (
      this.snapshot.state === 'PROCESSING' ||
      this.snapshot.state === 'INITIALIZING' ||
      this.snapshot.state === 'COMPLETED' ||
      this.snapshot.state === 'PAUSED'
    ) {
      return;
    }

    if (source === 'voice' && this.snapshot.state === 'SPEAKING') {
      return;
    }

    const normalized = cleaned.replace(/\s+/g, ' ').toLowerCase();
    const now = Date.now();
    if (
      normalized === this.lastRecognizedNormalized &&
      now - this.lastRecognizedAt < DUPLICATE_TRANSCRIPT_WINDOW_MS
    ) {
      return;
    }

    this.lastRecognizedNormalized = normalized;
    this.lastRecognizedAt = now;

    // Cancel active mic cleanly once final transcript arrives
    if (source === 'voice') {
      try {
        this.deps.asr.stopTurn();
      } catch {
        // Ignore ASR stop errors
      }
    } else {
      this.cleanupMedia();
    }

    this.mediaToken += 1;
    const token = this.sessionToken;
    const activeMediaToken = this.mediaToken;
    this.silentRetryCount = 0;

    await this.processPatientAnswer(cleaned, token, activeMediaToken);
  }

  async submitTypedAnswer(text: string): Promise<void> {
    await this.handleRecognizedAnswer(text, 'text');
  }

  pauseInterview(): void {
    if (
      this.snapshot.state === 'IDLE' ||
      this.snapshot.state === 'PAUSED' ||
      this.snapshot.state === 'COMPLETED'
    ) {
      return;
    }

    this.pausedFromState = this.snapshot.state;
    this.wasAwaitingConfirmationBeforePause =
      this.snapshot.awaitingConfirmation || this.snapshot.state === 'CONFIRMING';

    this.mediaToken += 1;
    this.cleanupMedia();

    this.patchSnapshot({
      state: 'PAUSED',
      interimTranscript: '',
      statusNotice: getLocalizedText(this.snapshot.language, {
        en: 'Interview paused. Tap Resume to continue.',
        hi: 'बातचीत रोकी गई है। जारी रखने के लिए फिर से शुरू करें दबाएं।',
      }),
    });
  }

  async resumeInterview(): Promise<void> {
    if (this.snapshot.state !== 'PAUSED') return;

    const token = this.sessionToken;
    this.mediaToken += 1;
    const activeMediaToken = this.mediaToken;
    this.silentRetryCount = 0;

    const targetState: InterviewMachineState = this.wasAwaitingConfirmationBeforePause
      ? 'CONFIRMING'
      : 'LISTENING';
    const priorState = this.pausedFromState;
    this.pausedFromState = null;
    this.wasAwaitingConfirmationBeforePause = false;

    await this.safeUnlockAudio();
    if (!this.isActiveTurn(token, activeMediaToken)) return;

    if (priorState === 'SPEAKING' && this.snapshot.currentQuestion) {
      await this.speakAndThenListen(
        this.snapshot.currentQuestion,
        `resume:${activeMediaToken}`,
        targetState,
        token,
        activeMediaToken,
        { bypassDuplicateGuard: true }
      );
      return;
    }

    if (
      priorState === 'LISTENING' ||
      priorState === 'CONFIRMING' ||
      priorState === 'WAITING_FOR_CLARIFICATION'
    ) {
      await this.enterListeningPhase(targetState, token, activeMediaToken);
      return;
    }

    if (this.snapshot.currentQuestion) {
      await this.speakAndThenListen(
        this.snapshot.currentQuestion,
        `resume:${activeMediaToken}`,
        targetState,
        token,
        activeMediaToken,
        { bypassDuplicateGuard: true }
      );
      return;
    }

    await this.startInterview();
  }

  async retryListening(): Promise<void> {
    if (this.snapshot.state === 'COMPLETED' || this.snapshot.state === 'IDLE') return;

    this.mediaToken += 1;
    const token = this.sessionToken;
    const activeMediaToken = this.mediaToken;
    this.cleanupMedia();
    this.silentRetryCount = 0;

    await this.safeUnlockAudio();
    if (!this.isActiveTurn(token, activeMediaToken)) return;

    const targetState: InterviewMachineState = this.snapshot.awaitingConfirmation
      ? 'CONFIRMING'
      : 'LISTENING';
    this.patchSnapshot({ error: null });
    await this.enterListeningPhase(targetState, token, activeMediaToken);
  }

  async repeatLastQuestion(): Promise<void> {
    if (
      !this.snapshot.currentQuestion ||
      this.snapshot.state === 'IDLE' ||
      this.snapshot.state === 'COMPLETED'
    ) {
      return;
    }

    this.mediaToken += 1;
    const token = this.sessionToken;
    const activeMediaToken = this.mediaToken;
    this.cleanupMedia();
    this.silentRetryCount = 0;

    await this.safeUnlockAudio();
    if (!this.isActiveTurn(token, activeMediaToken)) return;

    const targetNextState: InterviewMachineState = this.snapshot.awaitingConfirmation
      ? 'CONFIRMING'
      : 'LISTENING';

    await this.speakAndThenListen(
      this.snapshot.currentQuestion,
      `repeat:${activeMediaToken}`,
      targetNextState,
      token,
      activeMediaToken,
      { bypassDuplicateGuard: true }
    );
  }

  async confirmOrCorrect(payload: ConfirmOrCorrectInput): Promise<void> {
    if (this.snapshot.state === 'IDLE' || this.snapshot.state === 'COMPLETED') {
      return;
    }

    this.mediaToken += 1;
    const token = this.sessionToken;
    const activeMediaToken = this.mediaToken;
    this.cleanupMedia();
    this.silentRetryCount = 0;

    const language = this.snapshot.language;

    if (payload.action === 'repeat') {
      let textToRepeat = this.snapshot.currentQuestion;
      try {
        const raw = await this.deps.api.confirmOrCorrect(this.snapshot.encounterId, {
          ...payload,
          language,
        });
        if (!this.isActiveTurn(token, activeMediaToken)) return;
        const parsed = unwrapApiResponse(raw);
        if (parsed.ok) {
          const readBack = extractReplyText(parsed.data);
          if (readBack) textToRepeat = readBack;
          if (parsed.data.confirmationSummary) {
            this.patchSnapshot({
              confirmationSummary: String(parsed.data.confirmationSummary),
            });
          }
        }
      } catch {
        // Fallback to repeating the current read-back summary on screen
      }

      if (!this.isActiveTurn(token, activeMediaToken)) return;
      if (textToRepeat) {
        this.patchSnapshot({ currentQuestion: textToRepeat });
        await this.speakAndThenListen(
          textToRepeat,
          `confirm_repeat:${activeMediaToken}`,
          'CONFIRMING',
          token,
          activeMediaToken,
          { bypassDuplicateGuard: true }
        );
      }
      return;
    }

    const updatedMessages = [...this.snapshot.messages];
    const patientNote = (payload.transcript || payload.value || '').trim();
    if (payload.action === 'correct' && patientNote) {
      updatedMessages.push({
        role: 'PATIENT',
        content: patientNote,
        timestamp: new Date().toISOString(),
      });
    }

    this.patchSnapshot({
      state: 'PROCESSING',
      interimTranscript: '',
      error: null,
      messages: updatedMessages,
      statusNotice: getLocalizedText(language, {
        en:
          payload.action === 'confirm'
            ? 'Finalizing your clinical history...'
            : 'Updating your details...',
        hi:
          payload.action === 'confirm'
            ? 'आपकी जानकारी सुरक्षित की जा रही है...'
            : 'आपकी जानकारी अपडेट की जा रही है...',
      }),
    });

    let rawConfirm: any;
    try {
      rawConfirm = await this.deps.api.confirmOrCorrect(this.snapshot.encounterId, {
        ...payload,
        language,
      });
    } catch (err: any) {
      if (!this.isActiveTurn(token, activeMediaToken)) return;
      this.transitionToError(
        'CONFIRM_FAILED',
        err?.message ||
          getLocalizedText(language, {
            en: 'Unable to save confirmation. Please try again.',
            hi: 'पुष्टि सहेजने में समस्या आई। कृपया फिर से कोशिश करें।',
          }),
        true
      );
      return;
    }

    if (!this.isActiveTurn(token, activeMediaToken)) return;
    const parsed = unwrapApiResponse(rawConfirm);
    if (!parsed.ok) {
      this.transitionToError(
        'CONFIRM_FAILED',
        parsed.errorMessage ||
          getLocalizedText(language, {
            en: 'Unable to save confirmation. Please try again.',
            hi: 'पुष्टि सहेजने में समस्या आई। कृपया फिर से कोशिश करें।',
          }),
        true
      );
      return;
    }

    const data = parsed.data;
    const nextStructured =
      data.structuredHistory && typeof data.structuredHistory === 'object'
        ? { ...data.structuredHistory }
        : { ...this.snapshot.structuredHistory };
    const nextSummary = String(
      data.confirmationSummary ??
        nextStructured.confirmationSummary ??
        this.snapshot.confirmationSummary
    );

    if (payload.action === 'confirm') {
      let closingText =
        extractReplyText(data) ||
        getLocalizedText(language, {
          en: 'Thank you! Your clinical history is confirmed and ready for the doctor.',
          hi: 'धन्यवाद! आपकी क्लिनिकल जानकारी की पुष्टि हो गई है और डॉक्टर के लिए तैयार है।',
        });

      try {
        const rawComplete = await this.deps.api.completeInterview(this.snapshot.encounterId);
        if (!this.isActiveTurn(token, activeMediaToken)) return;
        const parsedComplete = unwrapApiResponse(rawComplete);
        if (parsedComplete.ok) {
          const completeMsg = extractReplyText(parsedComplete.data);
          if (completeMsg) {
            closingText = completeMsg;
          }
        }
      } catch {
        // Confirmation already succeeded; complete gracefully with closing message
      }

      if (!this.isActiveTurn(token, activeMediaToken)) return;

      this.patchSnapshot({
        structuredHistory: { ...nextStructured, confirmedByPatient: true, awaitingConfirmation: false },
        confirmationSummary: nextSummary,
        awaitingConfirmation: false,
        currentQuestion: closingText,
        options: [],
        messages: [
          ...this.snapshot.messages,
          { role: 'ASSISTANT', content: closingText, timestamp: new Date().toISOString() },
        ],
        statusNotice: getLocalizedText(language, {
          en: 'Interview completed.',
          hi: 'बातचीत पूरी हो गई है।',
        }),
      });

      await this.speakAndThenListen(
        closingText,
        `complete:${this.snapshot.encounterId}`,
        'COMPLETED',
        token,
        activeMediaToken,
        { startListening: false }
      );
      return;
    }

    // action === 'correct'
    const readBack =
      extractReplyText(data) ||
      getLocalizedText(language, {
        en: `Updated summary: ${nextSummary}. Is that correct?`,
        hi: `अपडेट किया गया विवरण: ${nextSummary}। क्या यह जानकारी सही है?`,
      });

    this.turnCounter += 1;
    const turnKey = `correct:${this.turnCounter}:${readBack}`;
    this.patchSnapshot({
      state: 'CONFIRMING',
      structuredHistory: nextStructured,
      confirmationSummary: nextSummary,
      awaitingConfirmation: true,
      currentQuestion: readBack,
      messages: [
        ...this.snapshot.messages,
        { role: 'ASSISTANT', content: readBack, timestamp: new Date().toISOString() },
      ],
    });

    await this.speakAndThenListen(readBack, turnKey, 'CONFIRMING', token, activeMediaToken);
  }

  async completeInterview(): Promise<void> {
    if (this.snapshot.state === 'COMPLETED') return;

    this.mediaToken += 1;
    const token = this.sessionToken;
    const activeMediaToken = this.mediaToken;
    this.cleanupMedia();

    const language = this.snapshot.language;
    this.patchSnapshot({
      state: 'PROCESSING',
      interimTranscript: '',
      statusNotice: getLocalizedText(language, {
        en: 'Completing clinical interview...',
        hi: 'क्लिनिकल बातचीत पूरी की जा रही है...',
      }),
    });

    let closingText = getLocalizedText(language, {
      en: 'Thank you! Your clinical interview has been completed.',
      hi: 'धन्यवाद! आपकी क्लिनिकल बातचीत पूरी हो गई है।',
    });

    try {
      const raw = await this.deps.api.completeInterview(this.snapshot.encounterId);
      if (!this.isActiveTurn(token, activeMediaToken)) return;
      const parsed = unwrapApiResponse(raw);
      if (parsed.ok) {
        const msg = extractReplyText(parsed.data);
        if (msg) closingText = msg;
      }
    } catch {
      // Fall back to default closing message
    }

    if (!this.isActiveTurn(token, activeMediaToken)) return;

    this.patchSnapshot({
      currentQuestion: closingText,
      options: [],
      awaitingConfirmation: false,
      messages: [
        ...this.snapshot.messages,
        { role: 'ASSISTANT', content: closingText, timestamp: new Date().toISOString() },
      ],
    });

    await this.speakAndThenListen(
      closingText,
      `complete:${this.snapshot.encounterId}:${this.turnCounter}`,
      'COMPLETED',
      token,
      activeMediaToken,
      { startListening: false }
    );
  }

  async restartInterview(newLang?: InterviewLanguage, immediate = false): Promise<void> {
    this.sessionToken += 1;
    this.mediaToken += 1;
    this.cleanupMedia();
    this.spokenTurnKeys.clear();
    this.silentRetryCount = 0;
    this.turnCounter = 0;
    this.pausedFromState = null;
    this.wasAwaitingConfirmationBeforePause = false;
    this.lastRecognizedNormalized = '';
    this.lastRecognizedAt = 0;

    const language = newLang || this.snapshot.language;
    this.patchSnapshot({
      state: 'IDLE',
      language,
      currentQuestion: '',
      options: [],
      messages: [],
      interimTranscript: '',
      lastTranscript: '',
      structuredHistory: {},
      awaitingConfirmation: false,
      confirmationSummary: '',
      emergencyData: null,
      error: null,
      statusNotice: '',
    });

    if (immediate) {
      await this.startInterview(language);
    }
  }

  endInterview(): void {
    this.sessionToken += 1;
    this.mediaToken += 1;
    this.cleanupMedia();
    this.pausedFromState = null;
    this.wasAwaitingConfirmationBeforePause = false;

    const nextState: InterviewMachineState =
      this.snapshot.state === 'COMPLETED' ? 'COMPLETED' : 'IDLE';

    this.patchSnapshot({
      state: nextState,
      interimTranscript: '',
      statusNotice: getLocalizedText(this.snapshot.language, {
        en: 'Voice interview session ended.',
        hi: 'वॉइस बातचीत समाप्त हो गई है।',
      }),
    });
  }

  private async processPatientAnswer(
    answer: string,
    token: number,
    activeMediaToken: number
  ): Promise<void> {
    if (!this.isActiveTurn(token, activeMediaToken)) return;

    const language = this.snapshot.language;
    const patientMsg: ChatMessage = {
      role: 'PATIENT',
      content: answer,
      timestamp: new Date().toISOString(),
    };

    this.patchSnapshot({
      state: 'PROCESSING',
      interimTranscript: '',
      lastTranscript: answer,
      error: null,
      messages: [...this.snapshot.messages, patientMsg],
      statusNotice: getLocalizedText(language, {
        en: 'Understanding your response...',
        hi: 'आपका जवाब समझा जा रहा है...',
      }),
    });

    let rawResponse: any;
    try {
      rawResponse = await this.deps.api.respondInterview(
        this.snapshot.encounterId,
        answer,
        language
      );
    } catch (err: any) {
      if (!this.isActiveTurn(token, activeMediaToken)) return;
      this.transitionToError(
        'RESPOND_INTERVIEW_FAILED',
        err?.message ||
          getLocalizedText(language, {
            en: 'Unable to send your response. Please retry or check your connection.',
            hi: 'आपका जवाब भेजने में समस्या आई। कृपया फिर से कोशिश करें।',
          }),
        true
      );
      return;
    }

    if (!this.isActiveTurn(token, activeMediaToken)) return;

    const parsed = unwrapApiResponse(rawResponse);
    if (!parsed.ok) {
      this.transitionToError(
        'RESPOND_INTERVIEW_FAILED',
        parsed.errorMessage ||
          getLocalizedText(language, {
            en: 'Unable to process your response. Please try again.',
            hi: 'आपका जवाब प्रोसेस करने में समस्या आई। कृपया फिर से कोशिश करें।',
          }),
        true
      );
      return;
    }

    const payload = parsed.data;
    const nextStructured =
      payload.structuredHistory && typeof payload.structuredHistory === 'object'
        ? { ...this.snapshot.structuredHistory, ...payload.structuredHistory }
        : payload.state?.knownInformation && typeof payload.state.knownInformation === 'object'
        ? { ...this.snapshot.structuredHistory, ...payload.state.knownInformation }
        : { ...this.snapshot.structuredHistory };

    const nextSummary = String(
      payload.confirmationSummary ??
        nextStructured.confirmationSummary ??
        this.snapshot.confirmationSummary
    );
    const nextOptions = normalizeOptions(
      payload.aiResponse?.options ?? payload.question?.options ?? payload.options
    );
    const replyText = extractReplyText(payload);

    // 1. Emergency check (highest priority)
    const isEmergency = Boolean(
      payload.isEmergency ||
        payload.emergency === true ||
        payload.emergency?.detected ||
        payload.interviewStatus === 'EMERGENCY' ||
        payload.status === 'EMERGENCY'
    );

    if (isEmergency) {
      const escalationText =
        (typeof payload.emergency?.message === 'string' && payload.emergency.message.trim()) ||
        replyText ||
        getLocalizedText(language, {
          en: 'Your symptoms need immediate medical attention. Please alert clinic staff right away.',
          hi: 'आपके लक्षणों को तुरंत चिकित्सकीय जांच की आवश्यकता है। कृपया तुरंत क्लिनिक स्टाफ को सूचित करें।',
        });

      const emergencyData = {
        detected: true,
        alert: payload.emergencyAlert ?? payload.emergency?.alert ?? payload.emergency,
        message: escalationText,
      };

      this.turnCounter += 1;
      this.patchSnapshot({
        structuredHistory: nextStructured,
        confirmationSummary: nextSummary,
        awaitingConfirmation: false,
        emergencyData,
        currentQuestion: escalationText,
        options: [],
        messages: [
          ...this.snapshot.messages,
          { role: 'ASSISTANT', content: escalationText, timestamp: new Date().toISOString() },
        ],
        statusNotice: escalationText,
      });

      await this.speakAndThenListen(
        escalationText,
        `emergency:${this.turnCounter}:${escalationText}`,
        'COMPLETED',
        token,
        activeMediaToken,
        { startListening: false }
      );
      return;
    }

    // 2. Completion detected
    const completionDetected = Boolean(
      payload.completionDetected ||
        payload.completion?.detected ||
        payload.interviewStatus === 'COMPLETED' ||
        payload.status === 'COMPLETED' ||
        payload.status === 'complete'
    );

    if (completionDetected) {
      const closingText =
        replyText ||
        getLocalizedText(language, {
          en: 'Thank you! Your clinical interview is complete. Please wait for the doctor.',
          hi: 'धन्यवाद! आपकी क्लिनिकल बातचीत पूरी हो गई है। कृपया डॉक्टर की प्रतीक्षा करें।',
        });

      this.turnCounter += 1;
      this.patchSnapshot({
        structuredHistory: nextStructured,
        confirmationSummary: nextSummary,
        awaitingConfirmation: false,
        currentQuestion: closingText,
        options: [],
        messages: [
          ...this.snapshot.messages,
          { role: 'ASSISTANT', content: closingText, timestamp: new Date().toISOString() },
        ],
        statusNotice: getLocalizedText(language, {
          en: 'Interview completed.',
          hi: 'बातचीत पूरी हो गई है।',
        }),
      });

      await this.speakAndThenListen(
        closingText,
        `complete:${this.turnCounter}:${closingText}`,
        'COMPLETED',
        token,
        activeMediaToken,
        { startListening: false }
      );
      return;
    }

    // 3. Awaiting confirmation read-back
    const awaitingConfirmation = Boolean(
      payload.awaitingConfirmation ??
        payload.completion?.confirmationRequired ??
        nextStructured.awaitingConfirmation
    );

    if (awaitingConfirmation) {
      const readBackText =
        replyText ||
        getLocalizedText(language, {
          en: `Let me confirm what you told me: ${nextSummary}. Is that correct?`,
          hi: `मैं दोहराता हूँ: ${nextSummary}। क्या यह जानकारी सही है?`,
        });

      this.turnCounter += 1;
      const qId = payload.question?.questionId || payload.question?.id || `confirm_${this.turnCounter}`;
      const turnKey = `confirm:${qId}:${readBackText}`;

      this.patchSnapshot({
        state: 'CONFIRMING',
        structuredHistory: nextStructured,
        confirmationSummary: nextSummary,
        awaitingConfirmation: true,
        currentQuestion: readBackText,
        options: nextOptions,
        messages: [
          ...this.snapshot.messages,
          { role: 'ASSISTANT', content: readBackText, timestamp: new Date().toISOString() },
        ],
      });

      await this.speakAndThenListen(
        readBackText,
        turnKey,
        'CONFIRMING',
        token,
        activeMediaToken
      );
      return;
    }

    // 4. Clarification needed
    const needsClarification = Boolean(
      payload.needsClarification ??
        payload.question?.needsClarification ??
        payload.aiResponse?.needsClarification
    );

    const nextQuestionText =
      replyText ||
      getLocalizedText(language, {
        en: 'Could you please tell me a bit more about that?',
        hi: 'कृपया इसके बारे में थोड़ा और विस्तार से बताएं?',
      });

    this.turnCounter += 1;
    const qId = payload.question?.questionId || payload.question?.id || `turn_${this.turnCounter}`;
    const turnKey = `turn:${qId}:${nextQuestionText}`;

    if (needsClarification) {
      this.patchSnapshot({
        state: 'WAITING_FOR_CLARIFICATION',
        structuredHistory: nextStructured,
        confirmationSummary: nextSummary,
        awaitingConfirmation: false,
        currentQuestion: nextQuestionText,
        options: nextOptions,
        messages: [
          ...this.snapshot.messages,
          { role: 'ASSISTANT', content: nextQuestionText, timestamp: new Date().toISOString() },
        ],
      });

      await this.speakAndThenListen(
        nextQuestionText,
        turnKey,
        'LISTENING',
        token,
        activeMediaToken
      );
      return;
    }

    // 5. Standard next question
    this.patchSnapshot({
      structuredHistory: nextStructured,
      confirmationSummary: nextSummary,
      awaitingConfirmation: false,
      currentQuestion: nextQuestionText,
      options: nextOptions,
      messages: [
        ...this.snapshot.messages,
        { role: 'ASSISTANT', content: nextQuestionText, timestamp: new Date().toISOString() },
      ],
    });

    await this.speakAndThenListen(
      nextQuestionText,
      turnKey,
      'LISTENING',
      token,
      activeMediaToken
    );
  }

  private async enterListeningPhase(
    targetState: InterviewMachineState,
    expectedSessionToken: number,
    expectedMediaToken: number
  ): Promise<void> {
    if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;

    if (this.snapshot.isMicMuted) {
      this.patchSnapshot({
        state: targetState,
        interimTranscript: '',
        statusNotice: getLocalizedText(this.snapshot.language, {
          en: 'Microphone is muted. Unmute to speak or type your answer below.',
          hi: 'माइक्रोफ़ोन म्यूट है। बोलने के लिए अनम्यूट करें या नीचे टाइप करें।',
        }),
      });
      return;
    }

    const listeningNotice =
      targetState === 'CONFIRMING'
        ? getLocalizedText(this.snapshot.language, {
            en: 'Listening — say Confirm, Correct, or Repeat.',
            hi: 'सुन रहे हैं — बोलें "सही है", "बदलें", या "दोहराएं"।',
          })
        : getLocalizedText(this.snapshot.language, {
            en: 'Listening — please speak now.',
            hi: 'सुन रहे हैं — कृपया बोलें।',
          });

    this.patchSnapshot({
      state: targetState,
      interimTranscript: '',
      error: null,
      statusNotice: listeningNotice,
    });

    let started = false;
    try {
      started = await this.deps.asr.startTurn(this.snapshot.language, {
        onInterim: (interim) => {
          if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;
          this.patchSnapshot({ interimTranscript: interim });
        },
        onFinal: (res) => {
          if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;
          if (res?.provider) {
            this.patchSnapshot({ asrProvider: res.provider });
          }
          void this.handleRecognizedAnswer(res?.transcript || '', 'voice');
        },
        onEmptyOrSilence: (reason) => {
          if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;
          void this.handleSilence(reason, expectedSessionToken, expectedMediaToken);
        },
        onError: (err) => {
          if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;
          this.handleAsrError(err, expectedSessionToken, expectedMediaToken);
        },
      });
    } catch (err: any) {
      if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;
      this.transitionToError(
        'ASR_START_FAILED',
        mapAsrErrorMessage('asr-start-failed', err?.message || '', this.snapshot.language),
        true
      );
      return;
    }

    if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;

    const activeAsrProvider = this.deps.asr.getActiveProvider?.();
    if (activeAsrProvider && activeAsrProvider !== this.snapshot.asrProvider) {
      this.patchSnapshot({ asrProvider: activeAsrProvider });
    }

    if (!started && this.snapshot.state !== 'ERROR' && this.snapshot.state !== 'WAITING_FOR_CLARIFICATION') {
      this.transitionToError(
        'ASR_START_FAILED',
        getLocalizedText(this.snapshot.language, {
          en: 'Microphone could not start. Please tap Retry or type your answer below.',
          hi: 'माइक्रोफ़ोन शुरू नहीं हो सका। कृपया फिर से कोशिश करें या नीचे टाइप करें।',
        }),
        true
      );
    }
  }

  private async handleSilence(
    _reason: 'no-speech' | 'empty',
    expectedSessionToken: number,
    expectedMediaToken: number
  ): Promise<void> {
    if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;
    if (
      this.snapshot.state !== 'LISTENING' &&
      this.snapshot.state !== 'CONFIRMING' &&
      this.snapshot.state !== 'WAITING_FOR_CLARIFICATION'
    ) {
      return;
    }

    this.silentRetryCount += 1;
    const language = this.snapshot.language;

    if (this.silentRetryCount <= this.maxSilentRetries) {
      const targetState: InterviewMachineState = this.snapshot.awaitingConfirmation
        ? 'CONFIRMING'
        : 'LISTENING';
      this.patchSnapshot({
        interimTranscript: '',
        statusNotice: getLocalizedText(language, {
          en: "I didn't catch that. Listening again...",
          hi: 'आपकी आवाज़ स्पष्ट नहीं सुनाई दी। कृपया फिर से बोलें...',
        }),
      });
      await this.enterListeningPhase(targetState, expectedSessionToken, expectedMediaToken);
      return;
    }

    // Exceeded maxSilentRetries: stop auto-looping and wait for manual retry or typed fallback
    this.mediaToken += 1;
    this.abortAsrSafely();
    this.patchSnapshot({
      state: 'WAITING_FOR_CLARIFICATION',
      interimTranscript: '',
      statusNotice: getLocalizedText(language, {
        en: 'No speech detected. Tap the microphone to try again or type your answer below.',
        hi: 'कोई आवाज़ नहीं मिली। फिर से बोलने के लिए माइक दबाएं या नीचे टाइप करके जवाब दें।',
      }),
    });
  }

  private handleAsrError(
    err: { code: string; message: string },
    expectedSessionToken: number,
    expectedMediaToken: number
  ): void {
    if (!this.isActiveTurn(expectedSessionToken, expectedMediaToken)) return;

    const code = err?.code || 'speech-error';
    if (code === 'aborted' && this.isHandlingAsrAbort) {
      return;
    }

    if (code === 'no-speech') {
      void this.handleSilence('no-speech', expectedSessionToken, expectedMediaToken);
      return;
    }

    this.mediaToken += 1;
    this.abortAsrSafely();
    this.transitionToError(
      code,
      mapAsrErrorMessage(code, err?.message || '', this.snapshot.language),
      true
    );
  }

  private transitionToError(code: string, message: string, recoverable: boolean): void {
    this.patchSnapshot({
      state: 'ERROR',
      interimTranscript: '',
      error: { code, message, recoverable },
      statusNotice: message,
    });
  }

  private async safeUnlockAudio(): Promise<boolean> {
    try {
      return await this.deps.unlockAudio();
    } catch {
      return false;
    }
  }

  private waitCancelable(
    ms: number,
    expectedSessionToken: number,
    expectedMediaToken: number
  ): Promise<boolean> {
    if (ms <= 0) {
      return Promise.resolve(this.isActiveTurn(expectedSessionToken, expectedMediaToken));
    }

    this.clearTimers();
    return new Promise<boolean>((resolve) => {
      this.resolveEchoGuardWait = resolve;
      this.echoGuardTimer = setTimeout(() => {
        this.echoGuardTimer = null;
        this.resolveEchoGuardWait = null;
        resolve(this.isActiveTurn(expectedSessionToken, expectedMediaToken));
      }, ms);
    });
  }

  private clearTimers(): void {
    if (this.echoGuardTimer !== null) {
      clearTimeout(this.echoGuardTimer);
      this.echoGuardTimer = null;
    }
    if (this.resolveEchoGuardWait) {
      const resolvePending = this.resolveEchoGuardWait;
      this.resolveEchoGuardWait = null;
      resolvePending(false);
    }
  }

  private abortAsrSafely(): void {
    this.isHandlingAsrAbort = true;
    try {
      this.deps.asr.abortTurn();
    } catch {
      // Ignore ASR abort errors
    } finally {
      this.isHandlingAsrAbort = false;
    }
  }

  private cleanupMedia(): void {
    this.clearTimers();
    try {
      this.deps.tts.stopAll();
    } catch {
      // Ignore TTS stop errors
    }
    this.abortAsrSafely();
  }

  private isActiveTurn(expectedSessionToken: number, expectedMediaToken: number): boolean {
    return (
      expectedSessionToken === this.sessionToken && expectedMediaToken === this.mediaToken
    );
  }

  private patchSnapshot(patch: Partial<InterviewSnapshot>): void {
    this.snapshot = {
      ...this.snapshot,
      ...patch,
    };
    const emitted = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(emitted);
    }
  }
}
