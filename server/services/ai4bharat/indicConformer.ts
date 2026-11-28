/**
 * AI4Bharat IndicConformer ASR Adapter (TypeScript)
 *
 * Connects to either:
 * 1. Direct INDICCONFORMER_ENDPOINT (if configured)
 * 2. Local Python speech-service `/ai4bharat/transcribe` endpoint
 *
 * Strictly validates audio payloads and fails honestly with
 * "AI4Bharat speech recognition is not configured." when absent.
 */

import type { ASRProvider, ASRResult, ProviderStatus } from './types';

const ALLOWED_EXTENSIONS = new Set(['.wav', '.webm', '.ogg', '.mp3', '.m4a', '.flac', '.aac']);
const MIN_AUDIO_BYTES = 12;
const NOT_CONFIGURED_MESSAGE = 'AI4Bharat speech recognition is not configured.';

export interface NormalizedConformerLanguage {
  requested: string;
  primaryLanguage: string;
  bcp47: string;
  codeSwitching: boolean;
  codeSwitchingLanguages: string[];
}

/**
 * Normalizes requested ASR language for IndicConformer.
 * Maps `hinglish` cleanly to `'hi'` with `'en-IN'` code-switching metadata.
 */
export function normalizeLanguage(language?: string): NormalizedConformerLanguage {
  const cleaned = (language || 'hi').trim().toLowerCase();
  if (cleaned === 'hinglish' || cleaned === 'hi-en' || cleaned === 'en-hi') {
    return {
      requested: 'hinglish',
      primaryLanguage: 'hi',
      bcp47: 'hi-IN',
      codeSwitching: true,
      codeSwitchingLanguages: ['hi', 'en-IN'],
    };
  }

  const base = cleaned.split(/[-_]/)[0] || 'hi';
  if (base === 'en') {
    return {
      requested: cleaned,
      primaryLanguage: 'en',
      bcp47: 'en-IN',
      codeSwitching: false,
      codeSwitchingLanguages: ['en-IN'],
    };
  }

  return {
    requested: cleaned || 'hi',
    primaryLanguage: base,
    bcp47: base === 'hi' ? 'hi-IN' : `${base}-IN`,
    codeSwitching: false,
    codeSwitchingLanguages: [base],
  };
}

/**
 * Normalizes obvious Devanagari/Hinglish medical terms while preserving the
 * patient's original phrasing and never fabricating or guessing symptoms.
 */
export function normalizeMedicalTranscript(rawTranscript: string): string {
  const collapsed = (rawTranscript || '').replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return '';
  }

  let normalized = collapsed
    // Devanagari orthographic & spacing cleanups
    .replace(/बुख़ार|बुक़ार/gu, 'बुखार')
    .replace(/सर\s+दर्द|सिर\s+दर्द/gu, 'सिर दर्द')
    .replace(/डायबिटीज़|डायबिटिज|डाइबिटीज|डायबिटीस/gu, 'डायबिटीज')
    .replace(/बी\s*\.?\s*पी\.?/gu, 'बीपी')
    .replace(/ख़ांसी|खाँसी/gu, 'खांसी')
    // Whole-word Hinglish clarifications preserving original phrasing
    .replace(/\bbukha+r\b(?!\s*\(बुखार\))/giu, 'bukhar (बुखार)')
    .replace(/\bs[ai]r\s+dard\b(?!\s*\(सिर दर्द\))/giu, 'sir dard (सिर दर्द)')
    .replace(/\bdiabete?s\b(?!\s*\(डायबिटीज\))/giu, (match) => `${match} (डायबिटीज)`)
    .replace(/\bb\.?\s*p\.?\b(?!\s*\(बीपी\))/giu, 'BP (बीपी)');

  return normalized.replace(/\s+/g, ' ').trim();
}

function getSpeechServiceUrl(): string {
  return (process.env.SPEECH_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '');
}

function getIndicConformerEndpoint(): string {
  return (process.env.INDICCONFORMER_ENDPOINT || '').trim();
}

function getIndicConformerModelPath(): string {
  return (process.env.INDICCONFORMER_MODEL_PATH || '').trim();
}

