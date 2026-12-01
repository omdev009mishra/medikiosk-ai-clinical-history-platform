import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { indicConformerAdapter, indicTtsAdapter } from './ai4bharat';
import { isRealApiKey } from '../ai/provider';

/**
 * Express Speech Recognition & Neural Synthesis Service
 * Communicates over localhost with Faster-Whisper microservice (port 8001)
 * and includes native embedded Neural TTS with LRU caching.
 */

export interface TranscriptionResult {
  success: boolean;
  text: string;
  transcript?: string;
  rawTranscript?: string;
  normalizedTranscript?: string;
  language?: string;
  languageProbability?: number;
  processingTimeMs?: number;
  segments?: Array<{ id: number; start: number; end: number; text: string }>;
  error?: string;
  errorCode?: 'SPEECH_SERVICE_UNAVAILABLE' | 'INVALID_AUDIO' | 'TRANSCRIPTION_TIMEOUT' | 'PROCESSING_ERROR';
  gpuAccelerated?: boolean;
  orchestratedBy?: string;
  provider?: string;
}

export interface SpeechServiceHealthStatus {
  status: string;
  speechServiceReachable: boolean;
  serviceUrl: string;
  model?: string;
  device?: string;
  computeType?: string;
  gpuEnabled?: boolean;
  cudaDevices?: number;
  defaultLanguage?: string;
  error?: string;
}

export interface SynthesisResult {
  success: boolean;
  audioBase64?: string;
  mimeType?: string;
  durationSec?: number;
  voice?: string;
  language?: string;
  error?: string;
  useBrowserFallback?: boolean;
  provider?: string;
  isSimulated?: boolean;
}

export function getSpeechServiceUrl(): string {
  return (process.env.SPEECH_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '');
}

// In-memory LRU cache for synthesized neural audio (fast playback for common phrases)
const ttsMemoryCache = new Map<string, SynthesisResult>();
const MAX_CACHE_SIZE = 150;

/**
 * Embedded Neural Voice Engine (Edge Neural TTS)
 * Generates natural Indian English (en-IN-NeerjaNeural / en-IN-PrabhatNeural)
 * and Hindi (hi-IN-SwaraNeural / hi-IN-MadhurNeural) without robotic artifacts.
 */
async function synthesizeWithLocalNeuralEngine(
  text: string,
  language: string = 'en',
  gender: string = 'female',
  voice?: string
): Promise<SynthesisResult> {
  const cleanText = text.trim();
  const cacheKey = `${language}:${gender}:${voice || 'default'}:${cleanText}`;
  if (ttsMemoryCache.has(cacheKey)) {
    return ttsMemoryCache.get(cacheKey)!;
  }

  // Auto-discover python environment
  const venvPython = path.join(process.cwd(), 'speech-service', '.venv', 'bin', 'python');
  const tmpPython = '/tmp/tts-env/bin/python';
  let pythonBin = 'python3';
  if (fs.existsSync(venvPython)) {
    pythonBin = venvPython;
  } else if (fs.existsSync(tmpPython)) {
    pythonBin = tmpPython;
  }

  const scriptPath = path.join(process.cwd(), 'scripts', 'synthesize.py');

  return new Promise<SynthesisResult>((resolve) => {
    const args = [
      scriptPath,
      '--text', cleanText,
      '--language', language,
      '--gender', gender,
      '--base64',
      '--json',
    ];
    if (voice) {
      args.push('--voice', voice);
    }

    const proc = spawn(pythonBin, args);
    let stdoutData = '';
    let stderrData = '';

    const timeout = setTimeout(() => {
      try { proc.kill(); } catch (_) {}
      resolve({
        success: false,
        error: 'Neural TTS generation timed out after 10000ms',
      });
    }, 10000);

    proc.stdout.on('data', (d) => { stdoutData += d.toString(); });
    proc.stderr.on('data', (d) => { stderrData += d.toString(); });

    proc.on('close', (code) => {
      clearTimeout(timeout);
      if (code === 0 && stdoutData) {
        try {
          const parsed = JSON.parse(stdoutData.trim());
          if (parsed.success) {
            const result: SynthesisResult = {
              success: true,
              audioBase64: parsed.audioBase64,
              mimeType: parsed.mimeType || 'audio/mp3',
              voice: parsed.voice,
              language: parsed.language,
            };

            // Manage LRU cache size
            if (ttsMemoryCache.size >= MAX_CACHE_SIZE) {
              const oldestKey = ttsMemoryCache.keys().next().value;
              if (oldestKey) ttsMemoryCache.delete(oldestKey);
            }
            ttsMemoryCache.set(cacheKey, result);

            return resolve(result);
          }
        } catch (_) {}
      }

      resolve({
        success: false,
        error: stderrData || `Neural TTS process exited with code ${code}`,
      });
    });

    proc.on('error', (err) => {
      clearTimeout(timeout);
      resolve({
        success: false,
        error: err.message,
      });
    });
  });
}

