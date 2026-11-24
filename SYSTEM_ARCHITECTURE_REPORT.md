# MediKiosk AI Clinical History Platform — System Architecture & Component Mapping Report

> **Project:** MediKiosk AI Clinical History Platform  
> **Repository:** `https://github.com/omdev009mishra/medikiosk-ai-clinical-history-platform`  
> **Working Branch:** `deployment/cloud-run-vercel`  
> **Author:** Agent 1 — Lead Architect & Orchestrator  
> **Date:** November 2026  
> **Compliance Standards:** HIPAA, ABDM FHIR R4, DPDP Act 2023  

---

## 1. High-Level Architecture Overview

MediKiosk is an AI-powered conversational clinical history-taking platform designed for hospital outpatient departments (OPD), emergency triage, and Ayushman Bharat Digital Mission (ABDM) integrated kiosks.

```text
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                                   CLIENT LAYER (Browser)                               │
│                                                                                        │
│  React 19 + Tailwind CSS + Lucide Icons + Motion                                       │
│  ┌───────────────────────┐   ┌───────────────────────┐   ┌──────────────────────────┐  │
│  │     LanguageStep      │   │      ConsentStep      │   │      InterviewStep       │  │
│  │ (SpeechService.speak) │   │ (SpeechService.speak) │   │ (LiveVoiceClient WebRTC/ │  │
│  └───────────────────────┘   └───────────────────────┘   │   WebSocket Full-Duplex) │  │
│                                                          └─────────────┬────────────┘  │
│                                                                        │               │
│  ┌───────────────────────────────────────────────────────────────┐     │ PCM Audio     │
│  │ Web Audio Engine: MediaStreamSource -> ScriptProcessor (16kHz)│     │ 16-bit 16kHz  │
│  │ Jitter Buffer (60ms) -> Dynamic Acoustic Echo Gating -> Audio │◄────┤ Bidirectional │
│  └───────────────────────────────────────────────────────────────┘     │               │
└────────────────────────────────────────────────────────────────────────┼───────────────┘
                                                                         │
                                                WebSocket: /api/live-voice
                                                                         │
┌────────────────────────────────────────────────────────────────────────▼───────────────┐
│                                   SERVER LAYER (Node.js / Express)                     │
│                                                                                        │
│  server.ts (HTTP Server + WebSocket Upgrade Handler)                                   │
│  ├── Express API Router (/server/routes/api.ts)                                        │
│  │   ├── /api/speech/transcribe (Faster-Whisper multipart audio fallback)              │
│  │   ├── /api/speech/tts (Pipecat / Edge-TTS fallback)                                 │
│  │   └── /api/clinical/* (Encounters, Triage, Clinical Briefs, ABDM Sync)              │
│  └── LiveVoiceSessionManager (/server/services/liveVoiceSession.ts)                    │
│      ├── Aligned Int16 Buffer Normalizer & Resampler                                   │
│      ├── Indian Outpatient Clinical Prompt Engine                                      │
│      ├── Emergency Red-Flag Triage Engine (/server/services/triageEngine.ts)           │
│      └── Dual-Engine Voice Orchestrator:                                               │
│          ├── Primary: Google Gemini Live API (@google/genai v2.4.0)                    │
│          │   (Models: gemini-2.5-flash / gemini-2.0-flash; Voice: Sulafat / Sadaltager)│
│          └── Secondary Fallback: Local / Browser Neural Speech Engine                  │
└────────────────────────┬───────────────────────────────────────┬───────────────────────┘
                         │                                       │
                         ▼                                       ▼
┌───────────────────────────────────┐   ┌────────────────────────────────────────────────┐
│      Google Gemini Live API       │   │    Python Speech Microservice (Port 8001)      │
│  (Real-Time Bidirectional Stream) │   │  (speech-service/main.py)                      │
│  - Input: 16kHz Mono PCM Audio    │   │  - Faster-Whisper ASR (CTranslate2)            │
│  - Output: 24kHz Mono PCM Audio   │   │  - Hinglish Clinical Normalizer                │
│  - Native Barge-In & Reasoning    │   │  - Edge-TTS / Kokoro Neural TTS Fallback       │
└───────────────────────────────────┘   └────────────────────────────────────────────────┘
```