export function validateAudioBuffer(
  audioBuffer: Buffer,
  filename?: string,
  mimeType?: string
): { valid: boolean; error?: string } {
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
    return { valid: false, error: 'Empty audio buffer provided.' };
  }

  if (audioBuffer.length < MIN_AUDIO_BYTES) {
    return {
      valid: false,
      error: `Audio payload too small (${audioBuffer.length} bytes) to contain valid audio.`,
    };
  }

  if (filename) {
    const dotIdx = filename.lastIndexOf('.');
    const ext = dotIdx >= 0 ? filename.slice(dotIdx).toLowerCase() : '';
    if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
      return { valid: false, error: `Unsupported audio file extension '${ext}'.` };
    }
  }

  if (mimeType) {
    const normalizedMime = mimeType.toLowerCase().trim();
    if (
      normalizedMime &&
      !normalizedMime.startsWith('audio/') &&
      !normalizedMime.includes('webm') &&
      !normalizedMime.includes('ogg') &&
      normalizedMime !== 'application/octet-stream'
    ) {
      return { valid: false, error: `Unsupported audio MIME type '${mimeType}'.` };
    }
  }

  const headText = audioBuffer.subarray(0, 16).toString('utf8').trimStart();
  if (
    headText.startsWith('{') ||
    headText.startsWith('[') ||
    headText.startsWith('<html') ||
    headText.startsWith('<!DOCTYPE')
  ) {
    return { valid: false, error: 'Invalid audio payload: received text/markup instead of audio bytes.' };
  }

  return { valid: true };
}

export class IndicConformerASRAdapter implements ASRProvider {
  readonly name = 'ai4bharat_indic_conformer';

