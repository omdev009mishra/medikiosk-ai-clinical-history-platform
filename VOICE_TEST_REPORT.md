# MediKiosk — Voice & Integration Test Report

This report records every automated unit test, build check, and live Docker HTTP end-to-end verification observed on the integrated root application (`http://localhost:3000`), and clearly separates them from manual real-device audio tests that remain to be executed with physical hardware.

---

## 1. Automated TypeScript, Build & Python Unit Tests

| Check | Command | Observed Result | Scope Covered |
| :--- | :--- | :--- | :--- |
| **TypeScript Typecheck** | `npm run lint` (`tsc --noEmit`) | **PASS** (0 errors) | Full frontend + server + `server/services/ai4bharat/*` + `scripts/test_build_for_bharat.ts` |
| **Build for Bharat Unit Suite** | `npx tsx scripts/test_build_for_bharat.ts` | **PASS — 6/6 tests** (`35.2ms`) | Deterministic Hindi fever/headache intake (skipping redundant onset, 1 question at a time, `Correct`/`Repeat`/`Confirm`, `finalSummary`); voice consent (`UNCLEAR`/`REVOKED`/`GRANTED`); AI4Bharat adapters (`IndicConformer` audio validation & honest unconfigured error, `IndicTTS` browser fallback, `IndicTrans2` original-text fallback, `getBharatSystemStatus`); `sqlitePrototypeStore` close/reopen persistence; red-flag `urgent_stop` without diagnosis; synthetic-only `DEMO_SCENARIOS` |
| **Production Bundle** | `npm run build` | **PASS** (`vite build` 1696 modules + `esbuild`) | Production client assets (`dist/`) and bundled server (`dist/server.cjs`) |
| **Python Adapter Syntax & Smoke** | `python3 -m py_compile` + smoke script | **PASS** (`PYTHON_SMOKE_OK`) | `speech-service/services/ai4bharat_adapters.py` and `speech-service/main.py` |

---

## 2. Docker Compose & Live HTTP End-to-End Integration

Executed with **zero API keys** and **zero PostgreSQL/Whisper/OCR containers** running:

- **Container Build & Startup:** `docker compose up --build -d --wait` -> `medikiosk-app` reached **Healthy (5.9s)** on `http://localhost:3000`.
- **Verified Endpoints & Flows:**
  1. `GET /` — Served the React 19 production frontend cleanly (`200 OK`).
  2. `GET /api/ready` — Returned `200 OK` (`ready: true`) backed by local file store + `node:sqlite` without PostgreSQL.
  3. `GET /api/bharat/status` — Confirmed `zeroKeyMode: true` and `sqlite.available: true` with honest adapter status reporting.
  4. `GET /api/bharat/demo/scenarios` — Returned synthetic-only Bharat demo scenarios.
  5. `POST /api/encounters/:id/consent/voice` —
     - `"hmm"` -> evaluated as `UNCLEAR` (did **not** unlock clinical questioning).
     - `"हाँ मैं सहमत हूँ"` -> evaluated as `GRANTED`.
  6. **Full Hindi Clinical Intake -> Correction -> Repeat -> Confirm -> Export:**
     - Patient complaint `"मुझे कल से बुखार है और सिर में दर्द हो रहा है"` -> skipped redundant onset question, completed one-at-a-time follow-ups, applied severity correction, repeated read-back summary, and confirmed intake.
     - `GET /api/encounters/:id/export-json` -> preserved `"मुझे कल से बुखार है और सिर में दर्द हो रहा है"` verbatim in `chiefComplaintOriginal` and included the `"Not a medical diagnosis"` notice.
  7. `POST /api/speech/tts` — Returned `useBrowserFallback: true` cleanly when external neural TTS is unconfigured.
  8. **Persistence Across Container Restart:** Ran `docker compose restart app` and queried SQLite store -> confirmed record persisted across restart (`SQLITE_PERSISTENCE_OK 1`).

---

## 3. Real-Device & Manual Tests Still Required

> **Important Disclosure:** **No physical microphone capture or physical speaker audio quality test was performed automatically** during these runs. Automated and HTTP E2E tests validate backend logic, Web Speech adapter contracts, fallback flags, and persistence using text/buffer payloads.

Before field deployment at a clinic or hospital OPD, complete the following manual checks on target hardware:
1. **Desktop & Android Chrome/Edge Microphone Test:** Verify live Hindi (`hi-IN`) and English (`en-IN`) speech recognition accuracy with Web Speech API on `http://localhost:3000` (and HTTPS on LAN).
2. **Speaker Read-Back Clarity Test:** Listen to browser `speechSynthesis` read-back of consent prompts, follow-up questions, and confirmation summaries at kiosk volume levels.
3. **Noisy OPD Environment Test:** Evaluate false-trigger and background-chatter resilience in an actual waiting-room acoustic environment (confirming silence/noise does not falsely trigger `GRANTED` consent).
4. **Unsupported Browser Fallback Walkthrough:** Open `http://localhost:3000` in Firefox and Safari to manually verify the `"Browser voice input is unavailable in this browser."` notice, manual text input, and **Demo Mode** controls.
5. **Physical Print & Token Check:** Test browser print (`window.print()`) output of the final OPD token and clinical summary on an attached thermal/A4 clinic printer.
6. **Optional Self-Hosted AI4Bharat Benchmark:** When GPU/CPU servers are attached via `INDICCONFORMER_ENDPOINT`, `INDICTTS_ENDPOINT`, and `INDICTRANS2_ENDPOINT`, measure real round-trip latency and WER on regional speech samples.
