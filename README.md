# MediKiosk – Smart OPD & Voice-First Multilingual Clinical History Platform

### Making OPD faster, smarter, and more accessible for everyone.

**MediKiosk** is a digital healthcare and voice-first multilingual clinical history-taking platform designed to streamline Outpatient Department (OPD) workflows in hospitals, Primary Health Centres (PHCs), and clinics.

**Less waiting for patients. Less administrative work for doctors. More time for healthcare.**

---

## 1. Problem Statement & Solution

### Problem
In Indian public health clinics, PHCs, and crowded OPDs, patients frequently face long registration queues, language barriers, low digital literacy, and severe clinician time constraints. Intake relying on rushed handwritten slips or English-only forms causes incomplete symptom histories, delayed recognition of emergency warning signs, and lost clinical context between patients and doctors.

### Solution
MediKiosk turns a clinic kiosk, tablet, or browser into a **voice-first multilingual clinical history assistant** paired with a **Doctor Workstation**:
1. **Language & Identification:** Greets patients in their preferred Indian language and supports ABHA/patient identification.
2. **Explicit Consent Gate:** Records explicit spoken or tapped consent before any clinical questioning begins (`POST /api/encounters/:id/consent` and `/consent/voice`). Silence or unclear speech never grants consent.
3. **Structured Adaptive Intake:** Captures free-speech chief complaints in Hindi, English, or Hinglish (preserving the patient's original utterance verbatim) and asks **one focused follow-up question at a time** without repeating already-provided details.
4. **Red-Flag Safety Screening:** Runs deterministic **red-flag emergency checks** during intake to immediately alert patients to seek Casualty / Emergency care (`108` / `112`) without issuing a medical diagnosis.
5. **Read-Back Confirmation & Doctor Review:** Performs read-back confirmation and targeted correction before generating a structured clinical summary, ABDM-aligned FHIR R4 bundle, and printable OPD queue token for the Doctor Workstation.
6. **Zero-API-Key Startup Option:** Starts locally without paid API keys via `docker compose up --build` (using browser speech fallback + deterministic clinical engine), while supporting optional cloud LLMs and local hospital microservices.

---

## 2. Core Clinical History Workflow

```text
1. Welcome & Language Selection (LanguageStep)
        │
        ▼
2. Patient Identification / ABHA Quick Check-in (IdentifyStep)
        │
        ▼
3. Explicit Voice / Tap Consent Gate (ConsentStep -> /api/encounters/:id/consent/voice)
   └─ Silence / unclear speech never grants consent; refusal halts intake
        │
        ▼
4. Main Symptom & One-at-a-Time Follow-ups (InterviewStep -> AI or deterministicClinicalEngine)
   └─ Skips redundant onset; runs immediate red-flag check (urgent_stop)
        │
        ▼
5. Document Upload & Clinical Validation (DocumentUploadStep)
        │
        ▼
6. Read-Back Confirmation, Structured Summary Export & OPD Token (ReviewSubmitStep -> DoctorWorkstation)
```

### Stakeholders & Benefits

| Stakeholder | Benefits |
|---|---|
| **Patients** | Multilingual voice/touch intake, reduced registration friction, and structured history capture |
| **Doctors** | Pre-structured clinical briefs, red-flag alerts, contradiction detection, and reduced administrative burden |
| **Hospitals & PHCs** | Organized OPD queues, token management, and ABDM FHIR R4 bundle export |
| **Healthcare Administrators** | Operational metrics, HPR doctor registry management, and DPDP audit trails |

---

## 3. Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Vite 6, Tailwind CSS v4, Web Speech API (`SpeechRecognition` / `speechSynthesis`), `MediaRecorder` |
| **Backend API & WS** | Node.js (v22 Alpine in Docker), Express 4, TypeScript, WebSocket (`ws` on `/api/live-voice`) |
| **Local / Prototype Persistence** | File-backed JSON `ClinicalStore` (`server/db/store.ts`) + `node:sqlite` (`server/db/sqlitePrototypeStore.ts`) |
| **PostgreSQL Schema** | PostgreSQL 16 (`pg` pool in `server/db/dbClient.ts`) + Prisma schema reference (`prisma/schema.prisma`) |
| **Speech & OCR Microservices** | Python FastAPI `speech-service` (Faster-Whisper, Edge Neural TTS, AI4Bharat adapters) & `ocr-service` (PaddleOCR, PyMuPDF) |
| **Containerization** | Docker & Docker Compose (`Dockerfile`, `docker-compose.yml`) |

---

## 4. AI4Bharat Models Evaluated & Modular Adapters

MediKiosk provides a modular AI4Bharat adapter layer across Node/TypeScript (`server/services/ai4bharat/*`) and Python (`speech-service/services/ai4bharat_adapters.py`):
- **ASR (`IndicConformerASRAdapter`):** Hooks for `ai4bharat/indic-conformer-600m-multilingual`. Validates audio buffers strictly and returns an explicit unconfigured error when local model endpoints are absent—never fabricating transcripts.
- **TTS (`IndicTTSAdapter`):** Hooks for AI4Bharat **Indic-TTS**, returning `useBrowserFallback: true` when unconfigured.
- **Translation (`IndicTrans2Adapter`):** Hooks for **IndicTrans2**, paired with a deterministic Hindi ↔ English clinical phrase fallback that preserves the patient's original utterance verbatim (`preservedOriginal: true`).
- **Clinical Language Understanding (`DeterministicClinicalLUAdapter`):** Uses a zero-hallucination deterministic rule engine for clinical intake and red-flag escalation when external LLM APIs are absent or unavailable.

See [AI4BHARAT_INTEGRATION.md](./AI4BHARAT_INTEGRATION.md) and [ARCHITECTURE.md](./ARCHITECTURE.md) for detailed adapter contracts and diagrams.

---

## 5. Quick Start (Local Development & Docker)

### Option A: Default Zero-Key Docker Startup
```bash
docker compose up --build
```
Open **[http://localhost:3000](http://localhost:3000)** in Chrome or Microsoft Edge.
- Starts `medikiosk-app` on port `3000` with **zero API keys**.
- Mounts `medikiosk_data:/app/data` and `medikiosk_uploads:/app/data/uploads`.

### Option B: Full Local Hospital Stack (PostgreSQL + Faster-Whisper + PaddleOCR)
```bash
docker compose --profile hospital up --build
```
- Launches `app`, `postgres` (PostgreSQL 16), `whisper` (Faster-Whisper STT on internal port `8001`), and `ocr` (PaddleOCR on internal port `8002`).
- Note: Running `whisper` and `ocr` containers locally requires sufficient host RAM/CPU (16 GB+ RAM recommended for concurrent ML containers).

### Option C: AI4Bharat Endpoint Configuration Info
```bash
docker compose --profile ai4bharat up
```

### Option D: Local Node.js Development (without Docker)
```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables
cp .env.example .env

# 3. Start development server (Frontend + Backend on Port 3000)
npm run dev

# 4. Run validation & tests
npx tsc --noEmit
npm test
npm run build
```

---

## 6. Local HTTPS Development (macOS Setup with `mkcert`)

Modern browsers enforce W3C Secure Context requirements for `navigator.mediaDevices.getUserMedia` and `SpeechRecognition` (allowed on `http://localhost` or `https://*`, blocked on `http://0.0.0.0:3000`).

```bash
brew install mkcert
mkcert -install
npm run certs
npm run dev
```
This creates git-ignored certificates in `./certs/` (`certs/dev-cert.pem` and `certs/dev-key.pem`) for `localhost`, `127.0.0.1`, and `::1`. When absent, `server.ts` and `vite.config.ts` automatically fall back to plain HTTP on `http://localhost:3000`.

---

## 7. Production Configuration & Split-Origin Notes

- **Frontend Build Env Vars:** `VITE_API_BASE_URL` and `VITE_WS_BASE_URL` allow hosting the Vite static SPA separately from the Express API/WebSocket server (`src/services/api.ts`, `src/services/liveVoiceClient.ts`).
- **CORS & Cookies:** `ALLOWED_ORIGINS` controls strict CORS and WebSocket CSWSH origin validation; `CROSS_SITE_COOKIES=true` enables `SameSite=None; Secure` session cookies when frontend and backend run on separate domains.
- **Health & Readiness Probes:** `/api/health` reports subsystem status; `/api/ready` enforces active PostgreSQL connectivity in `DEPLOYMENT_MODE=CLOUD` and verifies writable file-backed storage in local/standalone mode.

---

## 8. Zero-API-Key Modes & Browser Compatibility

Configured via `MEDIKIOSK_MODE` (default: `browser_voice`):

| Mode | Behavior |
| :--- | :--- |
| **`browser_voice`** *(Default)* | Uses Chromium/Edge Web Speech API for voice input & read-back paired with the deterministic clinical engine (`QUESTION_BANK` + `deterministicClinicalEngine.ts`). Note: Chromium's built-in `SpeechRecognition` requires internet access to browser speech servers unless local `speech-service` (Faster-Whisper) is running. |
| **`demo`** | Runs deterministic synthetic-only patient scenarios (`DEMO_SCENARIOS` via `/api/bharat/demo/scenarios`) and tap/text controls without microphone or external services. |
| **`ai4bharat_local`** | Routes ASR/TTS/Translation to configured `INDICCONFORMER_ENDPOINT`, `INDICTTS_ENDPOINT`, `INDICTRANS2_ENDPOINT`, or `speech-service`, falling back to `browser_voice` when unconfigured. |

- **Firefox / Safari / Headless Browsers:** When `SpeechRecognition` is unavailable, `bharatVoiceBridge.ts` falls back to manual text/chip responses and Demo Mode without fabricating audio capture.

---

## 9. Security, Privacy & Clinical Safety Boundaries

- **Authentication & Transport Security:** HMAC-SHA256 signed session tokens, salted PBKDF2 password/PIN hashing, IP login rate-limiting, strict CORS/CSWSH checks, and HTTPS/HSTS headers.
- **Non-Diagnostic Assistant:** MediKiosk is strictly a structured clinical history intake and clinician documentation tool. It **does not diagnose diseases, interpret lab results, or prescribe treatments**.
- **Emergency Escalation Disclaimer:** Red-flag detection (`urgent_stop`) provides immediate precautionary instructions to seek Emergency / Casualty care (`108` / `112`), and is **not a clinically validated medical triage device**.
- **No Fabricated Audio Inference:** Without external AI4Bharat or Whisper model servers, server-side audio transcription returns an explicit unconfigured error rather than simulated transcripts.
- **Roadmap:** Ongoing hardening for free-tier cloud migration (persistent Neon PostgreSQL reads/writes, Groq AI provider abstraction, full route authorization, and safe manual-review fallback for document OCR).
