import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEMO_SCENARIOS,
  applyStructuredCorrection,
  evaluateConsentUtterance,
  generateConfirmationSummary,
  processDeterministicTurn,
} from '../server/services/ai4bharat/deterministicClinicalEngine';
import {
  IndicConformerASRAdapter,
  validateAudioBuffer,
} from '../server/services/ai4bharat/indicConformer';
import { IndicTTSAdapter } from '../server/services/ai4bharat/indicTts';
import { IndicTrans2Adapter } from '../server/services/ai4bharat/indicTrans2';
import { getBharatSystemStatus } from '../server/services/ai4bharat/providerRegistry';

function withUnconfiguredBharatEnv(fn: () => Promise<void> | void) {
  return async () => {
    const prevEnv = {
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      GROQ_API_KEY: process.env.GROQ_API_KEY,
      INDICCONFORMER_ENDPOINT: process.env.INDICCONFORMER_ENDPOINT,
      INDICCONFORMER_MODEL_PATH: process.env.INDICCONFORMER_MODEL_PATH,
      INDICTTS_ENDPOINT: process.env.INDICTTS_ENDPOINT,
      INDIC_TTS_ENDPOINT: process.env.INDIC_TTS_ENDPOINT,
      INDICTRANS2_ENDPOINT: process.env.INDICTRANS2_ENDPOINT,
      SPEECH_SERVICE_URL: process.env.SPEECH_SERVICE_URL,
    };

    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.INDICCONFORMER_ENDPOINT;
    delete process.env.INDICCONFORMER_MODEL_PATH;
    delete process.env.INDICTTS_ENDPOINT;
    delete process.env.INDIC_TTS_ENDPOINT;
    delete process.env.INDICTRANS2_ENDPOINT;
    // Point to an unused local port so tests verify honest offline/unconfigured behavior deterministically
    process.env.SPEECH_SERVICE_URL = 'http://127.0.0.1:59999';

    try {
      await fn();
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };
}

test('1. Zero-API-key deterministic conversation engine: Hindi fever & headache flow, skip redundant onset, one-at-a-time follow-ups, correction, repeat, completion', () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  try {
    // Step 0: Initial greeting asks chief complaint
    const initial = processDeterministicTurn({
      history: [],
      latestAnswer: '',
      questionNumber: 0,
      structuredHistory: {},
      language: 'hi',
      isInitial: true,
    });
    assert.equal(initial.status, 'continue');
    assert.equal(initial.questionNumber, 1);
    assert.equal(initial.structuredHistory._lastAskedField, 'chiefComplaint');

    // Step 1: Patient gives fever + headache + onset ("कल से") in a single utterance
    const turn1 = processDeterministicTurn({
      history: [{ role: 'assistant', message: initial.assistantMessage }],
      latestAnswer: 'मुझे कल से बुखार है और सिर में दर्द हो रहा है',
      questionNumber: initial.questionNumber,
      structuredHistory: initial.structuredHistory,
      language: 'hi',
    });
    assert.equal(turn1.status, 'continue');
    assert.deepEqual(turn1.structuredHistory.symptoms, ['fever', 'headache']);
    assert.equal(turn1.structuredHistory.onset, 'since yesterday');
    assert.equal(turn1.structuredHistory.duration, 'since yesterday');
    // Must skip onset/duration and ask severity directly (one question at a time)
    assert.equal(turn1.structuredHistory._lastAskedField, 'severity');
    assert.equal(turn1.questionNumber, 2);

    // Step 2: Severity -> asks progression
    const turn2 = processDeterministicTurn({
      history: [],
      latestAnswer: 'मध्यम है',
      questionNumber: turn1.questionNumber,
      structuredHistory: turn1.structuredHistory,
      language: 'hi',
    });
    assert.equal(turn2.status, 'continue');
    assert.equal(turn2.structuredHistory.severity, 'moderate');
    assert.equal(turn2.structuredHistory._lastAskedField, 'progression');

    // Step 3: Progression -> asks associatedSymptoms
    const turn3 = processDeterministicTurn({
      history: [],
      latestAnswer: 'थोड़ा बढ़ रहा है',
      questionNumber: turn2.questionNumber,
      structuredHistory: turn2.structuredHistory,
      language: 'hi',
    });
    assert.equal(turn3.status, 'continue');
    assert.equal(turn3.structuredHistory.progression, 'worsening');
    assert.equal(turn3.structuredHistory._lastAskedField, 'associatedSymptoms');

    // Step 4: Associated symptoms -> asks medications
    const turn4 = processDeterministicTurn({
      history: [],
      latestAnswer: 'और कोई लक्षण नहीं',
      questionNumber: turn3.questionNumber,
      structuredHistory: turn3.structuredHistory,
      language: 'hi',
    });
    assert.equal(turn4.status, 'continue');
    assert.equal(turn4.structuredHistory._associatedSymptomsChecked, true);
    assert.equal(turn4.structuredHistory._lastAskedField, 'medications');

    // Step 5: Medications -> enters mandatory read-back confirmation
    const turn5 = processDeterministicTurn({
      history: [],
      latestAnswer: 'पैरासिटामोल ली है',
      questionNumber: turn4.questionNumber,
      structuredHistory: turn4.structuredHistory,
      language: 'hi',
    });
    assert.equal(turn5.status, 'continue');
    assert.deepEqual(turn5.structuredHistory.medications, ['Paracetamol']);
    assert.equal(turn5.structuredHistory.awaitingConfirmation, true);
    assert.equal(turn5.structuredHistory.confirmedByPatient, false);
    assert.ok(turn5.options.some((opt) => opt.includes('Confirm')));
    assert.ok(turn5.options.some((opt) => opt.includes('Correct')));
    assert.ok(turn5.options.some((opt) => opt.includes('Repeat')));

    // Step 6: Patient clicks Correct, then provides updated severity + medication
    const correctPrompt = processDeterministicTurn({
      history: [],
      latestAnswer: 'Correct',
      questionNumber: turn5.questionNumber,
      structuredHistory: turn5.structuredHistory,
      language: 'hi',
    });
    assert.equal(correctPrompt.status, 'continue');
    assert.equal(correctPrompt.structuredHistory._lastAskedField, 'correction');

    const afterCorrection = processDeterministicTurn({
      history: [],
      latestAnswer: 'तेज है और इबुप्रोफेन ली है',
      questionNumber: correctPrompt.questionNumber,
      structuredHistory: correctPrompt.structuredHistory,
      language: 'hi',
    });
    assert.equal(afterCorrection.status, 'continue');
    assert.equal(afterCorrection.structuredHistory.severity, 'severe');
    assert.deepEqual(afterCorrection.structuredHistory.medications, ['Ibuprofen']);
    assert.equal(afterCorrection.structuredHistory.awaitingConfirmation, true);

    // Also verify applyStructuredCorrection helper
    const helperCorrected = applyStructuredCorrection(
      afterCorrection.structuredHistory,
      'duration',
      '2 days',
      'hi'
    );
    assert.equal(helperCorrected.duration, '2 days');
    assert.equal(helperCorrected.confirmedByPatient, false);
    assert.ok(generateConfirmationSummary(helperCorrected, 'hi').includes('2 days'));

    // Step 7: Repeat read-back stays in confirmation
    const repeated = processDeterministicTurn({
      history: [],
      latestAnswer: 'Repeat',
      questionNumber: afterCorrection.questionNumber,
      structuredHistory: afterCorrection.structuredHistory,
      language: 'hi',
    });
    assert.equal(repeated.status, 'continue');
    assert.equal(repeated.structuredHistory.awaitingConfirmation, true);

    // Step 8: Explicit Confirm completes intake with structured finalSummary
    const completed = processDeterministicTurn({
      history: [],
      latestAnswer: 'Confirm',
      questionNumber: repeated.questionNumber,
      structuredHistory: repeated.structuredHistory,
      language: 'hi',
    });
    assert.equal(completed.status, 'complete');
    assert.equal(completed.structuredHistory.confirmedByPatient, true);
    assert.ok(completed.finalSummary);
    assert.ok(completed.finalSummary.sections.length >= 5);
    assert.ok(completed.finalSummary.disclaimer.includes('निदान'));
  } finally {
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
  }
});

