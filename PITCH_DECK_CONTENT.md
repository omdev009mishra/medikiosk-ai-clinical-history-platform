# MediKiosk — Build for Bharat (Round 2) Pitch Deck Content

> **Note on Figures:** Public demographic and policy references cite verifiable official sources. All hardware cost, deployment, and pilot scale figures below are explicitly labeled **`[Assumption / Estimate]`**.

---

## Slide 1: Problem & Solution
- **Problem:** Public health clinics and hospital OPDs in India serve linguistically diverse populations under heavy patient volume. English-heavy intake workflows and rushed handwritten slips cause missing symptom details, language misunderstandings, and delayed escalation of urgent warning signs.
- **Solution:** **MediKiosk** is a **voice-first, zero-API-key multilingual clinical history kiosk** integrated directly into a full patient–doctor–admin workflow. Patients speak in their preferred language (e.g., Hindi, Hinglish, or English) after giving explicit voice consent; the system asks one follow-up at a time, reads back for confirmation/correction, and hands the doctor a structured summary + OPD token.

---

## Slide 2: Target Users
1. **Patients & Caregivers in PHCs, CHCs & District OPDs:** Including first-time digital users, elderly patients, and rural/semi-urban citizens more comfortable speaking regional languages than typing forms.
2. **OPD Physicians & Triage Nurses:** Receive clean, bilingual structured summaries (`chiefComplaintOriginal` preserved verbatim + onset, severity, progression, medications, and red-flag alerts) before the patient enters the consultation room.
3. **Hospital Administrators & Public Health Systems:** Track queue flow, consent audit trails, and ABDM-aligned FHIR R4 exports without altering existing clinical governance.

---

## Slide 3: India Market Opportunity
- **Linguistic Diversity:** India recognizes **22 scheduled languages** in the Eighth Schedule of the Constitution (Census of India 2011), making English-only health intake exclusionary across primary and secondary care.
- **National Digital Health Momentum:** Under the **National Health Mission (NHM)** and **Ayushman Bharat Digital Mission (ABDM)**, public and private clinics are adopting interoperable digital health records and ABHA-linked patient journeys.
- **Opportunity:** A lightweight, offline-capable voice intake layer that outputs ABDM-compatible structured JSON/FHIR fits directly into existing OPD registration desks across public health facilities and affordable private clinics.

---

## Slide 4: AI4Bharat Dependencies & Modularity
- **Evaluated AI4Bharat Stack (IIT Madras):**
  - **ASR:** `IndicConformer` (`ai4bharat/indic-conformer-600m-multilingual`) via `INDICCONFORMER_ENDPOINT`
  - **TTS:** `Indic-TTS (FastPitch + HiFi-GAN)` via `INDICTTS_ENDPOINT` (with architectural comparison notes for `IndicF5` and `Indic-Speak`)
  - **Translation:** `IndicTrans2` via `INDICTRANS2_ENDPOINT`
  - **LU Safety:** Deterministic Clinical Engine (`deterministicClinicalEngine.ts`) as the primary non-diagnostic intake engine, plus an optional guarded evaluation hook for `ai4bharat/Airavata` (`AIRAVATA_ENDPOINT`).
- **Architectural Honesty:** IndicBERT and IndicBART are encoder/seq2seq models—not conversational clinical LLMs—and are deliberately **not** used for open-ended clinical dialogue. Model card licenses are verified prior to any self-hosted production rollout.

---

## Slide 5: Speech & Safety Architecture
- **End-to-End Pipeline:** `LanguageStep` -> `IdentifyStep` -> `ConsentStep` (explicit voice/tap consent gate) -> `InterviewStep` (deterministic one-at-a-time slot extraction & red-flag `urgent_stop`) -> Read-Back Confirmation/Correction -> `ReviewSubmitStep` (`export-json` + OPD Token).
- **Zero-Hallucination Clinical Guardrail:** Clinical intake never fabricates transcripts or diagnoses. Patient original text is preserved verbatim (`chiefComplaintOriginal`), and summaries explicitly carry a `"Not a medical diagnosis"` notice.
- **Built-in Persistence:** Node 22 native `node:sqlite` (`medikiosk_bharat.db`) + durable JSON `ClinicalStore` in `/app/data`, with optional PostgreSQL/Prisma for hospital clusters.

