/**
 * AI4Bharat Indic-TTS Adapter (TypeScript)
 *
 * Calls INDICTTS_ENDPOINT or `${SPEECH_SERVICE_URL}/ai4bharat/synthesize`.
 * Returns an explicit browser-fallback signal when unconfigured rather than
 * failing or fabricating synthetic audio.
 */

import fs from 'fs';
import type { ProviderStatus, TTSProvider, TTSResult } from './types';

const BROWSER_FALLBACK_MESSAGE =
  'AI4Bharat Indic-TTS is not configured. Using browser speech synthesis fallback.';

function getSpeechServiceUrl(): string {
  return (process.env.SPEECH_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '');
}

function getIndicTtsEndpoint(): string {
  return (process.env.INDICTTS_ENDPOINT || process.env.INDIC_TTS_ENDPOINT || '').trim();
}

function getIndicTtsModelPath(): string {
  return (process.env.INDICTTS_MODEL_PATH || process.env.INDIC_TTS_MODEL_PATH || '').trim();
}

export function resolveTtsLanguage(language?: string): string {
  const cleaned = (language || 'hi').trim().toLowerCase();
  if (!cleaned || cleaned === 'hinglish' || cleaned === 'hi-en' || cleaned === 'en-hi') {
    return 'hi';
  }
  const base = cleaned.split(/[-_]/)[0];
  return base || 'hi';
}

export function resolveTtsVoice(
  language?: string,
  gender: 'female' | 'male' = 'female',
  speaker?: string
): { language: string; voice: string } {
  const resolvedLanguage = resolveTtsLanguage(language);
  const resolvedVoice = (speaker || '').trim() || `indic-tts-${resolvedLanguage}-${gender}`;
  return { language: resolvedLanguage, voice: resolvedVoice };
}

export class IndicTTSAdapter implements TTSProvider {
  readonly name = 'ai4bharat_indic_tts';

  async getStatus(): Promise<ProviderStatus> {
    const endpoint = getIndicTtsEndpoint();
    const modelPath = getIndicTtsModelPath();
    const localModelExists = Boolean(modelPath && fs.existsSync(modelPath));
    const speechUrl = getSpeechServiceUrl();

    if (endpoint) {
      return {
        name: 'AI4Bharat Indic-TTS (FastPitch + HiFi-GAN)',
        provider: this.name,
        configured: true,
        available: true,
        mode: 'endpoint',
        endpoint,
        notes: 'Configured via INDICTTS_ENDPOINT.',
        details: {
          endpointConfigured: true,
          modelPathConfigured: Boolean(modelPath),
          modelPathExists: localModelExists,
        },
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
        const ttsStatus = data?.tts || {};
        const remoteConfigured = Boolean(ttsStatus.configured);
        const remoteEndpointActive = Boolean(ttsStatus.endpointConfigured || ttsStatus.available);
        const configured = remoteConfigured || localModelExists;
        const available = remoteEndpointActive;

        return {
          name: 'AI4Bharat Indic-TTS (FastPitch + HiFi-GAN)',
          provider: this.name,
          configured,
          available,
          mode: available ? 'speech_service' : 'browser_fallback',
          endpoint: `${speechUrl}/ai4bharat/synthesize`,
          notes: available
            ? 'Available via speech-service AI4Bharat Indic-TTS.'
            : configured
            ? 'INDICTTS_MODEL_PATH is configured, but no active Indic-TTS synthesis endpoint is running; using browser speech synthesis fallback.'
            : BROWSER_FALLBACK_MESSAGE,
          details: {
            ...ttsStatus,
            modelPathConfigured: Boolean(modelPath || ttsStatus.modelPathConfigured),
            modelPathExists: localModelExists || Boolean(ttsStatus.modelPathExists),
          },
        };
      }
    } catch {
      // Speech service not running locally
    }

    if (modelPath) {
      return {
        name: 'AI4Bharat Indic-TTS (FastPitch + HiFi-GAN)',
        provider: this.name,
        configured: localModelExists,
        available: false,
        mode: 'browser_fallback',
        notes: localModelExists
          ? 'INDICTTS_MODEL_PATH exists, but no Indic-TTS synthesis runtime or endpoint is active; using browser speech synthesis fallback.'
          : 'INDICTTS_MODEL_PATH is set but the path does not exist on disk. Using browser speech synthesis fallback.',
        details: {
          endpointConfigured: false,
          modelPathConfigured: true,
          modelPathExists: localModelExists,
        },
      };
    }

    return {
      name: 'AI4Bharat Indic-TTS (FastPitch + HiFi-GAN)',
      provider: this.name,
      configured: false,
      available: false,
      mode: 'browser_fallback',
      notes: BROWSER_FALLBACK_MESSAGE,
      details: {
        endpointConfigured: false,
        modelPathConfigured: false,
        modelPathExists: false,
      },
    };
  }

  async synthesize(
    text: string,
    options?: {
      language?: string;
      gender?: 'female' | 'male';
      speaker?: string;
    }
  ): Promise<TTSResult> {
    const cleanText = (text || '').trim();
    const gender = options?.gender || 'female';
    const { language, voice } = resolveTtsVoice(options?.language, gender, options?.speaker);

    if (!cleanText) {
      return {
        success: false,
        provider: this.name,
        language,
        useBrowserFallback: false,
        error: 'Text is required for TTS synthesis.',
      };
    }

    const endpoint = getIndicTtsEndpoint();
    const startedAt = Date.now();

    if (endpoint) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 20000);
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            text: cleanText,
            language,
            gender,
            speaker: options?.speaker || voice,
          }),
          signal: controller.signal,
        }).finally(() => clearTimeout(timer));

        const data: any = await res.json().catch(() => ({}));
        if (res.ok && data?.audioBase64) {
          return {
            success: true,
            audioBase64: data.audioBase64,
            mimeType: data.mimeType || 'audio/wav',
            voice: data.voice || voice,
            language: resolveTtsLanguage(data.language || language),
            provider: this.name,
            useBrowserFallback: false,
            processingTimeMs: Date.now() - startedAt,
          };
        }
      } catch {
        // Fall through cleanly to browser fallback
      }
    }

    const speechUrl = getSpeechServiceUrl();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${speechUrl}/ai4bharat/synthesize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          text: cleanText,
          language,
          gender,
          speaker: options?.speaker || voice,
        }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (res.ok) {
        const data: any = await res.json().catch(() => ({}));
        if (data?.audioBase64 && !data?.useBrowserFallback && !data?.use_browser_fallback) {
          return {
            success: true,
            audioBase64: data.audioBase64,
            mimeType: data.mimeType || 'audio/wav',
            voice: data.voice || voice,
            language: resolveTtsLanguage(data.language || language),
            provider: data.provider || this.name,
            useBrowserFallback: false,
            processingTimeMs: Date.now() - startedAt,
          };
        }
      }
    } catch {
      // Speech service offline -> deterministic browser fallback
    }

    return {
      success: true,
      useBrowserFallback: true,
      provider: 'ai4bharat_indic_tts_fallback',
      voice,
      language,
      message: BROWSER_FALLBACK_MESSAGE,
    };
  }
}