test('2. Voice consent evaluator: silence/unclear never grants consent, refusal -> REVOKED, explicit Hindi/English -> GRANTED', () => {
  const unclearInputs = ['', '   ', '...', 'umm', 'हम्म', 'maybe', 'पता नहीं', 'repeat please'];
  for (const input of unclearInputs) {
    const res = evaluateConsentUtterance(input, 'hi');
    assert.equal(res.status, 'UNCLEAR', `Expected UNCLEAR for "${input}", got ${res.status}`);
  }

  const refusalInputs = ['no', 'nahi', 'नहीं', 'I do not consent', 'सहमति नहीं है'];
  for (const input of refusalInputs) {
    const res = evaluateConsentUtterance(input, 'hi');
    assert.equal(res.status, 'REVOKED', `Expected REVOKED for "${input}", got ${res.status}`);
  }

  const grantInputs: Array<[string, string]> = [
    ['yes', 'en'],
    ['I consent', 'en'],
    ['haan', 'hi'],
    ['जी हाँ', 'hi'],
    ['मैं सहमत हूँ', 'hi'],
  ];
  for (const [input, lang] of grantInputs) {
    const res = evaluateConsentUtterance(input, lang);
    assert.equal(res.status, 'GRANTED', `Expected GRANTED for "${input}", got ${res.status}`);
  }
});