/**
 * Checks Pipecat service status and supported languages.
 */
export async function checkPipecatStatus(): Promise<any> {
  const serviceUrl = getSpeechServiceUrl();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    const response = await fetch(`${serviceUrl}/pipecat/status`, {
      method: 'GET',
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (response.ok) {
      const data = await response.json();
      return { success: true, ...data };
    }
    return { success: false, error: `Pipecat status returned ${response.status}` };
  } catch (err: any) {
    return { success: false, error: err.message || 'Pipecat service unreachable' };
  }
}

/**
 * Synthesizes high-fidelity speech.
 * Primary: High-fidelity Neural TTS engine (en-IN-NeerjaNeural / en-IN-PrabhatNeural / hi-IN-SwaraNeural).
 * Fallback: External speech-service microservice if configured.
 */
export async function synthesizeSpeech(
  text: string,
  language: string = 'en',
  gender: string = 'female',
  voice?: string
): Promise<SynthesisResult> {
  if (!text || !text.trim()) {
    return { success: false, error: 'Empty text provided for synthesis' };
  }

  // 1. Direct local Neural synthesis
  try {
    const localResult = await synthesizeWithLocalNeuralEngine(text, language, gender, voice);
    if (localResult.success && localResult.audioBase64) {
      return localResult;
    }
  } catch (err) {
    console.warn('[speechService] Direct neural synthesis warning, trying microservice fallback:', err);
  }

  // 2. Microservice fallback (if Python port 8001 is active)
  const serviceUrl = getSpeechServiceUrl();
  try {
    const controller = new AbortController();
    const timeoutMs = 2500;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const response = await fetch(`${serviceUrl}/pipecat/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: text.trim(),
        language,
        gender,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (response.ok) {
      const data: any = await response.json();
      if (data.audioBase64) {
        return {
          success: data.success ?? true,
          audioBase64: data.audioBase64,
          mimeType: data.mimeType || 'audio/mp3',
          durationSec: data.durationSec,
          voice: data.voice,
          language: data.language,
          provider: data.provider || 'speech_service_pipecat',
        };
      }
    }
  } catch (_) {
    // Ignore microservice unreachable errors
  }

  // 3. AI4Bharat Indic-TTS adapter / Browser Speech Synthesis fallback
  try {
    const indicResult = await indicTtsAdapter.synthesize(text.trim(), {
      language,
      gender: gender === 'male' ? 'male' : 'female',
      speaker: voice,
    });

    if (indicResult.success && indicResult.audioBase64 && !indicResult.useBrowserFallback) {
      return {
        success: true,
        audioBase64: indicResult.audioBase64,
        mimeType: indicResult.mimeType || 'audio/wav',
        voice: indicResult.voice || voice,
        language: indicResult.language || language,
        provider: indicResult.provider,
        useBrowserFallback: false,
      };
    }

    if (indicResult.useBrowserFallback) {
      return {
        success: true,
        useBrowserFallback: true,
        provider: 'browser_speech_synthesis',
        language,
        voice,
      };
    }

    return {
      success: false,
      error: indicResult.error || 'All neural voice synthesis engines failed.',
    };
  } catch (_) {
    return {
      success: true,
      useBrowserFallback: true,
      provider: 'browser_speech_synthesis',
      language,
      voice,
    };
  }
}

/**
 * Checks connectivity and model health of the Python Faster-Whisper service.
 */
export async function checkSpeechServiceHealth(): Promise<SpeechServiceHealthStatus> {
  const serviceUrl = getSpeechServiceUrl();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);

    const response = await fetch(`${serviceUrl}/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (response.ok) {
      const data: any = await response.json();
      return {
        status: data.status || 'healthy',
        speechServiceReachable: true,
        serviceUrl,
        model: data.model,
        device: data.device,
        computeType: data.compute_type || data.computeType,
        gpuEnabled: data.gpuEnabled ?? (data.device === 'cuda'),
        cudaDevices: data.cudaDevices,
        defaultLanguage: data.defaultLanguage || data.default_language,
      };
    }
    return {
      status: 'degraded',
      speechServiceReachable: false,
      serviceUrl,
      error: `Speech service returned status ${response.status}`,
    };
  } catch (err: any) {
    return {
      status: 'offline',
      speechServiceReachable: false,
      serviceUrl,
      error: 'Voice service is temporarily unavailable. Ensure Python speech-service is running on ' + serviceUrl,
    };
  }
}

/**
 * Transcribes audio buffer via Python Faster-Whisper microservice.
 */
export async function transcribeAudio(
  fileBuffer: Buffer,
  fileName: string = 'recording.webm',
  mimeType: string = 'audio/webm',
  language?: string
): Promise<TranscriptionResult> {
  const serviceUrl = getSpeechServiceUrl();

  if (!fileBuffer || fileBuffer.length === 0) {
    return {
      success: false,
      text: '',
      error: 'Empty audio buffer received.',
      errorCode: 'INVALID_AUDIO',
    };
  }

  if (process.env.INDICCONFORMER_ENDPOINT?.trim()) {
    const indicResult = await indicConformerAdapter.transcribe(fileBuffer, {
      language,
      filename: fileName,
      mimeType,
    });
    if (indicResult.success) {
      const transcriptText = indicResult.transcript || indicResult.text;
      return {
        success: true,
        text: transcriptText,
        transcript: transcriptText,
        rawTranscript: transcriptText,
        normalizedTranscript: transcriptText,
        language: indicResult.detectedLanguage || indicResult.language || language,
        processingTimeMs: indicResult.processingTimeMs,
        provider: indicResult.provider,
        orchestratedBy: indicResult.provider,
      };
    }
    if (indicResult.errorCode === 'INVALID_AUDIO') {
      return {
        success: false,
        text: '',
        error: indicResult.error || 'Invalid audio payload.',
        errorCode: 'INVALID_AUDIO',
        provider: indicResult.provider,
      };
    }
    console.warn('[speechService] IndicConformer transcription failed, falling back to speech-service:', indicResult.error);
  }

  try {
    const formData = new FormData();
    const blob = new Blob([fileBuffer], { type: mimeType });
    formData.append('file', blob, fileName);
    if (language) {
      formData.append('language', language);
    }

    const controller = new AbortController();
    const timeoutMs = Number(process.env.AI_TIMEOUT) || 60000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    console.log(`[PIPECAT DEBUG] Forwarding audio turn to Pipecat Voice Service at ${serviceUrl}/pipecat/turn (${fileBuffer.length} bytes, ${fileName}, ${mimeType}, language: ${language || 'auto'})`);
    let response = await fetch(`${serviceUrl}/pipecat/turn`, {
      method: 'POST',
      body: formData,
      signal: controller.signal,
    });

    if (!response.ok && response.status === 404) {
      console.warn('[PIPECAT DEBUG] /pipecat/turn not found, falling back to /transcribe');
      response = await fetch(`${serviceUrl}/transcribe`, {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      });
    }

    clearTimeout(timer);
    console.log(`[PIPECAT DEBUG] Pipecat turn response received (HTTP ${response.status})`);

    if (!response.ok) {
      const errData: any = await response.json().catch(() => ({}));
      const errMsg =
        typeof errData?.error === 'object'
          ? errData.error.message
          : errData?.error || `Speech service returned error ${response.status}`;
      const errCode = response.status === 400 ? 'INVALID_AUDIO' : 'PROCESSING_ERROR';

      return {
        success: false,
        text: '',
        error: errMsg,
        errorCode: errCode,
      };
    }

    const data: any = await response.json();
    const rawTranscript = data.rawTranscript || data.raw_transcript || data.transcript || data.text || '';
    const normalizedTranscript = data.normalizedTranscript || data.normalized_transcript || data.transcript || data.text || '';
    const transcriptText = normalizedTranscript || rawTranscript;
    console.log(`[PIPECAT DEBUG] Turn orchestrated by: ${data.orchestratedBy || 'pipecat'} (Duration: ${data.duration}s, Language: ${data.detectedLanguage || data.language})`);
    console.log(`[VOICE DEBUG 12] Transcript generated (chars: ${transcriptText.length})`);
    return {
      success: data.success ?? true,
      text: transcriptText,
      transcript: transcriptText,
      rawTranscript,
      normalizedTranscript,
      language: data.detectedLanguage || data.detected_language || data.language,
      languageProbability: data.language_probability,
      processingTimeMs: data.processing_time_ms || (data.duration ? Math.round(data.duration * 1000) : 0),
      segments: data.segments || [],
      gpuAccelerated: data.gpu_accelerated ?? false,
      orchestratedBy: data.orchestratedBy || 'pipecat',
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return {
        success: false,
        text: '',
        error: 'Speech recognition timed out. Please try again or type your answer.',
        errorCode: 'TRANSCRIPTION_TIMEOUT',
      };
    }
    console.warn('[Speech Client Error] Could not reach speech service:', err?.message || err, 'cause:', err?.cause);

    // Safe single retry on transient socket glitch
    try {
      await new Promise((r) => setTimeout(r, 250));
      const retryForm = new FormData();
      const retryBlob = new Blob([fileBuffer], { type: mimeType });
      retryForm.append('file', retryBlob, fileName);
      if (language) retryForm.append('language', language);
      const retryRes = await fetch(`${serviceUrl}/transcribe`, {
        method: 'POST',
        body: retryForm,
      });
      if (retryRes.ok) {
        const data: any = await retryRes.json();
        const rawTranscript = data.rawTranscript || data.raw_transcript || data.transcript || data.text || '';
        const normalizedTranscript = data.normalizedTranscript || data.normalized_transcript || data.transcript || data.text || '';
        return {
          success: true,
          text: normalizedTranscript || rawTranscript,
          transcript: normalizedTranscript || rawTranscript,
          rawTranscript,
          normalizedTranscript,
          language: data.detectedLanguage || data.detected_language || data.language,
          languageProbability: data.language_probability,
          processingTimeMs: data.processing_time_ms || 0,
          segments: data.segments || [],
          gpuAccelerated: data.gpu_accelerated ?? false,
        };
      }
    } catch (retryErr) {
      console.warn('[Speech Client Retry Failed]:', retryErr);
    }

    // Fallback to Groq Whisper Free API (whisper-large-v3-turbo) if GROQ_API_KEY is configured
    const groqApiKey = (process.env.GROQ_API_KEY || '').trim();
    if (isRealApiKey(groqApiKey)) {
      try {
        const startTime = Date.now();
        const groqForm = new FormData();
        const blob = new Blob([fileBuffer], { type: mimeType });
        groqForm.append('file', blob, fileName);
        groqForm.append('model', process.env.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo');
        if (language && language !== 'auto') {
          groqForm.append('language', language.split('-')[0]);
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30000);
        const groqRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${groqApiKey}` },
          body: groqForm,
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (groqRes.ok) {
          const groqData: any = await groqRes.json();
          const text = (groqData?.text || '').trim();
          if (text) {
            return {
              success: true,
              text,
              transcript: text,
              rawTranscript: text,
              normalizedTranscript: text,
              language: groqData?.language || language,
              processingTimeMs: Date.now() - startTime,
              provider: 'groq_whisper',
              orchestratedBy: 'groq-whisper-large-v3-turbo',
            };
          }
        } else {
          const errBody = await groqRes.text().catch(() => '');
          console.warn(`[speechService] Groq Whisper returned HTTP ${groqRes.status}: ${errBody.slice(0, 150)}`);
        }
      } catch (groqErr: any) {
        console.warn('[speechService] Groq Whisper fallback failed:', groqErr?.message || groqErr);
      }
    }

    return {
      success: false,
      text: '',
      error: 'Voice service is temporarily unavailable. Please type your response or use browser voice input.',
      errorCode: 'SPEECH_SERVICE_UNAVAILABLE',
    };
  }
}
