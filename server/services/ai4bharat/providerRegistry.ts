/**
 * AI4Bharat Provider Registry & System Status
 *
 * Exports singleton adapter instances and computes honest runtime status
 * across `ai4bharat_local`, `browser_voice`, and `demo` operating modes.
 */

import { IndicConformerASRAdapter } from './indicConformer';
import { IndicTTSAdapter } from './indicTts';
import { IndicTrans2Adapter } from './indicTrans2';
import { DeterministicClinicalLUAdapter } from './deterministicClinicalEngine';
import type { OperatingMode, ProviderStatus } from './types';

export const indicConformerAdapter = new IndicConformerASRAdapter();
export const indicTtsAdapter = new IndicTTSAdapter();
export const indicTrans2Adapter = new IndicTrans2Adapter();
export const deterministicLuAdapter = new DeterministicClinicalLUAdapter();

export interface BharatSystemStatus {
  requestedMode: OperatingMode;
  effectiveMode: OperatingMode;
  speechServiceUrl: string;
  providers: {
    asr: ProviderStatus;
    tts: ProviderStatus;
    translation: ProviderStatus;
    languageUnderstanding: ProviderStatus;
  };
  capabilities: {
    localIndicAsrReady: boolean;
    localIndicTtsReady: boolean;
    localIndicTransReady: boolean;
    browserSpeechFallbackAvailable: boolean;
    deterministicClinicalIntakeReady: boolean;
    demoModeReady: boolean;
  };
  notes: string[];
}

export async function getBharatSystemStatus(
  requestedMode: OperatingMode = 'ai4bharat_local'
): Promise<BharatSystemStatus> {
  const [asr, tts, translation, languageUnderstanding] = await Promise.all([
    indicConformerAdapter.getStatus(),
    indicTtsAdapter.getStatus(),
    indicTrans2Adapter.getStatus(),
    deterministicLuAdapter.getStatus(),
  ]);

  const localIndicAsrReady = Boolean(asr.configured && asr.available);
  const localIndicTtsReady = Boolean(tts.configured && tts.available);
  const localIndicTransReady = Boolean(translation.configured && translation.available);

  let effectiveMode: OperatingMode = requestedMode;
  const notes: string[] = [];

  if (requestedMode === 'ai4bharat_local' && !localIndicAsrReady) {
    effectiveMode = 'browser_voice';
    notes.push(
      'AI4Bharat IndicConformer ASR is not configured; browser voice or demo mode should be used until INDICCONFORMER_ENDPOINT or INDICCONFORMER_MODEL_PATH is configured.'
    );
  }
  if (!localIndicTtsReady) {
    notes.push(
      'AI4Bharat Indic-TTS is not configured; browser speech synthesis fallback is active.'
    );
  }
  if (!localIndicTransReady) {
    notes.push(
      'AI4Bharat IndicTrans2 is not configured; deterministic Hindi<->English clinical phrase fallback preserving original patient text is active.'
    );
  }
  notes.push(
    'Clinical dialogue & red-flag triage use the deterministic clinical engine; IndicBERT/IndicBART are not conversational LLMs.'
  );

  return {
    requestedMode,
    effectiveMode,
    speechServiceUrl: (process.env.SPEECH_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, ''),
    providers: {
      asr,
      tts,
      translation,
      languageUnderstanding,
    },
    capabilities: {
      localIndicAsrReady,
      localIndicTtsReady,
      localIndicTransReady,
      browserSpeechFallbackAvailable: true,
      deterministicClinicalIntakeReady: true,
      demoModeReady: true,
    },
    notes,
  };
}
