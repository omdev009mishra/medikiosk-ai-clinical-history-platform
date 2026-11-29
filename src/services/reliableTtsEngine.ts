/**
 * Reliable, Zero-Hang Text-to-Speech & Audio Playback Engine for MediKiosk
 *
 * Implements a strict provider fallback chain:
 *   1. Backend Neural / AI4Bharat Indic-TTS via POST /api/speech/tts
 *   2. Browser window.speechSynthesis with Indian locale & voice prioritization
 *   3. Clean 'unavailable' resolution when no speech output is possible
 *
 * Guarantees:
 * - Single active playback via monotonic playbackToken (barge-in / cancellation)
 * - Chrome speechSynthesis pause/resume heartbeat + dynamic safety timeout
 * - Honest provider reporting (browser fallback is never labeled as AI4Bharat)
 * - Safe in SSR / Node / headless environments
 */

import { getApiBaseUrl } from './api';

export type TtsProviderId =
  | 'ai4bharat_indic_tts'
  | 'neural_tts'
  | 'browser_speech_synthesis'
  | 'unavailable';

export interface TtsSpeakOptions {
  language: string;
  voice?: string;
  rate?: number;
  turnKey?: string;
  muted?: boolean;
  onStart?: (provider: TtsProviderId) => void;
  onEnd?: () => void;
  onFallback?: (from: TtsProviderId, to: TtsProviderId, reason: string) => void;
  onError?: (err: Error) => void;
}

export interface TtsSpeakResult {
  played: boolean;
  provider: TtsProviderId;
  usedFallback: boolean;
  error?: string;
  cancelled?: boolean;
}

const BACKEND_TTS_TIMEOUT_MS = 8000;
const HEARTBEAT_INTERVAL_MS = 4000;
const DEFAULT_RATE = 0.96;
const MIN_RATE = 0.75;
const MAX_RATE = 1.3;

let sharedAudioContext: AudioContext | null = null;

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext || win.webkitAudioContext || null;
}

function getOrCreateSharedAudioContext(): AudioContext | null {
  const AudioCtx = getAudioContextConstructor();
  if (!AudioCtx) return null;
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    sharedAudioContext = new AudioCtx();
  }
  return sharedAudioContext;
}

/**
 * Unlocks Web Audio playback and primes SpeechSynthesis voices.
 * Must be called directly inside a user gesture handler (e.g. "Start Interview" click)
 * so the synchronous AudioContext resume + 1-sample silent buffer run in the gesture stack.
 */
export async function unlockAudioOutput(): Promise<boolean> {
  if (typeof window === 'undefined') {
    return false;
  }

  // Prime browser SpeechSynthesis voice list early
  try {
    window.speechSynthesis?.getVoices();
  } catch {
    // Ignore SpeechSynthesis priming errors
  }

  let resumePromise: Promise<void> | undefined;
  let unlockedViaAudioContext = false;

  try {
    const ctx = getOrCreateSharedAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        resumePromise = ctx.resume();
      }
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
      unlockedViaAudioContext = true;
    }
  } catch {
    unlockedViaAudioContext = false;
  }

  if (resumePromise) {
    try {
      await resumePromise;
    } catch {
      // Ignore resume rejection if browser requires another gesture
    }
  }

  if (sharedAudioContext && sharedAudioContext.state === 'running') {
    return true;
  }

  return unlockedViaAudioContext || Boolean(window.speechSynthesis);
}

function clampRate(rate?: number): number {
  if (typeof rate !== 'number' || Number.isNaN(rate)) {
    return DEFAULT_RATE;
  }
  return Math.min(MAX_RATE, Math.max(MIN_RATE, rate));
}

