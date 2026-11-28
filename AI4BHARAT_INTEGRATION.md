# AI4Bharat Integration Layer — MediKiosk

This document describes the AI4Bharat speech, translation, and clinical language understanding adapter layer added to MediKiosk without breaking existing Faster-Whisper, Pipecat, Edge-TTS, or Ollama/Gemini flows.

## Architecture Overview

Both the Python speech microservice (`speech-service/`) and the Node/TypeScript backend (`server/services/ai4bharat/`) expose clean, modular adapter interfaces:

1. **`ASRProvider`** — Speech-to-Text (`IndicConformerASRProvider` / `IndicConformerASRAdapter`)
2. **`TTSProvider`** — Text-to-Speech (`IndicTTSProvider` / `IndicTTSAdapter`)
3. **`TranslationProvider`** — Bilingual clinical translation (`IndicTrans2Provider` / `IndicTrans2Adapter`)
4. **`LanguageUnderstandingProvider`** — Clinical intake & safety (`DeterministicClinicalLUProvider` / `DeterministicClinicalLUAdapter`, plus optional `AiravataLUProvider`)

### Honesty & Zero-Fabrication Guarantees
- **No fabricated inference:** If AI4Bharat model endpoints or checkpoints are absent, `IndicConformer` refuses to invent transcripts and returns `"AI4Bharat speech recognition is not configured."`
- **Explicit browser fallback for TTS:** When Indic-TTS is unconfigured, `IndicTTSAdapter` returns `{ success: true, useBrowserFallback: true, provider: 'ai4bharat_indic_tts_fallback', message: 'AI4Bharat Indic-TTS is not configured. Using browser speech synthesis fallback.' }`.
- **Original text preservation in translation:** When IndicTrans2 is unconfigured, the bilingual clinical fallback preserves the original patient utterance (`preservedOriginal: true`, `isFallback: true`) alongside matched clinical terms.
- **No generative diagnosis:** Clinical intake and red-flag escalation run through `deterministicClinicalEngine.ts` (`urgent_stop` warns patients to seek immediate Emergency/Casualty care without issuing medical diagnoses).

---

## AI4Bharat Models & Architectural Notes

### 1. ASR — IndicConformer
- **Python Adapter:** `speech-service/services/ai4bharat_adapters.py` (`IndicConformerASRProvider`)
- **TypeScript Adapter:** `server/services/ai4bharat/indicConformer.ts` (`IndicConformerASRAdapter`)
- **Referenced Models:**
  - `ai4bharat/indic-conformer-600m-multilingual`
  - `indicconformer_stt_hi_hybrid_ctc_rnnt_large`
- **Environment Hooks:**
  - `INDICCONFORMER_ENDPOINT` — HTTP endpoint accepting JSON `{ audioBase64, language, filename, modelId }`
  - `INDICCONFORMER_MODEL_PATH` — Local model path (requires NeMo ASR runtime in Python environment)
  - `INDICCONFORMER_MODEL_ID` — Optional override for active model identifier
- **Audio Validation:** Rejects empty buffers, payloads `< 12` bytes, unsupported extensions, non-audio MIME types, and text/HTML/JSON payloads.

### 2. TTS — Indic-TTS (FastPitch + HiFi-GAN) vs IndicF5 vs Indic-Speak
- **Python Adapter:** `IndicTTSProvider` (`TTS_MODEL_COMPARISON`)
- **TypeScript Adapter:** `IndicTTSAdapter`
- **Environment Hooks:**
  - `INDICTTS_ENDPOINT` (or `INDIC_TTS_ENDPOINT`)
  - `INDICTTS_MODEL_PATH` (or `INDIC_TTS_MODEL_PATH`)
- **Comparison:**
  - **Indic-TTS (FastPitch + HiFi-GAN):** Recommended deterministic kiosk baseline when self-hosted; predictable latency and per-language Indian voices.
  - **IndicF5:** Flow-matching TTS with expressive prosody / reference-audio conditioning; higher GPU requirements.
  - **Indic-Speak:** AI4Bharat speech/conversational toolkit reference; verify active release compatibility and model card license before deployment.

