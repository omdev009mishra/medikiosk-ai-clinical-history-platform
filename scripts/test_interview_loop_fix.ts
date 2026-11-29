import test from 'node:test';
import assert from 'node:assert/strict';

import { processDeterministicTurn } from '../server/services/ai4bharat/deterministicClinicalEngine';
import { questionDeduplicationService } from '../server/services/questionDeduplicationService';

test('PHASE 1 ANTI-LOOP VERIFICATION: Pain progression variations', async (t) => {
  const variations: Array<{ input: string; expectedSubstring: string; desc: string }> = [
    { input: 'it is getting better', expectedSubstring: 'improving', desc: 'English full phrase improving' },
    { input: 'better', expectedSubstring: 'improving', desc: 'English single word better' },
    { input: 'worse', expectedSubstring: 'worsening', desc: 'English single word worse' },
    { input: 'getting worse every evening', expectedSubstring: 'worsening', desc: 'English phrase worsening' },
    { input: 'sometimes', expectedSubstring: 'intermittent', desc: 'English short answer sometimes' },
    { input: 'yes', expectedSubstring: 'fluctuating', desc: 'English short answer yes to progression' },
    { input: 'no', expectedSubstring: 'unchanged', desc: 'English short answer no to progression' },
    { input: 'not sure', expectedSubstring: 'unspecified', desc: 'English uncertainty' },
    { input: 'skip', expectedSubstring: 'skipped', desc: 'English skip request' },
    { input: 'दर्द कम हो रहा है', expectedSubstring: 'improving', desc: 'Hindi improving' },
    { input: 'बढ़ रहा है', expectedSubstring: 'worsening', desc: 'Hindi worsening' },
    { input: 'वैसा ही है', expectedSubstring: 'unchanged', desc: 'Hindi unchanged' },
    { input: 'कम हो रही है', expectedSubstring: 'improving', desc: 'Hindi feminine improving' },
    { input: 'बढ़ रही है', expectedSubstring: 'worsening', desc: 'Hindi feminine worsening' },
    { input: 'वैसी ही है', expectedSubstring: 'unchanged', desc: 'Hindi feminine unchanged' },
    { input: 'तकलीफ बढ़ रही है', expectedSubstring: 'worsening', desc: 'Hindi feminine symptom worsening' },
  ];

  for (const v of variations) {
    await t.test(`Progression input: "${v.input}" (${v.desc})`, () => {
      const isHindi = v.input.includes('दर्द') || v.input.includes('रहा') || v.input.includes('है');
      const result = processDeterministicTurn({
        history: [],
        latestAnswer: v.input,
        questionNumber: 4,
        structuredHistory: {
          chiefComplaint: isHindi ? 'छाती में दर्द' : 'chest discomfort',
          onset: '2 days ago',
          duration: 'intermittent',
          location: 'central chest',
          character: 'pressure',
          severity: 'moderate',
          _lastAskedField: 'progression',
          _severityChecked: true,
        },
        language: isHindi ? 'hi' : 'en',
      });

      // 1. Verify progression was extracted and recorded
      assert.ok(
        result.structuredHistory.progression,
        `progression should be recorded for input "${v.input}"`
      );
      assert.ok(
        result.structuredHistory.progression.includes(v.expectedSubstring),
        `progression "${result.structuredHistory.progression}" should contain "${v.expectedSubstring}"`
      );

      // 2. Verify _progressionChecked internal flag is set
      assert.strictEqual(
        result.structuredHistory._progressionChecked,
        true,
        `_progressionChecked should be true after answering "${v.input}"`
      );

      // 3. Verify completedStages includes 'progression'
      const completedStages = result.structuredHistory.completedStages || [];
      assert.ok(
        completedStages.includes('progression'),
        `completedStages should include progression for input "${v.input}"`
      );

      // 4. Verify next question advances to associatedSymptoms or next topic, NOT asking progression again
      const nextQuestion = result.assistantMessage.toLowerCase();
      assert.strictEqual(
        nextQuestion.includes('better or worse') ||
        nextQuestion.includes('improving') ||
        nextQuestion.includes('कम या ज्यादा'),
        false,
        `Next question should NOT ask about progression again. Got: "${result.assistantMessage}"`
      );
      assert.notStrictEqual(
        result.structuredHistory._lastAskedField,
        'progression',
        `_lastAskedField should have advanced from progression. Got: "${result.structuredHistory._lastAskedField}"`
      );
    });
  }
});