function cleanTextForSpeech(text: string): string {
  return text
    .replace(/\u2014/g, ', ')
    .replace(/\u2013/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveLocale(language: string): string {
  const normalized = (language || 'en').trim().toLowerCase();
  if (normalized === 'hi' || normalized === 'hinglish' || normalized.startsWith('hi')) {
    return 'hi-IN';
  }
  if (normalized === 'en' || normalized.startsWith('en')) {
    return 'en-IN';
  }
  const indicPrefixes = ['mr', 'bn', 'ta', 'te', 'gu', 'pa', 'kn', 'ml', 'ur', 'or', 'as'];
  const prefix = normalized.slice(0, 2);
  if (indicPrefixes.includes(prefix)) {
    return `${prefix}-IN`;
  }
  return 'en-IN';
}

function selectBestIndianVoice(
  voices: SpeechSynthesisVoice[],
  locale: string
): SpeechSynthesisVoice | undefined {
  if (!voices || voices.length === 0) return undefined;

  const normLang = (v: SpeechSynthesisVoice) => (v.lang || '').replace('_', '-').toLowerCase();
  const targetLocale = locale.toLowerCase();
  const langPrefix = targetLocale.slice(0, 2);

  if (langPrefix === 'hi') {
    const preferredKeywords = ['swara', 'google हिन्दी', 'google hindi', 'lekha', 'natural', 'neural'];
    return (
      voices.find(
        (v) =>
          normLang(v) === 'hi-in' &&
          preferredKeywords.some((kw) => v.name.toLowerCase().includes(kw))
      ) ||
      voices.find((v) => normLang(v) === 'hi-in') ||
      voices.find((v) => normLang(v).startsWith('hi'))
    );
  }

  if (langPrefix === 'en') {
    const preferredKeywords = ['neerja', 'veena', 'rishi', 'google india', 'heera', 'natural', 'neural'];
    return (
      voices.find(
        (v) =>
          normLang(v) === 'en-in' &&
          preferredKeywords.some((kw) => v.name.toLowerCase().includes(kw))
      ) ||
      voices.find((v) => normLang(v) === 'en-in') ||
      voices.find(
        (v) =>
          normLang(v).startsWith('en') &&
          (v.name.toLowerCase().includes('natural') || v.name.toLowerCase().includes('neural'))
      ) ||
      voices.find((v) => normLang(v).startsWith('en'))
    );
  }

  return (
    voices.find((v) => normLang(v) === targetLocale) ||
    voices.find((v) => normLang(v).startsWith(langPrefix))
  );
}

function classifyBackendProvider(rawProvider?: unknown): TtsProviderId {
  if (typeof rawProvider === 'string') {
    const lower = rawProvider.toLowerCase();
    if (lower.includes('ai4bharat') || lower.includes('indic_tts') || lower.includes('indic-tts')) {
      return 'ai4bharat_indic_tts';
    }
  }
  return 'neural_tts';
}

export class ReliableTtsEngine {
  private playbackToken = 0;
  private activeProvider: TtsProviderId = 'unavailable';
  private speaking = false;
  private muted = false;

  private activeAbortController: AbortController | null = null;
  private activeAudio: HTMLAudioElement | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private safetyTimer: ReturnType<typeof setTimeout> | null = null;
  private activeCancelResolver: (() => void) | null = null;

  public getActiveProvider(): TtsProviderId {
    return this.activeProvider;
  }

  public isSpeaking(): boolean {
    return this.speaking;
  }

  public setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    if (this.muted) {
      this.stopAll();
    }
  }

  public stopAll(): void {
    this.playbackToken += 1;
    this.speaking = false;

    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch {
        // Ignore abort errors
      }
      this.activeAbortController = null;
    }

    this.cleanupAudioElement();
    this.clearTimers();

    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore synthesis cancel errors
      }
    }

    if (this.activeCancelResolver) {
      const cancel = this.activeCancelResolver;
      this.activeCancelResolver = null;
      cancel();
    }
  }

  private cleanupAudioElement(): void {
    if (this.activeAudio) {
      try {
        this.activeAudio.onended = null;
        this.activeAudio.onerror = null;
        this.activeAudio.onloadedmetadata = null;
        this.activeAudio.pause();
        this.activeAudio.currentTime = 0;
        this.activeAudio.removeAttribute('src');
      } catch {
        // Ignore audio cleanup errors
      }
      this.activeAudio = null;
    }
  }

  private clearTimers(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.safetyTimer !== null) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
  }

  public async speak(text: string, options: TtsSpeakOptions): Promise<TtsSpeakResult> {
    this.stopAll();

    const myToken = this.playbackToken;
    const cleanText = cleanTextForSpeech(text || '');
    const effectiveMuted = options.muted ?? this.muted;

    if (!cleanText || effectiveMuted) {
      options.onEnd?.();
      return {
        played: false,
        provider: 'unavailable',
        usedFallback: false,
      };
    }

    const rate = clampRate(options.rate);

    // Step 1: Attempt backend neural / AI4Bharat TTS (if not muted)
    const backendOutcome = await this.tryBackendTts(cleanText, options, rate, myToken);
    if (myToken !== this.playbackToken) {
      return {
        played: false,
        provider: backendOutcome.provider,
        usedFallback: false,
        cancelled: true,
      };
    }

    if (backendOutcome.played) {
      return {
        played: true,
        provider: backendOutcome.provider,
        usedFallback: false,
      };
    }

    // Step 2: Fall back to Browser window.speechSynthesis
    const fromProvider = backendOutcome.provider === 'unavailable' ? 'neural_tts' : backendOutcome.provider;
    const fallbackReason = backendOutcome.reason || 'Backend TTS unavailable';
    options.onFallback?.(fromProvider, 'browser_speech_synthesis', fallbackReason);

    const browserResult = await this.speakViaBrowserSynthesis(cleanText, options, rate, myToken, true);
    return browserResult;
  }

  private async tryBackendTts(
    cleanText: string,
    options: TtsSpeakOptions,
    rate: number,
    myToken: number
  ): Promise<{ played: boolean; provider: TtsProviderId; reason?: string }> {
    if (typeof fetch !== 'function') {
      return { played: false, provider: 'neural_tts', reason: 'Fetch API unavailable' };
    }

    const abortController = new AbortController();
    this.activeAbortController = abortController;
    let timedOut = false;
    const fetchTimeout = setTimeout(() => {
      timedOut = true;
      try {
        abortController.abort();
      } catch {
        // Ignore timeout abort errors
      }
    }, BACKEND_TTS_TIMEOUT_MS);

    try {
      const gender =
        options.voice?.toLowerCase().includes('prabhat') ||
        options.voice?.toLowerCase().includes('madhur')
          ? 'male'
          : 'female';

      const fetchOutcome = await new Promise<{
        response?: Response;
        err?: unknown;
        cancelled?: boolean;
      }>((resolveFetch) => {
        const onCancelled = () => {
          resolveFetch({ cancelled: true });
        };
        this.activeCancelResolver = onCancelled;

        fetch(`${getApiBaseUrl()}/speech/tts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            text: cleanText,
            language: options.language || 'en',
            gender,
            voice: options.voice,
          }),
          signal: abortController.signal,
        })
          .then((response) => {
            if (this.activeCancelResolver === onCancelled) {
              this.activeCancelResolver = null;
            }
            resolveFetch({ response });
          })
          .catch((err: unknown) => {
            if (this.activeCancelResolver === onCancelled) {
              this.activeCancelResolver = null;
            }
            resolveFetch({ err });
          });
      });

      clearTimeout(fetchTimeout);
      if (this.activeAbortController === abortController) {
        this.activeAbortController = null;
      }

      if (fetchOutcome.cancelled || myToken !== this.playbackToken) {
        return { played: false, provider: 'neural_tts', reason: 'Cancelled' };
      }

      if (fetchOutcome.err) {
        throw fetchOutcome.err;
      }

      const response = fetchOutcome.response;
      if (!response || !response.ok) {
        return {
          played: false,
          provider: 'neural_tts',
          reason: `Backend TTS returned HTTP ${response?.status ?? 'unknown'}`,
        };
      }

      const json = await response.json().catch(() => null);
      const data = json?.data ?? json;

      if (!json?.success || !data) {
        return {
          played: false,
          provider: classifyBackendProvider(data?.provider),
          reason: json?.error?.message || 'Backend TTS returned unsuccessful response',
        };
      }

      const backendProvider = classifyBackendProvider(data.provider);

      if (data.useBrowserFallback || !data.audioBase64) {
        return {
          played: false,
          provider: backendProvider,
          reason: data.useBrowserFallback
            ? 'Backend requested browser synthesis fallback'
            : 'No audioBase64 returned by backend TTS',
        };
      }

      // Resume shared unlocked AudioContext if suspended (best effort)
      try {
        if (sharedAudioContext && sharedAudioContext.state === 'suspended') {
          await sharedAudioContext.resume();
        }
      } catch {
        // Continue to HTMLAudioElement playback
      }

      if (myToken !== this.playbackToken) {
        return { played: false, provider: backendProvider, reason: 'Cancelled' };
      }

      return await this.playAudioBase64(
        data.audioBase64,
        data.mimeType || 'audio/mp3',
        backendProvider,
        cleanText,
        rate,
        options,
        myToken
      );
    } catch (err: unknown) {
      clearTimeout(fetchTimeout);
      if (this.activeAbortController === abortController) {
        this.activeAbortController = null;
      }

      if (myToken !== this.playbackToken) {
        return { played: false, provider: 'neural_tts', reason: 'Cancelled' };
      }

      const message = timedOut
        ? 'Backend TTS request timed out'
        : err instanceof Error
          ? err.message
          : 'Backend TTS request failed';

      return { played: false, provider: 'neural_tts', reason: message };
    }
  }

  private playAudioBase64(
    audioBase64: string,
    mimeType: string,
    provider: TtsProviderId,
    cleanText: string,
    rate: number,
    options: TtsSpeakOptions,
    myToken: number
  ): Promise<{ played: boolean; provider: TtsProviderId; reason?: string }> {
    return new Promise((resolve) => {
      if (typeof Audio === 'undefined') {
        resolve({ played: false, provider, reason: 'HTMLAudioElement unavailable' });
        return;
      }

      const audioSrc = audioBase64.startsWith('data:')
        ? audioBase64
        : `data:${mimeType};base64,${audioBase64}`;

      const audio = new Audio(audioSrc);
      audio.playbackRate = rate;
      this.activeAudio = audio;

      let settled = false;
      const wordCount = Math.max(1, cleanText.split(/\s+/).filter(Boolean).length);
      const defaultSafetyMs = Math.max(6000, (wordCount * 850) / rate) + 3000;

      const settle = (result: { played: boolean; provider: TtsProviderId; reason?: string }, fireOnEnd: boolean) => {
        if (settled) return;
        settled = true;
        this.clearTimers();
        if (this.activeCancelResolver === onCancelled) {
          this.activeCancelResolver = null;
        }
        if (this.activeAudio === audio) {
          this.cleanupAudioElement();
        }
        if (myToken === this.playbackToken) {
          this.speaking = false;
        }
        if (fireOnEnd) {
          options.onEnd?.();
        }
        resolve(result);
      };

      const onCancelled = () => {
        settle({ played: false, provider, reason: 'Cancelled' }, false);
      };

      this.activeCancelResolver = onCancelled;

      this.safetyTimer = setTimeout(() => {
        settle({ played: true, provider }, true);
      }, defaultSafetyMs);

      audio.onloadedmetadata = () => {
        if (settled || myToken !== this.playbackToken) return;
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          this.clearTimers();
          const durationMs = Math.ceil((audio.duration * 1000) / rate) + 2500;
          this.safetyTimer = setTimeout(() => {
            settle({ played: true, provider }, true);
          }, durationMs);
        }
      };

      audio.onended = () => {
        settle({ played: true, provider }, true);
      };

      audio.onerror = () => {
        settle({ played: false, provider, reason: 'Audio element decode/playback error' }, false);
      };

      audio
        .play()
        .then(() => {
          if (settled || myToken !== this.playbackToken) return;
          this.activeProvider = provider;
          this.speaking = true;
          options.onStart?.(provider);
        })
        .catch((err: unknown) => {
          const reason = err instanceof Error ? err.message : 'Audio.play() rejected';
          settle({ played: false, provider, reason }, false);
        });
    });
  }

  private speakViaBrowserSynthesis(
    cleanText: string,
    options: TtsSpeakOptions,
    rate: number,
    myToken: number,
    usedFallback: boolean
  ): Promise<TtsSpeakResult> {
    return new Promise((resolve) => {
      if (myToken !== this.playbackToken) {
        resolve({
          played: false,
          provider: 'browser_speech_synthesis',
          usedFallback,
          cancelled: true,
        });
        return;
      }

      const UtteranceCtor =
        typeof SpeechSynthesisUtterance !== 'undefined'
          ? SpeechSynthesisUtterance
          : (typeof window !== 'undefined'
              ? (window as unknown as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance })
                  .SpeechSynthesisUtterance
              : undefined);

      if (typeof window === 'undefined' || !window.speechSynthesis || !UtteranceCtor) {
        this.activeProvider = 'unavailable';
        this.speaking = false;
        options.onEnd?.();
        resolve({
          played: false,
          provider: 'unavailable',
          usedFallback: true,
          error: 'Browser speech synthesis unavailable',
        });
        return;
      }

      const synth = window.speechSynthesis;
      const locale = resolveLocale(options.language);
      const utterance = new UtteranceCtor(cleanText);
      utterance.lang = locale;
      utterance.rate = rate;
      utterance.pitch = 1.0;

      try {
        const voices = synth.getVoices();
        const chosenVoice = selectBestIndianVoice(voices, locale);
        if (chosenVoice) {
          utterance.voice = chosenVoice;
        }
      } catch {
        // Proceed with locale default
      }

      let settled = false;
      const wordCount = Math.max(1, cleanText.split(/\s+/).filter(Boolean).length);
      const safetyTimeoutMs = Math.max(4500, (wordCount * 750) / rate) + 2500;

      const settle = (result: TtsSpeakResult, fireOnEnd: boolean) => {
        if (settled) return;
        settled = true;
        this.clearTimers();
        if (this.activeCancelResolver === onCancelled) {
          this.activeCancelResolver = null;
        }
        utterance.onend = null;
        utterance.onerror = null;
        utterance.onstart = null;
        if (myToken === this.playbackToken) {
          this.speaking = false;
        }
        if (fireOnEnd) {
          options.onEnd?.();
        }
        resolve(result);
      };

      const onCancelled = () => {
        settle(
          {
            played: false,
            provider: 'browser_speech_synthesis',
            usedFallback,
            cancelled: true,
          },
          false
        );
      };

      this.activeCancelResolver = onCancelled;

      // Chrome pause/resume heartbeat to prevent >15s synthesis stall
      this.heartbeatTimer = setInterval(() => {
        if (settled || myToken !== this.playbackToken) {
          this.clearTimers();
          return;
        }
        try {
          if (synth.speaking) {
            synth.pause();
            synth.resume();
          }
        } catch {
          // Ignore heartbeat pause/resume errors
        }
      }, HEARTBEAT_INTERVAL_MS);

      this.safetyTimer = setTimeout(() => {
        if (settled || myToken !== this.playbackToken) return;
        try {
          synth.cancel();
        } catch {
          // Ignore cancel errors
        }
        settle(
          {
            played: true,
            provider: 'browser_speech_synthesis',
            usedFallback,
          },
          true
        );
      }, safetyTimeoutMs);

      let startedEmitted = false;
      const emitStart = () => {
        if (startedEmitted || settled || myToken !== this.playbackToken) return;
        startedEmitted = true;
        this.activeProvider = 'browser_speech_synthesis';
        this.speaking = true;
        options.onStart?.('browser_speech_synthesis');
      };

      utterance.onstart = () => {
        emitStart();
      };

      utterance.onend = () => {
        settle(
          {
            played: true,
            provider: 'browser_speech_synthesis',
            usedFallback,
          },
          true
        );
      };

      utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
        const errCode = event?.error || 'synthesis-error';
        if (errCode === 'interrupted' || errCode === 'canceled') {
          const wasSuperceded = myToken !== this.playbackToken;
          settle(
            {
              played: false,
              provider: 'browser_speech_synthesis',
              usedFallback,
              cancelled: true,
            },
            !wasSuperceded
          );
          return;
        }

        const errorObj = new Error(`Browser speech synthesis error: ${errCode}`);
        options.onError?.(errorObj);
        settle(
          {
            played: false,
            provider: 'browser_speech_synthesis',
            usedFallback,
            error: errorObj.message,
          },
          true
        );
      };

      try {
        this.activeProvider = 'browser_speech_synthesis';
        this.speaking = true;
        synth.speak(utterance);
        emitStart();
      } catch (err: unknown) {
        const errorObj = err instanceof Error ? err : new Error('synth.speak failed');
        options.onError?.(errorObj);
        settle(
          {
            played: false,
            provider: 'browser_speech_synthesis',
            usedFallback,
            error: errorObj.message,
          },
          true
        );
      }
    });
  }
}

export const reliableTtsEngine = new ReliableTtsEngine();