---

## Slide 6: Cost & Hardware `[Assumption / Estimate]`
- **Software & Zero-Key Tier:** ₹0/month in mandatory LLM/cloud API fees when running in `browser_voice` or `demo` mode (`docker compose up --build`).
- **Kiosk Hardware `[Assumption / Estimate]`:**
  - Entry Android tablet / mini-PC kiosk + USB directional microphone + stand: **~₹15,000 – ₹30,000 per kiosk** `[Assumption / Estimate]`.
  - Existing clinic desktop/Chrome workstation + headset: **~₹1,500 – ₹3,000 incremental mic/headset cost** `[Assumption / Estimate]`.
- **Optional Self-Hosted AI4Bharat GPU Node `[Assumption / Estimate]`:** Single shared clinic/district server with 16–24 GB VRAM GPU for IndicConformer + Indic-TTS + IndicTrans2 when scaling beyond browser Web Speech API `[Assumption / Estimate]`.

---

## Slide 7: Fallback Strategy (Built for Real Clinic Conditions)
1. **Tier 1 (`ai4bharat_local`):** Uses self-hosted AI4Bharat ASR/TTS/Translation endpoints when configured and reachable.
2. **Tier 2 (`browser_voice` — Default Zero-Key Mode):** Automatically activates when local ASR endpoints are absent; uses Chromium/Edge Web Speech API paired with the deterministic clinical engine.
3. **Tier 3 (`demo` / Text & Tap Fallback):** On Firefox/Safari, headless devices, or noisy environments where browser speech is unavailable, `bharatVoiceBridge.ts` honestly informs the user (`"Browser voice input is unavailable in this browser."`) and switches seamlessly to tap chips, manual text, and deterministic synthetic `DEMO_SCENARIOS`.

---

## Slide 8: Go-to-Market Strategy
- **Phase 1 — Clinic & OPD Champions:** Partner with regional charitable hospitals, medical college OPDs, and high-volume clinics seeking faster multilingual pre-consultation intake.
- **Phase 2 — ABDM / EMR Ecosystem Integration:** Package MediKiosk's structured JSON & FHIR R4 summary output as a drop-in pre-intake module for hospital management systems (HMIS).
- **Phase 3 — Public Health & State Digital Missions:** Deploy containerized, zero-API-key (`browser_voice`) or district-hosted (`ai4bharat_local`) instances across PHC/CHC networks.

---

## Slide 9: Pilot Launch Plan `[Assumption / Estimate]`
- **Weeks 1–2 (Lab & Acoustic Validation):** Complete physical microphone/speaker testing in Chrome/Edge on desktop & Android tablets and validate noisy-OPD consent thresholds `[Assumption / Estimate]`.
- **Weeks 3–6 (Controlled Single-OPD Shadow Pilot):** Deploy 1–2 kiosks in a single general medicine OPD alongside existing registration (50–100 synthetic/consented pilot workflows/week) to measure intake completion time, confirmation correction rate, and doctor summary usability `[Assumption / Estimate]`.
- **Weeks 7–12 (Bilingual Expansion & AI4Bharat Endpoint Benchmarking):** Add regional language packs and benchmark self-hosted IndicConformer/Indic-TTS latency on clinic LAN hardware `[Assumption / Estimate]`.

---

## Slide 10: Impact & Scalability
- **Impact for Citizens:** Empowers patients to describe symptoms in their own voice and language, enforces explicit consent before data capture, and reduces anxiety with transparent read-back confirmation.
- **Impact for Clinicians:** Delivers structured, non-diagnostic intake summaries with original patient wording intact and early red-flag escalation cues.
- **Scalability:** One Docker command (`docker compose up --build`) runs reliably on low-resource clinic machines today with zero API keys, while preserving a clean upgrade path to full hospital PostgreSQL/Whisper/OCR (`--profile hospital`) and self-hosted AI4Bharat models (`--profile ai4bharat`).