test(
  '3. AI4Bharat adapters: honest unconfigured failure, audio validation, browser TTS fallback, IndicTrans2 original-text fallback, and system status',
  withUnconfiguredBharatEnv(async () => {
    // Audio validation checks
    assert.equal(validateAudioBuffer(Buffer.alloc(0)).valid, false);
    assert.equal(validateAudioBuffer(Buffer.from('tiny')).valid, false);
    assert.equal(validateAudioBuffer(Buffer.from('{"json":"payload"}')).valid, false);
    assert.equal(validateAudioBuffer(Buffer.from('<html>error</html>')).valid, false);
    assert.equal(
      validateAudioBuffer(Buffer.alloc(64, 1), 'notes.txt', 'text/plain').valid,
      false
    );
    assert.equal(
      validateAudioBuffer(Buffer.alloc(64, 1), 'patient.wav', 'audio/wav').valid,
      true
    );

    // IndicConformerASRAdapter refuses to fabricate transcripts when unconfigured
    const asr = new IndicConformerASRAdapter();
    const invalidAsr = await asr.transcribe(Buffer.from('{"not":"audio"}'));
    assert.equal(invalidAsr.success, false);
    assert.equal(invalidAsr.errorCode, 'INVALID_AUDIO');

    const unconfiguredAsr = await asr.transcribe(Buffer.alloc(64, 7), {
      language: 'hi',
      filename: 'recording.wav',
      mimeType: 'audio/wav',
    });
    assert.equal(unconfiguredAsr.success, false);
    assert.equal(unconfiguredAsr.configured, false);
    assert.equal(unconfiguredAsr.text, '');
    assert.equal(unconfiguredAsr.error, 'AI4Bharat speech recognition is not configured.');

    // IndicTTSAdapter returns explicit browser fallback when unconfigured
    const tts = new IndicTTSAdapter();
    const emptyTts = await tts.synthesize('   ', { language: 'hi' });
    assert.equal(emptyTts.success, false);

    const fallbackTts = await tts.synthesize('नमस्ते, आपको क्या परेशानी है?', { language: 'hi' });
    assert.equal(fallbackTts.success, true);
    assert.equal(fallbackTts.useBrowserFallback, true);
    assert.equal(fallbackTts.provider, 'ai4bharat_indic_tts_fallback');

    // IndicTrans2Adapter preserves original text when unconfigured
    const translator = new IndicTrans2Adapter();
    const tr = await translator.translate('मुझे कल से बुखार है', 'hi', 'en');
    assert.equal(tr.success, true);
    assert.equal(tr.isFallback, true);
    assert.equal(tr.preservedOriginal, true);
    assert.equal(tr.originalText, 'मुझे कल से बुखार है');
    assert.ok(tr.translatedText.includes('मुझे कल से बुखार है'));
    assert.ok(tr.matchedClinicalTerms?.includes('fever'));
    assert.ok(tr.matchedClinicalTerms?.includes('since yesterday'));

    // Provider registry honest mode resolution
    const localStatus = await getBharatSystemStatus('ai4bharat_local');
    assert.equal(localStatus.requestedMode, 'ai4bharat_local');
    assert.equal(localStatus.effectiveMode, 'browser_voice');
    assert.equal(localStatus.capabilities.localIndicAsrReady, false);
    assert.equal(localStatus.capabilities.browserSpeechFallbackAvailable, true);
    assert.equal(localStatus.capabilities.deterministicClinicalIntakeReady, true);
    assert.equal(localStatus.capabilities.demoModeReady, true);

    const demoStatus = await getBharatSystemStatus('demo');
    assert.equal(demoStatus.requestedMode, 'demo');
    assert.equal(demoStatus.effectiveMode, 'demo');
  })
);

