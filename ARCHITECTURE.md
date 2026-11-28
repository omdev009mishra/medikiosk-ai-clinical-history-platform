# MediKiosk — Build for Bharat (Round 2) Architecture

**Zero-API-Key, Voice-First Multilingual Clinical History Architecture** built directly on top of the existing MediKiosk platform (`medikiosk-ai-clinical-history-platform`).

---

## 1. Integration Strategy (Preserving MediKiosk + Adding Bharat Round 2)

The Build for Bharat Round 2 layer extends the existing MediKiosk stack **in-place without breaking existing hospital workflows, APIs, or storage**. All core MediKiosk modules remain operational while new Bharat voice-first, deterministic, and AI4Bharat-ready components plug in cleanly alongside them.

### Preserved MediKiosk Capabilities
| Layer | Existing Modules Preserved | Role |
| :--- | :--- | :--- |
| **Frontend (React 19 + Vite 6)** | `PatientKiosk` (`LanguageStep`, `IdentifyStep`, `ConsentStep`, `InterviewStep`, `DocumentUploadStep`, `ReviewSubmitStep`), `DoctorWorkstation`, `AdminPortal`, `FHIRViewerModal`, `AuditLogModal` | Multi-role kiosk, doctor review queue, hospital admin portal, and ABDM/FHIR bundle inspection. |
| **Express Server & Real-Time WS** | `server.ts`, `server/routes/api.ts`, `LiveVoiceSession` (`server/services/liveVoiceSession.ts` on `/api/live-voice`) | Unified HTTP/HTTPS + WebSocket server, CORS/CSP security headers, health probes (`/health`, `/ready`). |
| **ABDM / FHIR & Clinical Rules** | `server/services/abdmService.ts`, `server/rules/redFlags.ts`, `clinicalEngine.ts`, `adaptiveInterviewService.ts`, `interviewSafetyService.ts` | ABDM R4 FHIR Bundle export (`mapEncounterToFHIR`), deterministic red-flag detection, and clinical validation. |
| **Speech Microservice (Python)** | `speech-service/main.py` (`Faster-Whisper` `/transcribe`, Pipecat `/pipecat/status`, `/pipecat/tts`, `/pipecat/turn`, Edge Neural TTS) | Local GPU/CPU speech-to-text and neural multilingual TTS with Express LRU caching (`server/services/speechService.ts`). |
| **Persistence** | `server/db/store.ts` (`ClinicalStore` file-backed JSON in `data/`), `server/db/dbClient.ts` (`DatabaseClient` optional PostgreSQL via `DATABASE_URL`) | Dual file-backed JSON and optional PostgreSQL persistence with audit logging and idempotency tracking. |

### Added Build for Bharat Round 2 Capabilities
- **Zero-API-Key Deterministic Clinical History Engine:** Rule-driven, one-question-at-a-time multilingual symptom intake, structured slot extraction, and red-flag screening that functions with zero cloud keys and zero external LLM dependencies.
- **SQLite Prototype Persistence (`node:sqlite`):** Built-in Node.js SQLite storage (using native `node:sqlite`, zero native-addon build required on Node 22+/26) storing Bharat intake sessions, explicit consent records, turn transcripts, and structured clinical summaries alongside the existing JSON `ClinicalStore`.
- **Voice Consent & Confirmation/Correction Loop:** Explicit spoken or tapped patient consent gate before clinical questioning, plus read-back confirmation and targeted field correction before finalizing the structured summary/token.
- **AI4Bharat Adapter Layer (`server/services/ai4bharat/*`):** Modular adapter interfaces for Indic Conformer / IndicASR (STT), IndicF5 / IndicTTS (TTS), and IndicTrans2 (translation), bridged to the Express `/api/bharat/*` routes and optional Python `speech-service` `/ai4bharat/*` endpoints, with automatic fallback to browser/deterministic paths when local models are absent.

---

## 2. System Architecture Diagram

