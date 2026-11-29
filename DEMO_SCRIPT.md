# MediKiosk — 3-Minute YouTube Demo Script (`0:00–3:00`)

**Target URL:** `http://localhost:3000` (started via `docker compose up --build` with **zero API keys**)
**Recommended Browser:** Google Chrome or Microsoft Edge (with microphone enabled for live Web Speech voice input, plus Demo/Text fallback visible)

---

## `0:00 – 0:25` | 1. Problem & Zero-Key Launch
- **Visual:** Terminal showing `docker compose up --build` bringing `medikiosk-app` to `Healthy`, then switching to `http://localhost:3000` showing the MediKiosk Kiosk welcome screen.
- **Narration:**
  > "In busy Indian PHCs and hospital OPDs, millions of patients struggle with English-only intake forms, while doctors spend precious consultation minutes translating basic symptom histories. This is **MediKiosk**—a zero-API-key, voice-first multilingual clinical history assistant running locally via a single `docker compose up --build` command."

---

## `0:25 – 0:50` | 2. Language Selection & Quick Identification
- **Visual:** Patient Kiosk **Language Selection** (`LanguageStep`) -> select **हिन्दी (Hindi)**. Advance to **Identification** (`IdentifyStep`) and enter a synthetic demo patient (or tap quick demo check-in).
- **Narration:**
  > "A citizen walks up to the kiosk and selects **Hindi** with a single tap. They check in using quick registration or ABHA ID, and every prompt, spoken read-back, and button switches to Hindi."

---

## `0:50 – 1:15` | 3. Explicit Voice Consent Gate
- **Visual:** **Consent Step** (`ConsentStep`). First speak or enter an ambiguous sound like `"hmm"` to show the kiosk **refuses** to advance (`UNCLEAR`), then click/speak `"हाँ मैं सहमत हूँ"` (`GRANTED`).
- **Narration:**
  > "Before asking a single medical question, MediKiosk enforces an explicit voice consent gate. Unclear sounds like 'hmm' never grant consent. Only when the patient explicitly says **'हाँ मैं सहमत हूँ'** is consent logged and the interview unlocked."

---

## `1:15 – 1:45` | 4. Speaking the Chief Complaint in Hindi
- **Visual:** **Interview Step** (`InterviewStep`). Speak (or submit) `"मुझे कल से बुखार है और सिर में दर्द हो रहा है"`. Show the transcript and extracted slots (`Fever`, `Headache`, `since yesterday`).
- **Narration:**
  > "Now the patient speaks naturally in Hindi: *'मुझे कल से बुखार है और सिर में दर्द हो रहा है'*. Notice two critical things: the kiosk preserves the patient's exact original Hindi statement verbatim, and because it already heard *'कल से'* (since yesterday), it skips the redundant onset question."

---

## `1:45 – 2:10` | 5. One-at-a-Time Follow-ups
- **Visual:** Show the kiosk asking **one focused question at a time**—first severity (`"मध्यम है"`), then progression (`"थोड़ा बढ़ रहा है"`), associated symptoms (`"और कोई लक्षण नहीं"`), and medications (`"पैरासिटामोल ली है"`). Highlight the zero-hallucination deterministic state & red-flag monitoring badge.
- **Narration:**
  > "Instead of overwhelming the patient with a long form, MediKiosk asks one clear follow-up at a time—severity, progression, other symptoms, and current medicines—while deterministically screening for emergency red flags without ever issuing a medical diagnosis."

---

## `2:10 – 2:35` | 6. Confirmation & Correcting an Answer
- **Visual:** Kiosk displays and reads back the summary with **Confirm / Correct / Repeat** options. Click **Correct**, update severity to `"तेज है"`, click **Repeat** to verify read-back, then click **Confirm**.
- **Narration:**
  > "Before finishing, MediKiosk reads back everything it recorded. If the patient realizes their fever feels severe, they simply tap **Correct**, update it, hear the revised read-back, and tap **Confirm**."

---

## `2:35 – 3:00` | 7. Final Structured Summary JSON, Token & Healthcare Access Impact
- **Visual:** **Review & Submit** (`ReviewSubmitStep`) showing the printable OPD queue token, the structured clinical summary with `"Not a medical diagnosis"` disclaimer, and the exported JSON (`chiefComplaintOriginal: "मुझे कल से बुखार है और सिर में दर्द हो रहा है"`), plus a quick glimpse of `DoctorWorkstation`.
- **Narration:**
  > "Within two minutes, the patient receives a clear OPD token, and the doctor receives a structured, bilingual clinical history—with the patient's original Hindi words preserved alongside non-diagnostic clinical slots and SQLite persistence. MediKiosk bridges India's language gap at the clinic front door—with zero mandatory cloud keys and modular hooks for AI4Bharat models."