---

## 2. Voice-Related Component Dependency Map

| Component / File | Layer | Primary Responsibilities | Dependencies |
| :--- | :--- | :--- | :--- |
| `src/services/liveVoiceClient.ts` | Frontend Service | Microphone capture, 16kHz linear resampling, dynamic acoustic echo-gated VAD, WebSocket client, 60ms jitter-buffered `StreamingAudioPlayer`, barge-in signal dispatcher | Web Audio API, `AudioContext`, `ScriptProcessorNode` |
| `src/features/patient/InterviewStep.tsx` | Frontend UI | Step 4 Voice Intake screen, live waveform visualization, voice settings drawer, persona cards, speed controls, speaker mute toggle, audio test chime | `liveVoiceClient.ts`, Lucide React, Framer Motion |
| `src/services/speech.ts` | Frontend Service | Legacy browser speech synthesis, fallback audio recording, VAD for non-streaming steps (`LanguageStep`, `ConsentStep`, `ReviewSubmitStep`) | `window.speechSynthesis`, `window.SpeechRecognition`, `MediaRecorder` |
| `src/services/textToSpeech.ts` | Frontend Service | Intelligent neural voice discovery (prioritizing `en-IN` and `hi-IN` neural voices), chunked natural synthesis | Web Speech API, `SpeechSynthesisUtterance` |
| `server.ts` | Backend Core | Express HTTP server, WebSocket upgrade routing at `/api/live-voice`, Vite dev middleware / static production asset serving | `express`, `http`, `ws`, `dotenv` |
| `server/services/liveVoiceSession.ts` | Backend Service | Client WebSocket lifecycle, pooled buffer byte alignment, Gemini Live WebSocket session (`ai.live.connect`), Indian outpatient system instructions, instant fallback router | `@google/genai`, `ws`, `triageEngine.ts`, `clinicalStore.ts` |
| `server/services/speechService.ts` | Backend Service | Fallback HTTP proxy to Python speech service on port 8001 (`/pipecat/turn`, `/pipecat/tts`) with fail-fast 3.5s timeout | Node `fetch`, `FormData` |
| `server/routes/api.ts` | Backend Routes | `/api/speech/transcribe`, `/api/speech/tts`, `/api/speech/debug/status`, encounter management, clinical brief generation | `speechService.ts`, `clinicalStore.ts` |
| `speech-service/main.py` | Python Microservice | FastAPI microservice for local ASR (`Faster-Whisper`) and TTS (`Edge-TTS` / `Kokoro`) | `fastapi`, `faster-whisper`, `ctranslate2`, `edge-tts` |
| `speech-service/services/hinglish_normalizer.py` | Python Service | Transliteration and normalization of Hindi/Hinglish clinical terms, Indian medicines, and symptoms | Python `re` regex engine |

---

## 3. Endpoints and WebSocket Routes

### A. WebSockets
- **`ws://<host>:<port>/api/live-voice`**:
  - Parameters: `encounterId`, `language`, `voice`, `speed`
  - Protocols / Messages:
    - `AUDIO_CHUNK`: Binary base64-encoded 16kHz 16-bit PCM streaming from client.
    - `SESSION_READY`: Handshake confirmation from server.
    - `BARGE_IN`: Client notification that patient interrupted AI playback.
    - `UPDATE_SETTINGS`: Dynamic switch of voice persona (`voiceName`) or rate (`speechRate`).
    - `PING` / `PONG`: Heartbeat keep-alive every 15 seconds.
    - `TEXT_CHUNK`: Real-time streaming tokens of AI response.
    - `TURN_COMPLETE`: Notification that AI has completed utterance.