```mermaid
flowchart LR
    subgraph Client["Patient Browser (React 19 PatientKiosk)"]
        WebSpeech["Web Speech API (STT/TTS)"]
        MediaRec["MediaRecorder (Audio Capture)"]
        TextFallback["Fallback Text & Tap Controls"]
    end

    subgraph Express["Express Server (server.ts)"]
        BharatAPI["/api/bharat/* Routes"]
        ExistingAPI["/api/* Existing MediKiosk Routes"]
        AI4BAdapters["server/services/ai4bharat/* (Deterministic Engine + STT/TTS/Trans Adapters)"]
        LiveWS["LiveVoiceSession (WS /api/live-voice)"]
    end

    subgraph PrimaryStorage["Local Zero-Config Persistence"]
        SQLiteDB["SQLite (node:sqlite Prototype Store)"]
        JSONStore["ClinicalStore (data/*.json File-Backed Store)"]
    end

    subgraph OptionalServices["Optional Enhanced Services"]
        PySpeech["Python speech-service (/ai4bharat/*, /pipecat/*, Faster-Whisper, Edge-TTS)"]
        PostgresDB["Optional PostgreSQL (DATABASE_URL)"]
        OptionalLLM["Optional Gemini / Ollama (MedGemma / Qwen)"]
    end

    WebSpeech --> BharatAPI
    MediaRec --> BharatAPI
    MediaRec --> LiveWS
    TextFallback --> BharatAPI

    BharatAPI --> AI4BAdapters
    ExistingAPI --> LiveWS
    AI4BAdapters --> SQLiteDB
    ExistingAPI --> JSONStore
    BharatAPI --> JSONStore

    AI4BAdapters -. "When SPEECH_SERVICE_URL reachable" .-> PySpeech
    JSONStore -. "When DATABASE_URL set" .-> PostgresDB
    ExistingAPI -. "When API key / OLLAMA_BASE_URL set" .-> OptionalLLM
```

---

## 3. Operating Modes & Zero-API-Key Startup Behavior

The platform operates across **three modes** so kiosks work reliably in rural/offline clinics, standard browsers, and offline demos without mandatory API keys:

| Mode | Trigger / Environment | STT / TTS Path | Clinical Reasoning Path | Persistence |
| :--- | :--- | :--- | :--- | :--- |
| **`ai4bharat_local`** | Local `speech-service` reachable with `/ai4bharat/*` (or `/pipecat/*` Faster-Whisper + Edge/Indic TTS) | Audio captured via `MediaRecorder` -> `/api/bharat/*` -> Python `speech-service` (`/ai4bharat/*` or `/pipecat/*`) | Deterministic clinical state machine (optional Ollama/MedGemma enrichment if configured) | `node:sqlite` + JSON `ClinicalStore` (optional PostgreSQL) |
| **`browser_voice`** *(Default Zero-Dependency Voice)* | `speech-service` offline or no GPU; browser supports Web Speech API (`SpeechRecognition` / `speechSynthesis`) | On-device Browser Web Speech API for regional language voice input & read-back | Deterministic rule-based intake & one-at-a-time follow-ups | `node:sqlite` + JSON `ClinicalStore` |
| **`demo`** | No microphone, unsupported browser, or offline kiosk demo mode | Synthetic demo presets + tap/text input (`Fallback Text`) | Deterministic rule-based intake using synthetic-only demo patient records | `node:sqlite` + JSON `ClinicalStore` |

### Zero-API-Key Startup Behavior
1. **No Secrets Required to Boot:** Starting `npm run dev` (`tsx server.ts`) or `npm start` succeeds immediately with empty `.env` — no `GEMINI_API_KEY`, `OPENAI_API_KEY`, `DATABASE_URL`, or external cloud credentials are required.
2. **Automatic Capability Probing & Graceful Degradation:**
   - If `DATABASE_URL` is absent or points to a placeholder, `DatabaseClient` falls back to file-backed `ClinicalStore` (`data/*.json`), while Bharat prototype intake sessions persist locally via `node:sqlite`.
   - If `OLLAMA_BASE_URL` or `GEMINI_API_KEY` is absent/unreachable, clinical extraction and interview progression run through the deterministic Bharat clinical engine without throwing startup or request errors.
   - If `SPEECH_SERVICE_URL` (`http://127.0.0.1:8001` by default) is offline, voice workflows automatically fall back from `ai4bharat_local` -> `browser_voice` -> `demo` (text/tap fallback).

