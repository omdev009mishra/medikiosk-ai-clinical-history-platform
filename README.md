# MediKiosk – Voice-First Multilingual Healthcare Access

> **Theme:** `HEALTHCARE ACCESS` — **Build for Bharat (Round 2)**
> **Zero-API-Key, Voice-First Multilingual Clinical History Intake Platform** built directly on top of the existing MediKiosk platform.

---

## 1. Problem Statement & Solution

### Problem
In Indian public health clinics, Primary Health Centres (PHCs), and crowded outpatient departments (OPDs), patients frequently face language barriers, low digital literacy, and severe clinician time constraints. Intake queues rely on rushed handwritten slips or English-only forms, causing incomplete symptom histories, delayed recognition of emergency warning signs, and lost clinical context between rural citizens and doctors.

### Solution
**MediKiosk** turns any clinic kiosk, tablet, or browser into a **voice-first multilingual clinical history assistant** that:
1. Greets patients in their preferred Indian language and records **explicit spoken or tapped consent** before any clinical questioning begins.
2. Captures free-speech chief complaints in Hindi, English, or Hinglish (preserving the patient's original utterance verbatim) and asks **one focused follow-up question at a time** without repeating already-provided details (such as onset/duration).
3. Runs deterministic **red-flag emergency checks** during intake to immediately alert patients to seek Casualty / Emergency care (`108` / `112`) without issuing a medical diagnosis.
4. Performs a **mandatory read-back confirmation and targeted correction loop** before generating a structured clinical summary JSON export, ABDM-aligned FHIR R4 bundle, and printable OPD queue token for the doctor workstation.
5. Starts **out-of-the-box with zero API keys** via `docker compose up --build`.

---

## 2. Core Voice-First Clinical History Workflow

Integrated seamlessly into the existing MediKiosk patient, doctor, and admin portals:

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
4. Main Symptom & One-at-a-Time Follow-ups (InterviewStep -> deterministicClinicalEngine)
   └─ Skips redundant onset; runs immediate red-flag check (urgent_stop)
        │
        ▼
5. Read-Back Confirmation & Targeted Correction (Confirm / Correct / Repeat)
        │
        ▼
6. Structured Summary Export & OPD Token (ReviewSubmitStep -> /export-json + DoctorWorkstation)
```

---

## 3. Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Vite 6, Tailwind CSS v4, Web Speech API (`SpeechRecognition` / `speechSynthesis`), `MediaRecorder` |
| **Backend API & WS** | Node.js (v22 Alpine in Docker), Express 4, TypeScript, WebSocket (`ws` on `/api/live-voice`) |
| **Zero-Config Persistence** | Built-in `node:sqlite` (`DatabaseSync` via `server/db/sqlitePrototypeStore.ts`) + durable file-backed JSON `ClinicalStore` (`server/db/store.ts`) |
| **Optional Hospital DB** | PostgreSQL 16 + Prisma schema (`prisma/schema.prisma`, enabled when `DATABASE_URL` is configured) |
| **Speech Microservice** | Python FastAPI `speech-service` with AI4Bharat adapters (`IndicConformer`, `Indic-TTS`, `IndicTrans2`), Faster-Whisper, and Edge Neural TTS |
| **Containerization** | Docker & Docker Compose (`Dockerfile`, `docker-compose.yml`) |

---

## 4. AI4Bharat Models Evaluated & Integrated

MediKiosk provides a modular AI4Bharat adapter layer across both Node/TypeScript (`server/services/ai4bharat/*`) and Python (`speech-service/services/ai4bharat_adapters.py`):
- **ASR (`IndicConformerASRAdapter`):** Hooks for `ai4bharat/indic-conformer-600m-multilingual` / `indicconformer_stt_hi_hybrid_ctc_rnnt_large`. Validates audio buffers strictly and fails honestly (`"AI4Bharat speech recognition is not configured."`) when local model endpoints are absent—never fabricating transcripts.
- **TTS (`IndicTTSAdapter`):** Hooks for AI4Bharat **Indic-TTS (FastPitch + HiFi-GAN)** with architectural comparison against **IndicF5** and **Indic-Speak**. Returns an explicit `useBrowserFallback: true` signal when unconfigured.
- **Translation (`IndicTrans2Adapter`):** Hooks for **IndicTrans2**, paired with a deterministic Hindi ↔ English clinical phrase fallback that preserves the patient's original utterance verbatim (`preservedOriginal: true`).
- **Clinical Language Understanding (`DeterministicClinicalLUAdapter` & `AiravataLUProvider` hook):** Uses a zero-hallucination deterministic rule engine for clinical intake and red-flag escalation (explicitly avoiding IndicBERT/IndicBART as conversational dialogue LLMs), with an optional guarded hook for `ai4bharat/Airavata`.

See [AI4BHARAT_INTEGRATION.md](./AI4BHARAT_INTEGRATION.md) and [ARCHITECTURE.md](./ARCHITECTURE.md) for detailed adapter contracts, model notes, and diagrams.

---

## 5. Quick Start (Zero API Keys Required)

### Default Zero-Key Docker Startup
```bash
docker compose up --build
```
Then open **[http://localhost:3000](http://localhost:3000)** in Chrome or Microsoft Edge.

- Starts `medikiosk-app` on port `3000` with **zero API keys** and **zero external database containers**.
- Persists SQLite (`medikiosk_bharat.db`) and JSON clinical records in the `medikiosk_data` Docker volume mounted at `/app/data`.

### Optional Profiles
- **Full Hospital Stack (PostgreSQL + Faster-Whisper + PaddleOCR):**
  ```bash
  docker compose --profile hospital up --build
  ```
- **AI4Bharat Endpoint Configuration Info:**
  ```bash
  docker compose --profile ai4bharat up
  ```
- **Local Node Development (without Docker):**
  ```bash
  npm install
  npm run dev
  ```

---

## 6. Local HTTPS Development (macOS Setup with mkcert)

MediKiosk supports local HTTPS development using locally generated, browser-trusted certificates via `mkcert`.

### Why HTTPS Locally?
Modern browsers enforce strict [W3C Secure Context](https://w3c.github.io/webappsec-secure-contexts/) requirements:
- Sensitive Web APIs (`navigator.mediaDevices.getUserMedia` for microphone and `SpeechRecognition`) are permitted on `http://localhost` (loopback exception) and `https://*`.
- Accessing `http://0.0.0.0:3000` triggers Chrome's red/grey **"Not Secure"** warning and blocks microphone permissions.
- Local HTTPS provides 1:1 parity with production (green padlock, `https://` protocol, and `wss://` secure WebSockets).

### Exact Mac Setup Instructions & Commands

#### Step 1: Install `mkcert` via Homebrew
```bash
brew install mkcert
brew install nss  # Optional: needed if testing in Firefox
```

#### Step 2: Install Local CA into macOS Keychain & Browser Trust Stores
Run once on your Mac:
```bash
mkcert -install
```
*(This installs your private local development CA into macOS Keychain and Chrome/Firefox trust stores).*

#### Step 3: Generate Local Development Certificates
Inside `medikiosk-ai-clinical-history-platform`, execute:
```bash
npm run certs
```
*(Alternatively: `bash scripts/generate-dev-certs.sh`)*

This creates:
- `certs/dev-cert.pem`
- `certs/dev-key.pem`

Configured with Subject Alternative Names (SANs) for `localhost`, `127.0.0.1`, and `::1`.

#### Step 4: Start MediKiosk in HTTPS Mode
```bash
npm run dev
# or for production build preview:
npm run build && npm start
```

The server automatically detects the certificates in `./certs/` and logs:
```
[MediKiosk TLS] ✅ Loaded local HTTPS certificates from:
   - Key:  .../certs/dev-key.pem
   - Cert: .../certs/dev-cert.pem
🔒 [MediKiosk Server] Mode: LOCAL_HOSPITAL | Listening on 0.0.0.0:3000
🌐 [Browser Access]  👉 https://localhost:3000
🎙️  [Live Voice WS]   👉 wss://localhost:3000/api/live-voice
✅ [TLS Active] Running with local HTTPS certificate.
```

Open **`https://localhost:3000`** in Chrome:
- Valid HTTPS with green padlock and zero certificate warnings.
- Microphone permissions work immediately with no browser blocks.
- WebSockets automatically use `wss://localhost:3000/api/live-voice`.

### Git Security
- `certs/`, `*.pem`, `*.key`, `*.crt`, and `*.pfx` are strictly ignored in `.gitignore`.
- Private keys and certificate files are never committed to version control.

### Graceful Fallback to Plain HTTP Localhost
- If certificates are absent (e.g. fresh clone before running `npm run certs`), both `server.ts` and `vite.config.ts` automatically fall back to standard HTTP on `http://localhost:3000` and `http://localhost:5173`.
- Plain HTTP on `localhost` remains fully functional and retains microphone access via Chromium's loopback secure context exemption.

---

## 7. Production HTTPS Deployment (Vercel + Cloud Run)

For production cloud deployment:

### Backend: Google Cloud Run (HTTPS & WSS)
- Deploy the Docker container from `Dockerfile` to Cloud Run (e.g. region `asia-south1`).
- Cloud Run automatically terminates TLS at Google's edge with automated HTTPS certificates.
- Set environment variables:
  - `NODE_ENV=production`
  - `DEPLOYMENT_MODE=CLOUD`
  - `ALLOWED_ORIGINS=https://YOUR-PRODUCTION-VERCEL-DOMAIN`
  - `SESSION_COOKIE_SECURE=true`
- Backend API endpoints are served over `https://YOUR-CLOUD-RUN-URL/api/*`.
- Full-duplex voice WebSocket is served over `wss://YOUR-CLOUD-RUN-URL/api/live-voice`.

### Frontend: Vercel (HTTPS & Permissions-Policy)
- Connect repository to Vercel (Root directory: `.`, Framework: Vite).
- Set build environment variables:
  - `VITE_API_BASE_URL=https://YOUR-CLOUD-RUN-URL`
  - `VITE_WS_BASE_URL=wss://YOUR-CLOUD-RUN-URL`
- `vercel.json` provides:
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`
  - `Permissions-Policy: camera=(self), microphone=(self), geolocation=(), payment=()`
  - SPA routing rewrites to `/index.html`

---

## 8. Zero-API-Key Behavior & Operating Modes

Configured via `MEDIKIOSK_MODE` (default: `browser_voice`):

| Mode | Behavior |
| :--- | :--- |
| **`browser_voice`** *(Default)* | Uses Chromium/Edge Web Speech API for voice input & read-back paired with the deterministic clinical engine and `node:sqlite` + JSON persistence. Zero external keys required. |
| **`demo`** | Runs deterministic synthetic-only patient scenarios (`DEMO_SCENARIOS` via `/api/bharat/demo/scenarios`) and tap/text controls without microphone or external services. |
| **`ai4bharat_local`** | Routes ASR/TTS/Translation to configured `INDICCONFORMER_ENDPOINT`, `INDICTTS_ENDPOINT`, `INDICTRANS2_ENDPOINT`, or `speech-service` `/ai4bharat/*` routes; automatically falls back to `browser_voice` when local ASR is unconfigured. |

---

## 7. Browser Compatibility

- **Chromium / Google Chrome / Microsoft Edge (Recommended for Voice):** Full Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) and `speechSynthesis` support on `http://localhost:3000` (W3C Secure Context) or HTTPS.
- **Firefox / Safari / Headless Browsers:** When `SpeechRecognition` is unavailable, `bharatVoiceBridge.ts` surfaces `"Browser voice input is unavailable in this browser."` and cleanly falls back to manual text/chip responses and **Demo Mode** without crashing or faking audio capture.

---

## 8. Known Limitations & Clinical Safety Boundaries

- **Non-Diagnostic Assistant:** MediKiosk is strictly a structured clinical history intake and clinician documentation tool. It **does not diagnose diseases, interpret lab results, or prescribe treatments**.
- **Emergency Escalation Disclaimer:** Red-flag detection (`urgent_stop`) provides immediate precautionary instructions to seek Emergency / Casualty care (`108` / `112`), but is **not a clinically validated medical triage device**.
- **No Fabricated Inference:** Without external AI4Bharat or Whisper model servers, server-side audio transcription returns an honest unconfigured error rather than simulated text.
- **Verification Scope:** Automated unit, TypeScript, Python smoke, and Docker HTTP E2E tests have been verified; physical microphone/speaker testing in noisy OPD settings remains a manual real-device step (see [VOICE_TEST_REPORT.md](./VOICE_TEST_REPORT.md)).