  async getStatus(): Promise<ProviderStatus> {
    const endpoint = getIndicConformerEndpoint();
    const modelPath = getIndicConformerModelPath();
    const speechUrl = getSpeechServiceUrl();

    if (endpoint) {
      return {
        name: 'AI4Bharat IndicConformer ASR',
        provider: this.name,
        configured: true,
        available: true,
        mode: 'endpoint',
        endpoint,
        modelId: process.env.INDICCONFORMER_MODEL_ID || 'ai4bharat/indic-conformer-600m-multilingual',
        notes: 'Configured via INDICCONFORMER_ENDPOINT.',
      };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(`${speechUrl}/ai4bharat/status`, {
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (res.ok) {
        const data: any = await res.json();
        const asrStatus = data?.asr || {};
        return {
          name: 'AI4Bharat IndicConformer ASR',
          provider: this.name,
          configured: Boolean(asrStatus.configured),
          available: Boolean(asrStatus.configured),
          mode: asrStatus.mode || (asrStatus.configured ? 'speech_service' : 'unconfigured'),
          endpoint: `${speechUrl}/ai4bharat/transcribe`,
          modelId: asrStatus.activeModelId || 'ai4bharat/indic-conformer-600m-multilingual',
          notes: asrStatus.configured
            ? 'Available via speech-service AI4Bharat adapter.'
            : NOT_CONFIGURED_MESSAGE,
          details: asrStatus,
        };
      }
    } catch {
      // Speech service not running locally
    }

    return {
      name: 'AI4Bharat IndicConformer ASR',
      provider: this.name,
      configured: Boolean(modelPath),
      available: false,
      mode: 'unconfigured',
      modelId: process.env.INDICCONFORMER_MODEL_ID || 'ai4bharat/indic-conformer-600m-multilingual',
      notes: NOT_CONFIGURED_MESSAGE,
    };
  }

  async transcribe(
    audioBuffer: Buffer,
    options?: {
      language?: string;
      filename?: string;
      mimeType?: string;
    }
  ): Promise<ASRResult> {
    const validation = validateAudioBuffer(audioBuffer, options?.filename, options?.mimeType);
    if (!validation.valid) {
      return {
        success: false,
        text: '',
        transcript: '',
        provider: this.name,
        configured: Boolean(getIndicConformerEndpoint() || getIndicConformerModelPath()),
        error: validation.error,
        errorCode: 'INVALID_AUDIO',
      };
    }

    const langConfig = normalizeLanguage(options?.language);
    const language = langConfig.primaryLanguage;
    const filename = options?.filename || 'recording.wav';
    const mimeType = options?.mimeType || 'audio/wav';
    const directEndpoint = getIndicConformerEndpoint();
    const startedAt = Date.now();

    // 1. Direct INDICCONFORMER_ENDPOINT hook
    if (directEndpoint) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30000);
        const res = await fetch(directEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            audioBase64: audioBuffer.toString('base64'),
            language,
            requestedLanguage: langConfig.requested,
            bcp47: langConfig.bcp47,
            codeSwitching: langConfig.codeSwitching,
            codeSwitchingLanguages: langConfig.codeSwitchingLanguages,
            filename,
            modelId: process.env.INDICCONFORMER_MODEL_ID || 'ai4bharat/indic-conformer-600m-multilingual',
          }),
          signal: controller.signal,
        }).finally(() => clearTimeout(timer));

        const data: any = await res.json().catch(() => ({}));
        const elapsed = Date.now() - startedAt;

        if (!res.ok || data?.success === false) {
          return {
            success: false,
            text: '',
            transcript: '',
            language: langConfig.requested,
            provider: this.name,
            configured: true,
            processingTimeMs: elapsed,
            error: data?.error || `IndicConformer endpoint failed with HTTP ${res.status}.`,
            errorCode: data?.errorCode || 'ENDPOINT_ERROR',
          };
        }

        const rawTranscript = String(data?.text || data?.transcript || '').trim();
        const transcript = normalizeMedicalTranscript(rawTranscript);
        return {
          success: true,
          text: transcript,
          transcript,
          language: data?.language || langConfig.requested,
          detectedLanguage: data?.detectedLanguage || data?.language || language,
          confidence: data?.confidence,
          modelId: data?.modelId,
          provider: this.name,
          configured: true,
          processingTimeMs: elapsed,
        };
      } catch (err: any) {
        return {
          success: false,
          text: '',
          transcript: '',
          language: langConfig.requested,
          provider: this.name,
          configured: true,
          processingTimeMs: Date.now() - startedAt,
          error: `AI4Bharat IndicConformer endpoint error: ${err?.message || 'unreachable'}`,
          errorCode: 'ENDPOINT_UNREACHABLE',
        };
      }
    }

    // 2. Python speech-service /ai4bharat/transcribe hook
    const speechUrl = getSpeechServiceUrl();
    try {
      const formData = new FormData();
      const blob = new Blob([new Uint8Array(audioBuffer)], { type: mimeType });
      formData.append('file', blob, filename);
      formData.append('language', language);
      if (langConfig.codeSwitching) {
        formData.append('codeSwitchingLanguages', JSON.stringify(langConfig.codeSwitchingLanguages));
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(`${speechUrl}/ai4bharat/transcribe`, {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      const data: any = await res.json().catch(() => ({}));
      const elapsed = Date.now() - startedAt;

      if (!res.ok || data?.success === false) {
        return {
          success: false,
          text: '',
          transcript: '',
          language: langConfig.requested,
          provider: this.name,
          configured: Boolean(data?.configured),
          processingTimeMs: elapsed,
          error: data?.error || NOT_CONFIGURED_MESSAGE,
          errorCode: data?.errorCode || 'NOT_CONFIGURED',
        };
      }

      const rawTranscript = String(data?.text || data?.transcript || '').trim();
      const transcript = normalizeMedicalTranscript(rawTranscript);
      return {
        success: true,
        text: transcript,
        transcript,
        language: data?.language || langConfig.requested,
        detectedLanguage: data?.detectedLanguage || data?.language || language,
        confidence: data?.confidence,
        modelId: data?.modelId,
        provider: this.name,
        configured: true,
        processingTimeMs: elapsed,
      };
    } catch {
      return {
        success: false,
        text: '',
        transcript: '',
        language: langConfig.requested,
        provider: this.name,
        configured: false,
        processingTimeMs: Date.now() - startedAt,
        error: NOT_CONFIGURED_MESSAGE,
        errorCode: 'NOT_CONFIGURED',
      };
    }
  }
}