---

## 4. End-to-End Voice-First Clinical History Flow

```mermaid
flowchart LR
    S1["1. Language Selection"] --> S2["2. ABHA / Quick Identification"]
    S2 --> S3["3. Explicit Voice Consent"]
    S3 --> S4["4. Main Symptom & One-at-a-Time Follow-ups"]
    S4 --> S5["5. Confirmation & Correction"]
    S5 --> S6["6. Structured Summary JSON / Print Token"]
    S3 -- "Consent Declined" --> S1
    S5 -- "Correction Requested" --> S4
```

1. **Language Selection (`LanguageStep`):** Citizen selects preferred Indian language (e.g., Hindi, English, and supported regional Indic languages) via voice prompt or large touch tile; sets active STT/TTS locale and deterministic prompt templates.
2. **ABHA / Quick Identification (`IdentifyStep` / `PatientIdentificationStep`):** Patient identifies via ABHA ID/address, hospital registration number, or quick demographic intake (name, age, gender, phone) mapped into `ClinicalStore` and `node:sqlite` session state.
3. **Explicit Voice Consent (`ConsentStep` + Bharat Voice Consent Gate):**
   - Kiosk speaks and displays the purpose of pre-consultation clinical history capture in the selected language.
   - Patient must provide **explicit affirmative voice or tap consent** (recorded with timestamp, language, and method).
   - Clinical questioning **cannot begin** until consent is affirmatively granted.
4. **Main Symptom & One-at-a-Time Follow-ups (`InterviewStep` + `/api/bharat/*`):**
   - Citizen states their chief complaint in free speech (or text fallback).
   - The deterministic engine asks **one focused follow-up question at a time** (onset/duration, severity, associated symptoms, comorbidities/medications, allergies) while running real-time red-flag checks (`server/rules/redFlags.ts`).
5. **Confirmation & Correction:**
   - Before closing the intake, the kiosk reads back and displays a concise plain-language summary of captured symptoms, duration, and answers.
   - The citizen explicitly confirms accuracy or requests a correction to any specific field (looping back only to the targeted item).
6. **Structured Summary JSON / Print Token (`ReviewSubmitStep`):**
   - Generates a structured clinical history JSON payload (with provenance, consent audit, red-flag alerts, and optional ABDM FHIR R4 Bundle via `abdmService.ts`) and a printable OPD queue token for `DoctorWorkstation` review.

---

## 5. Clinical Safety & Non-Diagnostic Boundaries

All MediKiosk and Bharat Round 2 components enforce strict non-diagnostic safety guardrails:

- **Explicit Consent Required:** Voice recording and clinical history storage are gated on an explicit affirmative patient consent record; declining consent halts clinical intake.
- **Never Assume from Silence:** Empty audio, VAD timeouts, or skipped turns never populate a symptom as `"absent"` or `"normal"`. Unanswered questions remain explicitly marked as `unknown` / `not_reported` and trigger a re-prompt or text fallback.
- **Strict Non-Diagnostic Boundary:** The kiosk is a **pre-consultation structured history assistant only**. It never outputs medical diagnoses, disease probabilities, prescriptions, or treatment advice to patients; all structured summaries are routed to a licensed physician in `DoctorWorkstation` for verification.
- **Emergency Escalation Notice (Casualty / 108 / 112):** Deterministic red-flag screening (`server/rules/redFlags.ts` and `interviewSafetyService.ts`) immediately surfaces an urgent visual and spoken alert on critical symptoms (e.g., chest pain, severe dyspnea, stroke signs, active bleeding, altered consciousness), instructing the patient/attendant to seek immediate **Hospital Casualty** care or call **108 / 112**, while flagging the encounter at top priority in the doctor queue.
- **Synthetic-Only Demo Data:** Built-in seed records (such as synthetic patient fixtures in `ClinicalStore` and `demo` mode) use strictly synthetic, non-PHI identifiers and scenarios. Real patient data is never committed to source control.
