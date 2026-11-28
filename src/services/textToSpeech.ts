/**
 * Multilingual Text-to-Speech Engine for MediKiosk Voice Loop
 *
 * Delegates to the reliable zero-hang TTS engine (`reliableTtsEngine`) while
 * preserving the backwards-compatible `speakText`, `stopTextToSpeech`, and
 * `unlockAudioOutput` exports used by LanguageStep, ConsentStep, and SpeechService.
 */

import { reliableTtsEngine, unlockAudioOutput } from './reliableTtsEngine';

export { unlockAudioOutput };

/**
 * Main Text-to-Speech Invocation.
 * Prefers high-fidelity Neural / AI4Bharat TTS from backend; gracefully falls back to browser synthesis.
 */
export async function speakText(text: string, lang: string = 'en', voice?: string): Promise<void> {
  await reliableTtsEngine.speak(text, {
    language: lang,
    voice,
  });
}

/**
 * Instantly stops any active audio playback, synthesis, or network request.
 * Implements instant barge-in / user interruption.
 */
export function stopTextToSpeech(): void {
  reliableTtsEngine.stopAll();
}