test('PHASE 1 ANTI-LOOP VERIFICATION: Single clarification limit prevents infinite clarification loops', () => {
  // Step 1: Initial question asked onset
  const turn1 = processDeterministicTurn({
    history: [],
    latestAnswer: 'asdfghjk obscure gibberish',
    questionNumber: 2,
    structuredHistory: {
      chiefComplaint: 'knee pain',
      _lastAskedField: 'onset',
      _clarificationCounts: {},
    },
    language: 'en',
  });

  // First time should ask clarification for onset
  assert.strictEqual(turn1.structuredHistory._lastAskedField, 'onset');
  assert.strictEqual(turn1.structuredHistory._clarificationCounts?.onset, 1);

  // Step 2: Patient gives second unintelligible answer
  const turn2 = processDeterministicTurn({
    history: [],
    latestAnswer: 'still unintelligible answer',
    questionNumber: turn1.questionNumber,
    structuredHistory: turn1.structuredHistory,
    language: 'en',
  });

  // Second time MUST NOT ask clarification again! It must advance gracefully to duration or another field
  assert.notStrictEqual(
    turn2.structuredHistory._lastAskedField,
    'onset',
    'After 1 clarification, engine must advance to the next field instead of looping on onset'
  );
  assert.strictEqual(
    turn2.structuredHistory.onset,
    'unspecified',
    'onset should be marked unspecified rather than staying unresolved'
  );
});

test('PHASE 1 ANTI-LOOP VERIFICATION: Max questions threshold (>= 12) triggers automatic confirmation', () => {
  const result = processDeterministicTurn({
    history: [],
    latestAnswer: 'no other symptoms',
    questionNumber: 12, // Reached limit
    structuredHistory: {
      chiefComplaint: 'back ache',
      duration: '3 weeks',
      severity: 'mild',
      progression: 'unchanged',
      _lastAskedField: 'associatedSymptoms',
    },
    language: 'en',
  });

  // Turn count >= 12 triggers completion/confirmation summary
  assert.strictEqual(
    result.structuredHistory.awaitingConfirmation,
    true,
    'Interview should be moved to awaitingConfirmation when question threshold is reached'
  );
  assert.ok(
    result.options.some((opt) => opt.includes('Confirm') || opt.includes('पुष्टि')),
    'Options should present confirmation options (Confirm, Correct, Repeat)'
  );
  assert.ok(
    result.assistantMessage.toLowerCase().includes('review') ||
    result.assistantMessage.toLowerCase().includes('confirm') ||
    result.assistantMessage.toLowerCase().includes('correct') ||
    result.assistantMessage.toLowerCase().includes('summary') ||
    result.assistantMessage.toLowerCase().includes('पुष्टि'),
    `Assistant message should prompt confirmation. Got: "${result.assistantMessage}"`
  );
});

test('PHASE 1 ANTI-LOOP VERIFICATION: Deduplication service flags duplicate progression questions', () => {
  const state: any = {
    knownInformation: {
      chiefComplaint: 'headache',
      progression: 'better in the morning',
      _progressionChecked: true,
      completedStages: ['progression', 'severity'],
    },
    askedQuestions: [
      { question: 'Is the headache getting better or worse?', purpose: 'Assess symptom trajectory' },
      { question: 'How severe is the pain on a scale from 1 to 10?', purpose: 'Severity scale' },
    ],
    conversationHistory: [
      { role: 'ASSISTANT', content: 'Is the headache getting better or worse?' }
    ],
  };

  // Test exact duplicate question against askedQuestions and conversationHistory
  const isExactDup = questionDeduplicationService.isDuplicateOrKnown(
    'Is the headache getting better or worse?',
    state
  );
  assert.strictEqual(isExactDup, true, 'Exact duplicate question must be rejected');

  // Test semantic progression question when progression is already known
  const isSemanticProgDup = questionDeduplicationService.isDuplicateOrKnown(
    'Does the pain seem to be improving or worsening over time?',
    state
  );
  assert.strictEqual(
    isSemanticProgDup,
    true,
    'Semantic progression question must be rejected when progression is already known'
  );

  // Test new valid question
  const isValidNext = questionDeduplicationService.isDuplicateOrKnown(
    'Are you currently taking any regular medications for this?',
    state
  );
  assert.strictEqual(isValidNext, false, 'New unasked topic must be accepted');
});