### 3. Translation — IndicTrans2
- **Python Adapter:** `IndicTrans2Provider`
- **TypeScript Adapter:** `IndicTrans2Adapter`
- **Environment Hooks:**
  - `INDICTRANS2_ENDPOINT`
  - `INDICTRANS2_MODEL_PATH`
- **Fallback:** Deterministic Hindi ↔ English clinical phrase glossary preserving original patient text.

### 4. Language Understanding — Deterministic Clinical Engine vs Airavata / IndicBERT / IndicBART
- **Primary Clinical Engine:** `server/services/ai4bharat/deterministicClinicalEngine.ts`
  - `evaluateConsentUtterance(transcript, language)` — strict `GRANTED` / `REVOKED` / `UNCLEAR` gating
  - `processDeterministicTurn(params)` — `GeminiResponse`-compatible turn processor with Hindi/English/Hinglish extraction, non-repeating slot progression, immediate red-flag escalation (`urgent_stop`), mandatory read-back confirmation (`Confirm` / `Correct` / `Repeat`), and structured `finalSummary`
  - `applyStructuredCorrection(structuredHistory, field, value, language)`
  - `generateConfirmationSummary(structuredHistory, language)`
  - `DEMO_SCENARIOS` — 3 synthetic scenarios (Hindi fever & headache, English cough, Red-flag chest pain)
- **Why IndicBERT / IndicBART are NOT used as dialogue LLMs:**
  - IndicBERT (encoder) and IndicBART (sequence-to-sequence) are representation/NLU/NLG models, not conversational instruction-following clinical LLMs.
- **Airavata Evaluation Hook (`AiravataLUProvider`):**
  - Supports `AIRAVATA_ENDPOINT` / `AIRAVATA_MODEL_PATH` for `ai4bharat/Airavata`, disabled by default with explicit clinical safety guardrails.

> **Licensing Reminder:** Verify exact licenses on the official AI4Bharat HuggingFace/GitHub model cards for each model before commercial or clinical production deployment.

---

## Operating Modes

Defined in `server/services/ai4bharat/types.ts` and evaluated by `getBharatSystemStatus(requestedMode)` in `server/services/ai4bharat/providerRegistry.ts`:
- `ai4bharat_local` — Uses configured AI4Bharat endpoints/models; automatically reports effective fallback when local ASR is unconfigured.
- `browser_voice` — Uses browser Web Speech API ASR/TTS paired with the deterministic clinical engine.
- `demo` — Runs deterministic synthetic scenarios (`DEMO_SCENARIOS`) without external model dependencies.

---

## Speech Service Endpoints (`speech-service/main.py`)

All existing `/health`, `/transcribe`, `/pipecat/status`, `/pipecat/tts`, and `/pipecat/turn` routes remain untouched. Added routes:

- `GET /ai4bharat/status` — Status of ASR, TTS, Translation, and LU adapters
- `GET /ai4bharat/languages` — Supported Indian languages with BCP-47 and Flores-200 script tags
- `POST /ai4bharat/transcribe` — Multipart audio transcription via `IndicConformerASRProvider` (returns `400` on invalid audio, `503` when unconfigured)
- `POST /ai4bharat/synthesize` — Speech synthesis via `IndicTTSProvider` (returns browser fallback flag when unconfigured)
- `POST /ai4bharat/translate` — Translation via `IndicTrans2Provider` (uses bilingual clinical fallback preserving original text when unconfigured)

---

## Verification

1. **Python Syntax Compilation:**
   ```bash
   python3 -m py_compile speech-service/services/ai4bharat_adapters.py speech-service/main.py
   ```
2. **TypeScript Typecheck:**
   ```bash
   npm run lint
   ```
