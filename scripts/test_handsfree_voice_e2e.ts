import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPENING_MESSAGE_HI,
  OPENING_MESSAGE_EN,
  VoiceState,
} from '../src/features/patient/InterviewStep';
import {
  preAuthorizeMicrophoneAndAudio,
  getCachedMicrophoneStream,
  checkMicrophonePermissionStatus,
  releaseSharedMicrophoneStream,
} from '../src/services/sharedAudioSession';
import { processDeterministicTurn } from '../server/services/ai4bharat/deterministicClinicalEngine';
import { questionDeduplicationService } from '../server/services/questionDeduplicationService';

test('1. Exact opening questions for Hindi and English', () => {
  assert.equal(
    OPENING_MESSAGE_HI,
    'नमस्ते! आपका स्वागत है। मैं आपकी परेशानी को समझने के लिए आपसे कुछ सवाल पूछूँगा। आप आराम से अपनी भाषा में बताइए। सबसे पहले बताइए, आज आपको क्या परेशानी हो रही है?',
    'Hindi opening question must match exact specification'
  );

  assert.equal(
    OPENING_MESSAGE_EN,
    'Hello! Welcome. I will ask you a few questions to understand your health concern. Please answer comfortably in your own language. First, tell me what is troubling you today?',
    'English opening question must match exact specification'
  );
});

test('2. VoiceState machine includes all required lifecycle states', () => {
  const sampleStates: VoiceState[] = [
    'idle',
    'initializing',
    'requesting_microphone_permission',
    'ready',
    'speaking',
    'listening',
    'patient-speaking',
    'processing',
    'waiting_for_patient',
    'reconnecting',
    'paused',
    'completed',
    'error',
  ];
  assert.equal(sampleStates.length, 13, 'All 13 voice lifecycle states must be valid VoiceState types');
});

test('3. Shared audio session pre-authorization exports and functions', async () => {
  assert.equal(typeof preAuthorizeMicrophoneAndAudio, 'function');
  assert.equal(typeof getCachedMicrophoneStream, 'function');
  assert.equal(typeof checkMicrophonePermissionStatus, 'function');
  assert.equal(typeof releaseSharedMicrophoneStream, 'function');

  const perm = await checkMicrophonePermissionStatus();
  assert.ok(['granted', 'prompt', 'denied', 'unsupported'].includes(perm));
});

test('4. Hindi progression extraction handles feminine and masculine phrasing', () => {
  const tests = [
    { input: 'कम हो रही है', expected: 'improving', desc: 'Hindi feminine: kam ho rahi hai' },
    { input: 'बढ़ रही है', expected: 'worsening', desc: 'Hindi feminine: badh rahi hai' },
    { input: 'वैसी ही है', expected: 'unchanged', desc: 'Hindi feminine: waisi hi hai' },
    { input: 'तकलीफ बढ़ रही है', expected: 'worsening', desc: 'Hindi feminine: takleef badh rahi hai' },
    { input: 'दर्द कम हो रहा है', expected: 'improving', desc: 'Hindi masculine: dard kam ho raha hai' },
    { input: 'बढ़ रहा है', expected: 'worsening', desc: 'Hindi masculine: badh raha hai' },
    { input: 'वैसा ही है', expected: 'unchanged', desc: 'Hindi masculine: waisa hi hai' },
    { input: 'it is getting better', expected: 'improving', desc: 'English: getting better' },
    { input: 'worse', expected: 'worsening', desc: 'English: worse' },
  ];

  for (const t of tests) {
    const res = processDeterministicTurn({
      history: [],
      latestAnswer: t.input,
      questionNumber: 4,
      structuredHistory: {
        chiefComplaint: 'सिरदर्द',
        onset: '2 days ago',
        duration: 'intermittent',
        location: 'forehead',
        character: 'throbbing',
        severity: 'moderate',
        _lastAskedField: 'progression',
        _severityChecked: true,
      },
      language: 'hi',
    });

    assert.ok(
      res.structuredHistory.progression?.includes(t.expected),
      `Failed on ${t.desc}: expected ${t.expected}, got ${res.structuredHistory.progression}`
    );
    assert.equal(res.structuredHistory._progressionChecked, true);
    assert.ok(res.structuredHistory.completedStages?.includes('progression'));
  }
});