### B. HTTP REST Endpoints
- **`POST /api/speech/transcribe`**: Accepts multipart/form-data audio or base64 audio and returns transcribed text via Faster-Whisper.
- **`POST /api/speech/tts`**: Synthesizes text into base64 MP3 using neural voices.
- **`GET /api/speech/debug/status`**: Reports availability of local Faster-Whisper, GPU acceleration, and Pipecat service.
- **`GET /api/health/speech`**: Fast health probe for container readiness.
- **`POST /api/encounters/:id/voice-turn`**: Records turn history and triggers emergency triage evaluation.

---

## 4. Architectural Bottlenecks & Identified Issues

1. **Jitter Buffer Absence**: Web Audio previously scheduled chunk playback at immediate timestamps, leading to gaps (clicking, popping) when WebSocket packets experienced normal 10–40ms latency spikes.
2. **Acoustic Self-Interruption**: Without acoustic echo gating, laptop/kiosk speakers bleed into the microphone, triggering false barge-in and cutting off the AI's response mid-sentence.
3. **Payload Incompatibility in Gemini Live SDK**: `@google/genai` v2.4.0 expects `{ audio: { data, mimeType } }` rather than array `[{ media: { ... } }]`.
4. **Buffer Offset Alignment**: Node WebSocket buffer pooling produces buffer slices with odd `byteOffset` values, causing `new Int16Array()` to throw runtime `RangeError` crashes.
5. **Secondary Components Lacking Neural Voice**: `LanguageStep.tsx`, `ConsentStep.tsx`, and `ReviewSubmitStep.tsx` relied on basic `SpeechService.speak` that forced `en-US` robotic voices instead of high-fidelity Indian English (`en-IN`) voices.
6. **Clinical Safety Hallucination**: A legacy string replacement regex (`just been` -> `chest pain`) silently created cardiac emergencies.
7. **Cloud Deployment Resilience**: When deployed to serverless environments (Cloud Run / Vercel), port 8001 microservices are absent. The platform must operate seamlessly with 0ms delay without hanging for missing local services.

---

## 5. File Ownership Matrix for Multi-Agent Execution

To prevent merge conflicts and ensure clear accountability across the engineering team, files are strictly partitioned:

| Agent | Focus Area | Exclusive File Ownership | Shared / Monitored Files |
| :--- | :--- | :--- | :--- |
| **Agent 1** (Architect) | System Architecture & Orchestration | `SYSTEM_ARCHITECTURE_REPORT.md`, `AGENT_TASK_TRACKER.md`, `INTEGRATION_REPORT.md` | `package.json`, `server.ts` |
| **Agent 2** (Voice Quality & TTS) | Neural Speech Synthesis, Indian Prosody | `src/services/textToSpeech.ts`, `src/services/speech.ts` (TTS methods) | `src/features/patient/InterviewStep.tsx`, `LanguageStep.tsx`, `ConsentStep.tsx` |
| **Agent 3** (Speech Recognition & ASR) | Microphone Capture, Indian Phonetics, Hinglish | `speech-service/services/hinglish_normalizer.py`, `speech-service/main.py` | `src/services/speech.ts` (ASR/AudioRecorder), `server/services/speechService.ts` |
| **Agent 4** (Real-Time Audio & WebSockets) | Full-Duplex Web Audio, Echo Gating, Barge-In | `src/services/liveVoiceClient.ts`, `server.ts` (WS handlers) | `server/services/liveVoiceSession.ts` |
| **Agent 5** (Clinical Conversation & Safety) | Prompt Engineering, Emergency Triage, OPD Logic | `server/services/liveVoiceSession.ts` (Prompts & Triage hooks), `server/services/triageEngine.ts` | `InterviewStep.tsx` |
| **Agent 6** (QA Automation & Performance) | Test Harnesses, Verification, Latency Measurement | `scripts/test_voice_pipeline.ts`, `scripts/test_live_voice_e2e.ts`, `QA_PERFORMANCE_REPORT.md` | All modified services |