test('4. sqlitePrototypeStore persists encounters across DB close and reopen', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medikiosk-sqlite-test-'));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = tempDir;
  const encounterId = `ENC-TEST-${Date.now()}`;

  try {
    // Instance 1: initialize store in temp DATA_DIR, write encounter, then close SQLite handle
    const mod1 = await import(`../server/db/sqlitePrototypeStore.ts?instance=1_${Date.now()}`);
    const ok = await mod1.sqlitePrototypeStore.upsertEncounter({
      id: encounterId,
      patientId: 'PAT-SYNTH-001',
      language: 'hi',
      operatingMode: 'browser_voice',
      consent: { status: 'GRANTED' },
      chiefComplaintOriginal: 'मुझे कल से बुखार है',
      structuredHistory: { chiefComplaint: 'Fever', onset: 'since yesterday' },
      summary: { chiefComplaint: 'Fever' },
      isDemo: true,
    });
    assert.equal(ok, true);

    const health1 = await mod1.sqlitePrototypeStore.healthCheck();
    assert.equal(health1.available, true);
    assert.equal(health1.consultationCount, 1);
    assert.ok(fs.existsSync(health1.dbPath));

    // Close the underlying node:sqlite DatabaseSync handle explicitly
    const rawDb1 = (mod1.sqlitePrototypeStore as any).db;
    if (rawDb1 && typeof rawDb1.close === 'function') {
      rawDb1.close();
      (mod1.sqlitePrototypeStore as any).db = null;
    }

    // Instance 2: reopen fresh store instance pointing at the same SQLite DB file
    const mod2 = await import(`../server/db/sqlitePrototypeStore.ts?instance=2_${Date.now()}`);
    const row = await mod2.sqlitePrototypeStore.getEncounter(encounterId);
    const list = await mod2.sqlitePrototypeStore.listEncounters(10);

    assert.equal(list.length, 1);
    assert.ok(row);
    assert.equal(row.id, encounterId);
    assert.equal(row.patient_id, 'PAT-SYNTH-001');
    assert.equal(row.consent_status, 'GRANTED');
    assert.equal(row.chief_complaint_original, 'मुझे कल से बुखार है');
    assert.equal(row.is_demo, 1);
    assert.deepEqual(JSON.parse(row.structured_history_json), {
      chiefComplaint: 'Fever',
      onset: 'since yesterday',
    });

    const rawDb2 = (mod2.sqlitePrototypeStore as any).db;
    if (rawDb2 && typeof rawDb2.close === 'function') {
      rawDb2.close();
      (mod2.sqlitePrototypeStore as any).db = null;
    }
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('5. Red-flag emergency detection triggers urgent_stop without issuing a medical diagnosis', () => {
  const enRedFlag = processDeterministicTurn({
    history: [],
    latestAnswer: 'I have severe chest pain with sweating and shortness of breath',
    questionNumber: 1,
    structuredHistory: { _lastAskedField: 'chiefComplaint' },
    language: 'en',
  });
  assert.equal(enRedFlag.status, 'urgent_stop');
  assert.equal(enRedFlag.riskLevel, 'urgent');
  assert.ok(enRedFlag.urgentReason.length > 0);
  assert.match(enRedFlag.assistantMessage, /Emergency|Casualty/i);
  assert.doesNotMatch(
    enRedFlag.assistantMessage,
    /\b(heart attack|myocardial infarction|angina|you have|diagnosed)\b/i
  );

  const hiRedFlag = processDeterministicTurn({
    history: [],
    latestAnswer: 'सीने में दर्द और पसीना आ रहा है',
    questionNumber: 1,
    structuredHistory: { _lastAskedField: 'chiefComplaint' },
    language: 'hi',
  });
  assert.equal(hiRedFlag.status, 'urgent_stop');
  assert.equal(hiRedFlag.riskLevel, 'urgent');
  assert.match(hiRedFlag.assistantMessage, /Emergency|इमरजेंसी/i);
});

test('6. Demo scenarios are synthetic-only and execute cleanly to their expected outcomes', () => {
  assert.ok(DEMO_SCENARIOS.length >= 3);

  for (const scenario of DEMO_SCENARIOS) {
    // Synthetic-only checks: no real phone numbers, Aadhaar, or email addresses in demo scripts
    const allText = [scenario.title, scenario.description, ...scenario.turns.map((t) => t.text)].join(' ');
    assert.doesNotMatch(allText, /\b\d{10}\b/, `Scenario ${scenario.id} should not contain 10-digit phone numbers`);
    assert.doesNotMatch(allText, /\b\d{4}\s?\d{4}\s?\d{4}\b/, `Scenario ${scenario.id} should not contain Aadhaar-like IDs`);
    assert.doesNotMatch(allText, /\S+@\S+\.\S+/, `Scenario ${scenario.id} should not contain emails`);

    let state = processDeterministicTurn({
      history: [],
      latestAnswer: '',
      questionNumber: 0,
      structuredHistory: {},
      language: scenario.language,
      isInitial: true,
      mode: 'demo',
    });

    for (const turn of scenario.turns) {
      if (turn.speaker !== 'patient') continue;
      state = processDeterministicTurn({
        history: [],
        latestAnswer: turn.text,
        questionNumber: state.questionNumber,
        structuredHistory: state.structuredHistory,
        language: scenario.language,
        mode: 'demo',
      });
    }

    assert.equal(
      state.status,
      scenario.expectedOutcome,
      `Scenario ${scenario.id} expected ${scenario.expectedOutcome}, got ${state.status}`
    );
  }
});