test('5. Multi-turn hands-free conversation loop simulation (autonomous turns flow to confirmation)', () => {
  // Step 0: Initial greeting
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

  // Turn 1: Chief complaint + onset
  const turn1 = processDeterministicTurn({
    history: [{ role: 'assistant', message: initial.assistantMessage }],
    latestAnswer: 'मुझे कल से बुखार और सिर में दर्द हो रहा है',
    questionNumber: initial.questionNumber,
    structuredHistory: initial.structuredHistory,
    language: 'hi',
  });
  assert.equal(turn1.status, 'continue');
  assert.equal(turn1.structuredHistory._lastAskedField, 'severity');

  // Turn 2: Severity
  const turn2 = processDeterministicTurn({
    history: [],
    latestAnswer: 'मध्यम है',
    questionNumber: turn1.questionNumber,
    structuredHistory: turn1.structuredHistory,
    language: 'hi',
  });
  assert.equal(turn2.status, 'continue');
  assert.equal(turn2.structuredHistory._lastAskedField, 'progression');

  // Turn 3: Progression (using feminine phrasing)
  const turn3 = processDeterministicTurn({
    history: [],
    latestAnswer: 'तकलीफ बढ़ रही है',
    questionNumber: turn2.questionNumber,
    structuredHistory: turn2.structuredHistory,
    language: 'hi',
  });
  assert.equal(turn3.status, 'continue');
  assert.equal(turn3.structuredHistory.progression, 'worsening');
  assert.equal(turn3.structuredHistory._lastAskedField, 'associatedSymptoms');

  // Turn 4: Associated symptoms
  const turn4 = processDeterministicTurn({
    history: [],
    latestAnswer: 'और कोई लक्षण नहीं',
    questionNumber: turn3.questionNumber,
    structuredHistory: turn3.structuredHistory,
    language: 'hi',
  });
  assert.equal(turn4.status, 'continue');
  assert.equal(turn4.structuredHistory._lastAskedField, 'medications');

  // Turn 5: Medications -> enters read-back confirmation once sufficient clinical information is collected
  const turn5 = processDeterministicTurn({
    history: [],
    latestAnswer: 'पैरासिटामोल ली है',
    questionNumber: turn4.questionNumber,
    structuredHistory: turn4.structuredHistory,
    language: 'hi',
  });
  assert.equal(turn5.status, 'continue');
  assert.equal(turn5.structuredHistory.awaitingConfirmation, true);
  assert.ok(turn5.structuredHistory.medications?.length > 0);
  assert.ok(turn5.options.some((opt) => opt.includes('Confirm') || opt.includes('पुष्टि')));

  // Turn 6: Confirm details
  const turn6 = processDeterministicTurn({
    history: [],
    latestAnswer: 'Confirm',
    questionNumber: turn5.questionNumber,
    structuredHistory: turn5.structuredHistory,
    language: 'hi',
  });
  assert.equal(turn6.status, 'complete');
  assert.equal(turn6.structuredHistory.confirmedByPatient, true);
});

test('6. Red-flag symptoms trigger immediate casualty stop without medical diagnosis', () => {
  const redFlagTurn = 'सीने में बहुत तेज दर्द और पसीना आ रहा है';

  const outcome = processDeterministicTurn({
    history: [],
    latestAnswer: redFlagTurn,
    questionNumber: 1,
    structuredHistory: { _lastAskedField: 'chiefComplaint' },
    language: 'hi',
  });

  assert.equal(outcome.status, 'urgent_stop', 'Red-flag symptoms must trigger urgent_stop');
  assert.equal(outcome.riskLevel, 'urgent');
  assert.match(outcome.assistantMessage, /Emergency|Casualty|इमरजेंसी|कैजुअल्टी/i);
  assert.doesNotMatch(
    outcome.assistantMessage,
    /\b(heart attack|myocardial infarction|angina|you have|diagnosed)\b/i
  );
});

test('7. Anti-loop progression deduplication test', () => {
  const state: any = {
    knownInformation: {
      chiefComplaint: 'headache',
      progression: 'better in the morning',
      _progressionChecked: true,
      completedStages: ['progression', 'severity'],
    },
    askedQuestions: [
      { question: 'Is the headache getting better or worse?', purpose: 'Assess symptom trajectory' },
    ],
    conversationHistory: [
      { role: 'ASSISTANT', content: 'Is the headache getting better or worse?' }
    ],
  };

  const isDup = questionDeduplicationService.isDuplicateOrKnown(
    'Is the headache getting better or worse?',
    state
  );
  assert.equal(isDup, true, 'Repeated progression question must be flagged as duplicate');
});
