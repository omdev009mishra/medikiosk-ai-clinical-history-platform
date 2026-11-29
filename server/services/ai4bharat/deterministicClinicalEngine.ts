/**
 * Deterministic Clinical Intake & Safety Engine
 *
 * Provides zero-hallucination clinical language understanding for Hindi, English,
 * and Hinglish patient intake without relying on generative clinical diagnosis:
 * - Strict voice/text consent evaluation (`evaluateConsentUtterance`)
 * - Bilingual symptom, onset, duration, severity, progression, and medication extraction
 * - Immediate red-flag escalation (`urgent_stop`) without medical diagnosis
 * - Single-question-at-a-time progression without repeating captured slots
 * - Mandatory read-back confirmation (`Confirm` / `Correct` / `Repeat`) prior to `complete`
 */

import type { GeminiResponse, FinalMedicalSummary } from '../medicalInterrogation/types';
import type {
  ConsentEvaluationResult,
  LanguageUnderstandingProvider,
  LUResult,
  OperatingMode,
  ProviderStatus,
} from './types';

// ============================================================
// Types & Demo Scenarios
// ============================================================

export interface DemoScenarioTurn {
  speaker: 'patient' | 'assistant';
  text: string;
  note?: string;
}

export interface DemoScenario {
  id: string;
  title: string;
  language: 'hi' | 'en' | 'hinglish';
  description: string;
  expectedOutcome: 'complete' | 'urgent_stop';
  turns: DemoScenarioTurn[];
}

export const DEMO_SCENARIOS: DemoScenario[] = [
  {
    id: 'hindi-fever-headache',
    title: 'Hindi Fever & Headache Intake',
    language: 'hi',
    description: 'Patient reports fever and headache since yesterday in Hindi; engine skips redundant onset question and completes with read-back confirmation.',
    expectedOutcome: 'complete',
    turns: [
      { speaker: 'patient', text: 'मुझे कल से बुखार है और सिर में दर्द हो रहा है' },
      { speaker: 'patient', text: 'मध्यम है' },
      { speaker: 'patient', text: 'थोड़ा बढ़ रहा है' },
      { speaker: 'patient', text: 'और कोई लक्षण नहीं' },
      { speaker: 'patient', text: 'कोई बीमारी नहीं है' },
      { speaker: 'patient', text: 'पैरासिटामोल ली है' },
      { speaker: 'patient', text: 'कोई एलर्जी नहीं है' },
      { speaker: 'patient', text: 'Confirm' },
    ],
  },
  {
    id: 'english-cough',
    title: 'English Persistent Cough Intake',
    language: 'en',
    description: 'Patient describes dry cough for 3 days with mild severity and no medications.',
    expectedOutcome: 'complete',
    turns: [
      { speaker: 'patient', text: 'I have had a cough for 3 days' },
      { speaker: 'patient', text: 'Dry cough' },
      { speaker: 'patient', text: 'Mild' },
      { speaker: 'patient', text: 'Staying about the same' },
      { speaker: 'patient', text: 'No other symptoms' },
      { speaker: 'patient', text: 'None' },
      { speaker: 'patient', text: 'No medications' },
      { speaker: 'patient', text: 'No allergies' },
      { speaker: 'patient', text: 'Confirm' },
    ],
  },
  {
    id: 'red-flag-chest-pain',
    title: 'Red-Flag Chest Pain Escalation',
    language: 'en',
    description: 'Patient reports chest pain with sweating and shortness of breath; engine triggers immediate urgent_stop escalation without diagnosing.',
    expectedOutcome: 'urgent_stop',
    turns: [
      { speaker: 'patient', text: 'I have severe chest pain with sweating and shortness of breath' },
    ],
  },
];

// ============================================================
// Language & Input Style Helpers
// ============================================================

function normalizeLanguage(language?: string): string {
  const cleaned = (language || 'en').trim().toLowerCase();
  if (cleaned === 'hinglish' || cleaned === 'hi-latn' || cleaned.includes('hinglish')) return 'hinglish';
  if (cleaned.startsWith('hi')) return 'hi';
  if (cleaned.startsWith('mr')) return 'mr';
  if (cleaned.startsWith('bn')) return 'bn';
  if (cleaned.startsWith('ta')) return 'ta';
  if (cleaned.startsWith('te')) return 'te';
  if (cleaned.startsWith('gu')) return 'gu';
  return 'en';
}

function pickText<T>(lang: string, variants: { hi: T; hinglish: T; en: T }): T {
  if (lang === 'hi') return variants.hi;
  if (lang === 'hinglish') return variants.hinglish;
  return variants.en;
}

function detectInputStyle(text: string, fallbackLang: string): {
  detectedLanguage: string;
  inputStyle: 'native' | 'hinglish' | 'english' | 'mixed';
} {
  const hasDevanagari = /[\u0900-\u097F]/.test(text);
  const hasLatin = /[A-Za-z]/.test(text);
  const lowered = text.toLowerCase();
  const hinglishMarkers = [
    'mujhe', 'mere', 'kal se', 'bukhar', 'dard', 'sar', 'sir', 'pet',
    'khansi', 'saans', 'dawai', 'seene', 'pasina', 'chakkar', 'ulti',
    'kamjori', 'ho raha', 'nahi', 'haan', 'thoda', 'bahut', 'tej',
    'mein', 'din se', 'raha hai', 'rahi hai', 'problem hai',
  ];
  const hasHinglish = hinglishMarkers.some((m) => lowered.includes(m));

  if (hasDevanagari && hasLatin) {
    return { detectedLanguage: 'hi', inputStyle: 'mixed' };
  }
  if (hasDevanagari) {
    return { detectedLanguage: fallbackLang === 'mr' ? 'mr' : 'hi', inputStyle: 'native' };
  }
  if (hasHinglish) {
    return {
      detectedLanguage: fallbackLang === 'hinglish' ? 'hinglish' : 'hi',
      inputStyle: 'hinglish',
    };
  }
  if (hasLatin) {
    return {
      detectedLanguage: fallbackLang === 'hinglish' ? 'hinglish' : 'en',
      inputStyle: fallbackLang === 'hinglish' ? 'hinglish' : 'english',
    };
  }
  return {
    detectedLanguage: fallbackLang,
    inputStyle: fallbackLang === 'hinglish' ? 'hinglish' : 'native',
  };
}

// ============================================================
// Strict Voice/Text Consent Evaluation
// ============================================================

export function evaluateConsentUtterance(
  transcript: string,
  language: string = 'hi'
): ConsentEvaluationResult {
  const raw = (transcript || '').trim();
  const lowered = raw.toLowerCase();

  if (!raw || raw.length < 2 || /^[.\s,!?-]+$/.test(raw)) {
    return {
      status: 'UNCLEAR',
      confidence: 0.0,
      reason: 'Empty or silent utterance; explicit consent required.',
    };
  }

  // Fillers / uncertainty must never grant consent
  const fillerPatterns = [
    /^(um+|uh+|hmm+|erm+|ah+|hmmm+|ok+ay\??)$/i,
    /^(अं+|उम्+|हम्म+|क्या\??)$/u,
    /\b(maybe|not sure|don'?t know|repeat|pata nahi|samajh nahi|what)\b/i,
    /(शायद|पता नहीं|समझ नहीं|फिर से बता|दोबारा)/u,
  ];
  if (fillerPatterns.some((re) => re.test(raw))) {
    return {
      status: 'UNCLEAR',
      confidence: 0.2,
      reason: 'Filler or uncertain utterance detected; explicit confirmation required.',
    };
  }

  // Check explicit refusal BEFORE grant to avoid false positives
  const refusalPatterns = [
    /\b(no|nope|nah|nahi|nahin|cancel|stop|refuse|disagree|decline|reject|mat karo)\b/i,
    /\b(do not consent|don'?t consent|do not agree|don'?t agree)\b/i,
    /(नहीं|ना|असहमत|मना|रुकिए|बंद करो|सहमति नहीं|मंजूर नहीं)/u,
  ];
  if (refusalPatterns.some((re) => re.test(lowered) || re.test(raw))) {
    return {
      status: 'REVOKED',
      confidence: 0.95,
      reason: `Explicit refusal detected in ${normalizeLanguage(language)} utterance.`,
    };
  }

  // Explicit affirmative consent
  const grantPatterns = [
    /\b(yes|yeah|yep|i agree|i consent|consent|agreed|accept|haan|han|ji haan|ji|ha|ho|hoy|aam|avunu)\b/i,
    /(जी हाँ|जी हां|हाँ|हां|सहमत|मैं सहमत हूँ|मंजूर|स्वीकार|सहमति है|हाँ बिल्कुल)/u,
  ];
  if (grantPatterns.some((re) => re.test(lowered) || re.test(raw))) {
    return {
      status: 'GRANTED',
      confidence: 0.95,
      reason: `Explicit consent phrase detected in ${normalizeLanguage(language)} utterance.`,
    };
  }

  return {
    status: 'UNCLEAR',
    confidence: 0.3,
    reason: 'Ambiguous utterance; neither explicit consent nor explicit refusal found.',
  };
}

// ============================================================
// Clinical Entity Extraction & Red-Flag Rules
// ============================================================

interface SymptomPattern {
  key: string;
  labelEn: string;
  labelHi: string;
  patterns: RegExp[];
}

const SYMPTOM_CATALOG: SymptomPattern[] = [
  {
    key: 'chest pain',
    labelEn: 'Chest pain',
    labelHi: 'छाती में दर्द',
    patterns: [
      /\bchest\s*(?:mein|me|main|par|pe)?\s*(?:pain|dard|ache|tightness|pressure|heaviness|heavy|discomfort)\b/i,
      /\b(?:pain|dard)\s*(?:in|mein|me|main)\s*(?:my\s+)?chest\b/i,
      /(?:छाती|सीने)\s*(?:में|pe|पर)?\s*(?:काफी\s*|बहुत\s*)?(?:तेज\s*|असहनीय\s*|हल्का\s*|तीव्र\s*)?(?:दर्द|भारीपन|जकड़न|दबाव)/u,
      /\b(seene|chhati|chati)\s*(?:mein|me|main|par|pe)\s*(?:kafi\s*|bahut\s*)?(?:tez\s*|severe\s*)?(?:dard|pain|bharipan|heavy|dabav|jakdan)\b/i,
    ],
  },
  {
    key: 'shortness of breath',
    labelEn: 'Shortness of breath',
    labelHi: 'सांस लेने में तकलीफ',
    patterns: [
      /\b(shortness of breath|difficulty breathing|trouble breathing|breathless|can'?t breathe)\b/i,
      /(सांस\s*लेने\s*में\s*(तकलीफ|दिक्कत|परेशानी)|सांस\s*फूलना|दम\s*घुटना)/u,
      /\b(saans\s*lene\s*mein\s*(taklif|dikkat)|saans\s*phool)/i,
    ],
  },
  {
    key: 'sweating',
    labelEn: 'Sweating',
    labelHi: 'पसीना आना',
    patterns: [
      /\b(sweating|sweats|profuse sweat|cold sweat|pasina)\b/i,
      /(पसीना|पसीने)/u,
    ],
  },
  {
    key: 'arm radiation',
    labelEn: 'Pain spreading to arm/jaw',
    labelHi: 'बांह या जबड़े में दर्द',
    patterns: [
      /\b(arm pain|left arm|jaw pain|radiating to (left )?arm)\b/i,
      /(बांह\s*में\s*दर्द|बाएं\s*हाथ\s*में\s*दर्द|जबड़े\s*में\s*दर्द)/u,
    ],
  },
  {
    key: 'stroke signs',
    labelEn: 'Sudden weakness / slurred speech',
    labelHi: 'अचानक कमजोरी या बोलने में दिक्कत',
    patterns: [
      /\b(slurred speech|facial droop|one[- ]sided weakness|sudden weakness|can'?t move)\b/i,
      /(मुंह\s*टेढ़ा|बोलने\s*में\s*दिक्कत|एक\s*तरफ\s*कमजोरी|लकवा)/u,
    ],
  },
  {
    key: 'loss of consciousness',
    labelEn: 'Loss of consciousness / seizure',
    labelHi: 'बेहोशी या दौरा',
    patterns: [
      /\b(fainted|passed out|loss of consciousness|unconscious|seizure|fits)\b/i,
      /(बेहोश|बेहोशी|दौरा|मूर्छा)/u,
    ],
  },
  {
    key: 'fever',
    labelEn: 'Fever',
    labelHi: 'बुखार',
    patterns: [/\b(fever|temperature|pyrexia|bukhar|bukhaar|taap)\b/i, /(बुखार|ज्वर|ताप)/u],
  },
  {
    key: 'headache',
    labelEn: 'Headache',
    labelHi: 'सिरदर्द',
    patterns: [
      /\b(headache|head\s*pain|migraine|sar\s*(?:mein|me)?\s*(?:dard|pain)|sir\s*(?:mein|me)?\s*(?:dard|pain))\b/i,
      /(सिर\s*(?:में\s*)?दर्द|सिरदर्द|सर\s*दर्द)/u,
    ],
  },
  {
    key: 'cough',
    labelEn: 'Cough',
    labelHi: 'खांसी',
    patterns: [/\b(cough|coughing|dry cough|wet cough|khansi|khaansi)\b/i, /(खांसी|खाँसी)/u],
  },
  {
    key: 'cold',
    labelEn: 'Cold / runny nose',
    labelHi: 'जुकाम',
    patterns: [/\b(runny nose|nasal congestion|cold|sneeze|jukam|sardi)\b/i, /(जुकाम|सर्दी|नाक\s*बहना)/u],
  },
  {
    key: 'sore throat',
    labelEn: 'Sore throat',
    labelHi: 'गले में दर्द',
    patterns: [/\b(sore throat|throat pain|gale\s*(?:mein|me)?\s*(?:dard|pain|kharash))\b/i, /(गले\s*में\s*(दर्द|खराश))/u],
  },
  {
    key: 'stomach pain',
    labelEn: 'Stomach pain',
    labelHi: 'पेट दर्द',
    patterns: [
      /\b(stomach\s*pain|abdominal\s*pain|belly\s*pain|tummy\s*ache|pet\s*(?:mein|me)?\s*(?:dard|pain))\b/i,
      /(पेट\s*(में\s*)?दर्द)/u,
    ],
  },
  {
    key: 'vomiting',
    labelEn: 'Nausea / vomiting',
    labelHi: 'उल्टी या मतली',
    patterns: [/\b(vomiting|vomit|nausea|throwing up|ulti|matli)\b/i, /(उल्टी|मतली|जी\s*मिचलाना)/u],
  },
  {
    key: 'dizziness',
    labelEn: 'Dizziness',
    labelHi: 'चक्कर आना',
    patterns: [/\b(dizziness|dizzy|vertigo|lightheaded|chakkar)\b/i, /(चक्कर)/u],
  },
  {
    key: 'body ache',
    labelEn: 'Body ache',
    labelHi: 'बदन दर्द',
    patterns: [/\b(body\s*ache|body\s*pain|myalgia|badan\s*(?:mein|me)?\s*(?:dard|pain))\b/i, /(बदन\s*दर्द|शरीर\s*में\s*दर्द)/u],
  },
  {
    key: 'weakness',
    labelEn: 'Weakness / fatigue',
    labelHi: 'कमजोरी',
    patterns: [/\b(weakness|fatigue|tired|kamjori|kamzori|thakan)\b/i, /(कमजोरी|थकान)/u],
  },
  {
    key: 'diarrhea',
    labelEn: 'Diarrhea / loose motions',
    labelHi: 'दस्त',
    patterns: [/\b(diarrhea|loose motion|loose stool|dast)\b/i, /(दस्त)/u],
  },
];

function extractSymptoms(text: string): string[] {
  const found: string[] = [];
  for (const item of SYMPTOM_CATALOG) {
    if (item.patterns.some((p) => p.test(text))) {
      found.push(item.key);
    }
  }
  return found;
}

function formatDurationUnit(qty: string, baseUnit: 'hour' | 'day' | 'week' | 'month'): string {
  const unit = qty === '1' ? baseUnit : `${baseUnit}s`;
  return `${qty} ${unit}`;
}

function extractOnsetAndDuration(text: string): { onset?: string; duration?: string } {
  const lowered = text.toLowerCase();

  if (/(कल\s*रात\s*से|\bkal\s*raat\s*se\b|\bsince\s*last\s*night\b|\blast\s*night\b)/iu.test(text)) {
    return { onset: 'since last night', duration: 'since last night' };
  }
  if (/(कल\s*से|\bkal\s*se\b|\bsince\s*yesterday\b|\byesterday\b)/iu.test(text)) {
    return { onset: 'since yesterday', duration: 'since yesterday' };
  }
  if (/(आज\s*सुबह\s*से|\baaj\s*subah\s*se\b|\bsubah\s*se\b|\bsince\s*(?:this\s*)?morning\b)/iu.test(text)) {
    return { onset: 'since this morning', duration: 'since this morning' };
  }
  if (/(परसों\s*से|\bparso\s*se\b|\bday\s*before\s*yesterday\b)/iu.test(text)) {
    return { onset: '2 days ago', duration: '2 days' };
  }
  if (/(रात\s*से|\braat\s*se\b)/iu.test(text)) {
    return { onset: 'since last night', duration: 'since last night' };
  }

  const enNumMap: Record<string, string> = {
    one: '1', two: '2', three: '3', four: '4', five: '5',
    six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  };
  const enUnitMap: Record<string, 'hour' | 'day' | 'week' | 'month'> = {
    hour: 'hour', hours: 'hour',
    day: 'day', days: 'day',
    week: 'week', weeks: 'week',
    month: 'month', months: 'month',
  };

  const enMatch = lowered.match(
    /\b(?:for\s+|since\s+|past\s+|last\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(hour|hours|day|days|week|weeks|month|months)\b/i
  );
  if (enMatch) {
    const qty = enNumMap[enMatch[1]] || enMatch[1];
    const baseUnit = enUnitMap[enMatch[2]] || 'day';
    const dur = formatDurationUnit(qty, baseUnit);
    return { onset: `${dur} ago`, duration: dur };
  }

  const hinglishNumMap: Record<string, string> = {
    ek: '1', do: '2', teen: '3', char: '4', chaar: '4',
    paanch: '5', panch: '5', chhah: '6', cheh: '6',
    saat: '7', aath: '8', nau: '9', das: '10',
  };
  const hinglishUnitMap: Record<string, 'hour' | 'day' | 'week' | 'month'> = {
    ghanta: 'hour', ghante: 'hour', ghanto: 'hour',
    din: 'day', dino: 'day',
    hafta: 'week', hafte: 'week', hafto: 'week', saptah: 'week',
    mahina: 'month', mahine: 'month', mahino: 'month',
  };
  const hinglishMatch = lowered.match(
    /\b(\d+|ek|do|teen|char|chaar|paanch|panch|chhah|cheh|saat|aath|nau|das)\s*(ghanta|ghante|ghanto|din|dino|hafta|hafte|hafto|saptah|mahina|mahine|mahino)\b/i
  );
  if (hinglishMatch) {
    const qty = hinglishNumMap[hinglishMatch[1]] || hinglishMatch[1];
    const baseUnit = hinglishUnitMap[hinglishMatch[2]] || 'day';
    const dur = formatDurationUnit(qty, baseUnit);
    return { onset: `${dur} ago`, duration: dur };
  }

  const hiMatch = text.match(
    /(\d+|एक|दो|तीन|चार|पांच|पाँच|छह|सात|आठ|नौ|दस)\s*(घंटा|घंटे|घंटों|दिन|दिनों|हफ्ता|हफ्ते|सप्ताह|महीना|महीने)/u
  );
  if (hiMatch) {
    const unitMap: Record<string, 'hour' | 'day' | 'week' | 'month'> = {
      घंटा: 'hour', घंटे: 'hour', घंटों: 'hour',
      दिन: 'day', दिनों: 'day',
      हफ्ता: 'week', हफ्ते: 'week', सप्ताह: 'week',
      महीना: 'month', महीने: 'month',
    };
    const numMap: Record<string, string> = {
      एक: '1', दो: '2', तीन: '3', चार: '4', पांच: '5', पाँच: '5',
      छह: '6', सात: '7', आठ: '8', नौ: '9', दस: '10',
    };
    const qty = numMap[hiMatch[1]] || hiMatch[1];
    const baseUnit = unitMap[hiMatch[2]] || 'day';
    const dur = formatDurationUnit(qty, baseUnit);
    return { onset: `${dur} ago`, duration: dur };
  }

  return {};
}

function isNoiseOrEmpty(text: string): boolean {
  const raw = (text || '').trim();
  if (!raw || raw.length < 2) return true;
  if (/^[\s.,!?;:\-_~*#@()[\]{}'"\\/।]+$/u.test(raw)) return true;
  if (/^(um+|uh+|uhh+|hmm+|hm+|erm+|er+|ah+|ahh+|oh+|eh+|mhm+|huh+|ok+ay\??|la+|blah+)$/i.test(raw)) {
    return true;
  }
  if (/^(अं+|उम्+|हम्म+|हम्+|आह+|ओह+|क्या\??)$/u.test(raw)) {
    return true;
  }
  return false;
}

function isUncertainFillerPhrase(text: string): boolean {
  const raw = (text || '').trim();
  return (
    /^(what|huh|pata nahi|samajh nahi|don'?t know|not sure|idk|maybe|test|testing|asdf+|qwerty+|xyz+)$/i.test(raw) ||
    /^(पता नहीं|समझ नहीं|शायद|क्या\??)$/u.test(raw)
  );
}

function hasRecognizableClinicalIntent(text: string): boolean {
  return (
    /\b(pain|ache|dard|rash|itch|khujli|acidity|gas|burning|jalan|swell|sujan|bleed|khoon|injury|chot|fracture|urine|peshab|constipation|kabz|loose|cold|cough|fever|bukhar|head|sir|sar|stomach|pet|throat|gala|ear|kaan|eye|aankh|nose|naak|chest|seena|back|kamar|leg|pair|arm|haath|joint|jod|knee|ghutna|tooth|daant|skin|twacha|breathing|saans|vomit|ulti|dizzy|chakkar|weak|kamjor|sugar|bp|thyroid|asthma|heart|allergy|medicine|dawai)\b/i.test(
      text
    ) ||
    /(दर्द|बुखार|खांसी|जुकाम|पेट|सिर|गला|कान|आंख|नाक|कमर|पैर|हाथ|चक्कर|उल्टी|कमजोरी|सूजन|खुजली|जलन|दस्त|सांस|छाती|सीने|दवा|एलर्जी)/u.test(
      text
    )
  );
}

function extractLocation(text: string, lastAskedField?: string): string | undefined {
  if (/(\bleft\s*side\b|\bon\s*(?:the\s*)?left\b|\bbaaye?\s*taraf\b|\bbayi\s*taraf\b|\bbaye\s*side\b|बाएं\s*(?:तरफ|ओर|हिस्से)?)/iu.test(text)) {
    return 'left side';
  }
  if (/(\bright\s*side\b|\bon\s*(?:the\s*)?right\b|\bdaaye?\s*taraf\b|\bdayi\s*taraf\b|\bdaye\s*side\b|दाएं\s*(?:तरफ|ओर|हिस्से)?)/iu.test(text)) {
    return 'right side';
  }
  if (/(\bcenter\b|\bcentre\b|\bmiddle\b|\bbeech\s*(?:mein|me|main)\b|बीच\s*में)/iu.test(text)) {
    return 'center';
  }
  if (/(\bupper\s*(?:abdomen|stomach|belly)\b|\bpet\s*ke\s*upar\b|\bupar\s*ki\s*taraf\b|पेट\s*के\s*ऊपर)/iu.test(text)) {
    return 'upper abdomen';
  }
  if (/(\blower\s*(?:abdomen|stomach|belly)\b|\bpet\s*ke\s*neeche\b|\bneeche\s*ki\s*taraf\b|पेट\s*के\s*नीचे)/iu.test(text)) {
    return 'lower abdomen';
  }
  if (/(\bforehead\b|\bfront\s*of\s*head\b|\bmaathe\b|\bmathe\b|माथे)/iu.test(text)) {
    return 'forehead';
  }
  if (/(\btemples?\b|\bkanpati\b|कनपटी)/iu.test(text)) {
    return 'temples';
  }
  if (/(\bback\s*of\s*(?:the\s*)?head\b|\bsir\s*ke\s*peeche\b|\bsar\s*ke\s*peeche\b|सिर\s*के\s*पीछे)/iu.test(text)) {
    return 'back of head';
  }
  if (/(\ball\s*over\b|\bentire\b|\bwhole\b|\bpoore\b|\bpure\b|पूरे)/iu.test(text)) {
    return 'all over';
  }
  if (lastAskedField === 'location' && !isNoiseOrEmpty(text) && !isUncertainFillerPhrase(text)) {
    return text.trim();
  }
  return undefined;
}

function extractCharacter(text: string, lastAskedField?: string): string | undefined {
  if (/(\bsharp\b|\bstabbing\b|\bshooting\b|\bteekha\b|\bchubhan\b|\bchubhne\b|तेज\s*चुभन|चुभने\s*वाला)/iu.test(text)) {
    return 'sharp';
  }
  if (/(\bdull\b|\baching\b|\bheavy\b|\bbhaari\b|\bbhari\b|हल्का\s*लगातार|भारीपन)/iu.test(text)) {
    return 'dull / aching';
  }
  if (/(\bthrobbing\b|\bpulsing\b|\bpounding\b|\bdhadak\b|\bdhadakne\b|\btadak\b|धड़कने\s*जैसा|टीस)/iu.test(text)) {
    return 'throbbing';
  }
  if (/(\bburning\b|\bjalan\b|\bjalane\b|जलन)/iu.test(text)) {
    return 'burning';
  }
  if (/(\bcramping\b|\bcramps\b|\bsqueezing\b|\bpressure\b|\btight\b|\bmarod\b|\bjakdan\b|\bdabav\b|मरोड़|जकड़न|दबाव)/iu.test(text)) {
    return 'cramping / squeezing';
  }
  if (/(\bdry\s*cough\b|\bdry\b|\bsukhi\b|\bsookhi\b|सूखी\s*खांसी|सूखी)/iu.test(text)) {
    return 'dry';
  }
  if (/(\bwet\s*cough\b|\bwet\b|\bphlegm\b|\bmucus\b|\bsputum\b|\bbalgam\b|\bgeeli\b|\bkaf\b|बलगम|गीली\s*खांसी)/iu.test(text)) {
    return 'wet / with phlegm';
  }
  if (lastAskedField === 'character' && !isNoiseOrEmpty(text) && !isUncertainFillerPhrase(text)) {
    return text.trim();
  }
  return undefined;
}

function extractSeverity(text: string, lastAskedField?: string): string | undefined {
  const lowered = text.toLowerCase();
  const scaleMatch = lowered.match(/\b(10|[1-9])\s*(?:\/|out of)\s*10\b/);
  if (scaleMatch) {
    const num = Number(scaleMatch[1]);
    const band = num >= 7 ? 'severe' : num >= 4 ? 'moderate' : 'mild';
    return `${band} (${num}/10)`;
  }

  if (/(\bsevere\b|\bintense\b|\bunbearable\b|\bvery\s*bad\b|\bbahut\s*(tej|jyada|zyada)\b|\btej\b|बहुत\s*(तेज|ज्यादा)|तेज|गंभीर)/iu.test(text)) {
    return 'severe';
  }
  if (/(\bmoderate\b|\bmedium\b|\bbeech\s*ka\b|मध्यम|ठीक[- ]ठाक)/iu.test(text)) {
    return 'moderate';
  }
  if (/(\bmild\b|\bslight\b|\bminor\b|\bhalka\b|\bthoda\b|हल्का|थोड़ा|कम)/iu.test(text)) {
    return 'mild';
  }
  if (lastAskedField === 'severity') {
    const singleNum = lowered.match(/\b([0-9]|10)\b/);
    if (singleNum) {
      const num = Number(singleNum[1]);
      return num >= 7 ? 'severe' : num >= 4 ? 'moderate' : 'mild';
    }
    if (/^(\s*(yes|haan|ha|a lot|quite|bahut)\b)/iu.test(text)) return 'moderate';
    if (/^(\s*(no|nahi|not much|thoda)\b)/iu.test(text)) return 'mild';
    if (/(\b(not\s*sure|don'?t\s*know|pata\s*nahi|skip|unsure)\b|(पता\s*नहीं|मालूम\s*नहीं|छोड़ें))/iu.test(text)) {
      return 'unspecified';
    }
    if (!isNoiseOrEmpty(text)) {
      return text.trim();
    }
  }
  return undefined;
}

function extractProgression(text: string, lastAskedField?: string): string | undefined {
  const raw = (text || '').trim();
  if (!raw) return undefined;

  // 1. Worsening patterns (Masculine & Feminine forms e.g. बढ़ रहा है, बढ़ रही है, बढ़ती जा रही है)
  if (
    /(\b(worse|worsening|getting\s*worse|worsened|increasing|aggravating|more\s*pain|hurts?\s*more|badh\s*rah[ia]|badht[ia]|jyada\s*ho\s*rah[ia]|tej\s*ho\s*rah[ia]|worse\s*over\s*time)\b|(बढ़\s*रह[ाीे]|बढ़त[ाीे]|ज्यादा\s*हो\s*रह[ाीे]|तेज\s*हो\s*रह[ाीे]|और\s*दर्द|दर्द\s*बढ़|ज्यादा\s*तकलीफ))/iu.test(
      raw
    )
  ) {
    return 'worsening';
  }

  // 2. Improving patterns (Masculine & Feminine forms e.g. कम हो रहा है, कम हो रही है, घट रही है)
  if (
    /(\b(better|getting\s*better|improving|improved|reducing|reduced|relieved|subsiding|less\s*pain|aaram|kam\s*ho\s*rah[ia]|thoda\s*kam|ghat\s*rah[ia]|sudhar|relief)\b|(कम\s*हो\s*रह[ाीे]|कम\s*होत[ाीे]|घट\s*रह[ाीे]|सुधार|बेहतर|आराम|राहत|दर्द\s*कम))/iu.test(
      raw
    )
  ) {
    return 'improving';
  }

  // 3. Unchanged / Same / Constant patterns (Masculine & Feminine forms e.g. वैसा ही है, वैसी ही है)
  if (
    /(\b(same|staying\s*the\s*same|about\s*the\s*same|unchanged|constant|steady|no\s*change|neither|ek\s*jais[aie]|wais[aie]\s*hi|equal|neither\s*better\s*nor\s*worse)\b|(वैस[ाीे]\s*ही|एक\s*जैस[ाीे]|लगातार|कोई\s*बदलाव\s*नहीं|समान))/iu.test(
      raw
    )
  ) {
    return 'unchanged';
  }

  // 4. Intermittent / Variable patterns
  if (
    /(\b(sometimes|comes\s*and\s*goes|on\s*and\s*off|occasionally|intermittent|fluctuating|kabhi\s*kabhi|aata\s*jaata)\b|(कभी[- ]?कभी|आता[- ]?जाता))/iu.test(
      raw
    )
  ) {
    return 'intermittent';
  }

  // 5. Context-aware progression answers (when progression was the last asked field)
  if (lastAskedField === 'progression') {
    if (/^(\s*(yes|yeah|yep|haan|ha|han|ji|ji haan|हाँ|हां)\b)/iu.test(raw)) {
      return 'fluctuating';
    }
    if (/^(\s*(no|nope|nahi|nahin|not really|नहीं)\b)/iu.test(raw)) {
      return 'unchanged';
    }
    if (
      /(\b(not\s*sure|don'?t\s*know|pata\s*nahi|can'?t\s*say|hard\s*to\s*say|unsure|idk)\b|(पता\s*नहीं|मालूम\s*नहीं|कह\s*नहीं\s*सकते))/iu.test(
        raw
      )
    ) {
      return 'unspecified';
    }
    if (/(\b(skip|pass|leave\s*it|next)\b|(छोड़ें|आगे\s*बढ़ें|स्किप))/iu.test(raw)) {
      return 'skipped';
    }
    if (!isNoiseOrEmpty(raw)) {
      return raw;
    }
  }

  return undefined;
}

const KNOWN_CHRONIC_CONDITIONS: Array<[RegExp, string]> = [
  [/\b(diabetes|diabetic|sugar|madhumeh|blood\s*sugar)\b|(मधुमेह|शुगर|डायबिटीज)/iu, 'Diabetes'],
  [/\b(bp|b\.p\.|blood\s*pressure|hypertension|high\s*bp|low\s*bp)\b|(ब्लड\s*प्रेशर|बीपी|उच्च\s*रक्तचाप)/iu, 'High blood pressure (BP)'],
  [/\b(asthma|dama)\b|(दमा|अस्थमा)/iu, 'Asthma'],
  [/\b(thyroid|hypothyroid|hyperthyroid)\b|(थायरॉइड|थायराइड)/iu, 'Thyroid disorder'],
  [/\b(heart\s*(?:disease|problem|condition|patient)|cardiac|bypass|stent|dil\s*ki\s*bimari)\b|(दिल\s*की\s*बीमारी|हृदय\s*रोग)/iu, 'Heart condition'],
];

function extractPastMedicalHistory(
  text: string,
  lastAskedField?: string
): { items?: string[]; checked: boolean } {
  const found: string[] = [];
  for (const [pattern, label] of KNOWN_CHRONIC_CONDITIONS) {
    if (pattern.test(text) && !found.includes(label)) {
      found.push(label);
    }
  }
  if (found.length > 0) {
    return { items: found, checked: true };
  }

  if (
    /\b(no\s*(?:medical\s*history|chronic\s*conditions?|past\s*history)|koi\s*(?:purani\s*)?bimari\s*nahi(?:\s*hai)?)\b|(कोई\s*(?:पुरानी\s*)?बीमारी\s*नहीं|कोई\s*समस्या\s*नहीं)/iu.test(
      text
    )
  ) {
    return { items: ['None reported'], checked: true };
  }

  if (lastAskedField === 'pastMedicalHistory') {
    if (/^(\s*(no|nope|nah|nahi|nahin|none|nothing|नहीं|कुछ\s*नहीं|कोई\s*नहीं)\s*)$/iu.test(text.trim())) {
      return { items: ['None reported'], checked: true };
    }
    if (!isNoiseOrEmpty(text) && !isUncertainFillerPhrase(text)) {
      return { items: [text.trim()], checked: true };
    }
  }

  return { checked: false };
}

const KNOWN_MEDICATIONS: Array<[RegExp, string]> = [
  [/\b(paracetamol|pcm|crocin|calpol|dolo)\b|(पैरासिटामोल|डोलो|क्रोसीन)/iu, 'Paracetamol'],
  [/\b(ibuprofen|brufen|combiflam)\b|(इबुप्रोफेन)/iu, 'Ibuprofen'],
  [/\b(aspirin|ecosprin)\b|(एस्पिरिन)/iu, 'Aspirin'],
  [/\b(cetirizine|avil|allegra|montair)\b/i, 'Antihistamine'],
  [/\b(azithromycin|amoxicillin|augmentin|antibiotic)\b|(एंटीबायोटिक)/iu, 'Antibiotic'],
  [/\b(pantoprazole|omeprazole|pan[- ]?d|antacid|digene|eno)\b/i, 'Antacid'],
  [/\b(metformin|insulin|glimepiride)\b/i, 'Diabetes medication'],
  [/\b(amlodipine|telmisartan|losartan)\b/i, 'Blood pressure medication'],
  [/\b(inhaler|salbutamol|asthalin)\b/i, 'Inhaler'],
  [/\b(cough\s*syrup|syrup)\b|(कफ\s*सिरप|सिरप)/iu, 'Cough syrup'],
];

function extractMedications(text: string, lastAskedField?: string): string[] | undefined {
  const found: string[] = [];
  for (const [pattern, label] of KNOWN_MEDICATIONS) {
    if (pattern.test(text) && !found.includes(label)) {
      found.push(label);
    }
  }
  if (found.length > 0) return found;

  if (
    /\b(no\s*medications?|no\s*meds?|no\s*medicine|nothing\s*taken|koi\s*dawa(?:i|ee)?\s*nahi(?:\s*li)?|dawa(?:i|ee)?\s*nahi\s*li|kuch\s*nahi\s*li(?:ya)?)\b|(कोई\s*दवाई\s*नहीं|कोई\s*दवा\s*नहीं|कुछ\s*नहीं\s*लिया|दवाई\s*नहीं)/iu.test(
      text
    )
  ) {
    return ['None reported'];
  }

  if (lastAskedField === 'medications') {
    if (
      /^(\s*(no|nope|nah|nahi|nahin|none|nothing|nahi\s*li|nahi\s*liya|नहीं|कुछ\s*नहीं)\s*)$/iu.test(
        text.trim()
      )
    ) {
      return ['None reported'];
    }
    if (/(\byes\b|\btook\b|\btablet\b|\bgoli\b|हाँ|गोली|दवाई\s*ली)/iu.test(text)) {
      return ['Medication taken (unspecified)'];
    }
    if (!isNoiseOrEmpty(text) && !isUncertainFillerPhrase(text)) {
      return [text.trim()];
    }
  }

  return undefined;
}

function extractAllergies(
  text: string,
  lastAskedField?: string
): { items?: string[]; checked: boolean } {
  if (
    /\b(no\s*(?:known\s*)?(?:drug\s*|food\s*)?allerg(?:y|ies)|nkda|koi\s*allergy\s*nahi(?:\s*hai)?|allergy\s*nahi(?:\s*hai)?)\b|(कोई\s*एलर्जी\s*नहीं|एलर्जी\s*नहीं)/iu.test(
      text
    )
  ) {
    return { items: ['No known allergies'], checked: true };
  }

  const explicitMatch = text.match(/\b(?:allergy\s*(?:to|from)|allergic\s*to)\s+([a-zA-Z0-9\s-]{2,40})/i);
  if (explicitMatch && explicitMatch[1]?.trim()) {
    return { items: [explicitMatch[1].trim()], checked: true };
  }

  const knownAllergenPattern =
    /\b(penicillin|amoxicillin|sulfa|aspirin|ibuprofen|nsaid|antibiotic|peanuts?|nuts|dairy|milk|egg|seafood|shellfish|dust|pollen|latex)\b/i;
  if (
    (lastAskedField === 'allergies' || /\b(allergy|allergic)\b|(एलर्जी)/iu.test(text)) &&
    knownAllergenPattern.test(text)
  ) {
    const match = text.match(knownAllergenPattern);
    if (match) {
      return { items: [match[1]], checked: true };
    }
  }

  if (lastAskedField === 'allergies') {
    if (/^(\s*(no|nope|nah|nahi|nahin|none|nothing|नहीं|कुछ\s*नहीं|कोई\s*नहीं)\s*)$/iu.test(text.trim())) {
      return { items: ['No known allergies'], checked: true };
    }
    if (!isNoiseOrEmpty(text) && !isUncertainFillerPhrase(text)) {
      return { items: [text.trim()], checked: true };
    }
  }

  return { checked: false };
}

function detectRedFlags(
  symptoms: string[],
  rawText: string,
  knownSeverity?: string
): { isUrgent: boolean; reason: string } {
  const has = (key: string) => symptoms.includes(key);
  const severity = extractSeverity(rawText) || knownSeverity;
  const isSevere = typeof severity === 'string' && severity.startsWith('severe');

  if (has('chest pain') && (has('sweating') || has('shortness of breath') || has('arm radiation'))) {
    return {
      isUrgent: true,
      reason: 'Chest pain accompanied by sweating, shortness of breath, or arm/jaw radiation.',
    };
  }
  if (has('chest pain') && isSevere) {
    return {
      isUrgent: true,
      reason: 'Severe chest pain reported.',
    };
  }
  if (has('shortness of breath')) {
    return {
      isUrgent: true,
      reason: 'Shortness of breath / difficulty breathing reported.',
    };
  }
  if (has('stroke signs')) {
    return {
      isUrgent: true,
      reason: 'Possible acute neurological warning signs (sudden weakness or slurred speech).',
    };
  }
  if (has('loss of consciousness')) {
    return {
      isUrgent: true,
      reason: 'Loss of consciousness or seizure reported.',
    };
  }

  return { isUrgent: false, reason: '' };
}

function formatChiefComplaint(symptoms: string[], rawFallback: string): string {
  if (symptoms.length === 0) return rawFallback.trim();
  const labels = symptoms.slice(0, 2).map((key) => {
    const found = SYMPTOM_CATALOG.find((s) => s.key === key);
    return found ? found.labelEn : key;
  });
  return labels.join(' and ');
}

function needsLocation(history: Record<string, any>): boolean {
  // If headache is the sole pain symptom, the location is already defined as head
  if (
    Array.isArray(history.symptoms) &&
    history.symptoms.includes('headache') &&
    !history.symptoms.some((s: string) => s !== 'headache' && s !== 'fever' && /pain|ache/i.test(s))
  ) {
    return false;
  }
  const text = `${history.chiefComplaint || ''} ${(history.symptoms || []).join(' ')} ${history.chiefComplaintOriginal || ''}`;
  return /(pain|ache|swelling|dard|sujan|सूजन|दर्द)/i.test(text);
}

function needsCharacter(history: Record<string, any>): boolean {
  // For fever and headache, character is not strictly required before severity
  if (Array.isArray(history.symptoms) && history.symptoms.includes('headache') && history.symptoms.includes('fever')) {
    return false;
  }
  const text = `${history.chiefComplaint || ''} ${(history.symptoms || []).join(' ')} ${history.chiefComplaintOriginal || ''}`;
  return /(cough|khansi|khaansi|खांसी|खाँसी)/i.test(text);
}

// ============================================================
// Summary & Correction Helpers
// ============================================================

export function generateConfirmationSummary(
  structuredHistory: Record<string, any>,
  language: string = 'en'
): string {
  const lang = normalizeLanguage(language);
  const complaint =
    structuredHistory.chiefComplaint ||
    structuredHistory.chiefComplaintOriginal ||
    'health symptoms';
  const duration = structuredHistory.duration || structuredHistory.onset;
  const location = structuredHistory.location;
  const character = structuredHistory.character;
  const severity = structuredHistory.severity;
  const progression = structuredHistory.progression;
  const associated: string[] = Array.isArray(structuredHistory.associatedSymptoms)
    ? structuredHistory.associatedSymptoms.filter(Boolean)
    : [];
  const pmh: string[] = Array.isArray(structuredHistory.pastMedicalHistory)
    ? structuredHistory.pastMedicalHistory.filter(Boolean)
    : [];
  const meds: string[] = Array.isArray(structuredHistory.medications)
    ? structuredHistory.medications.filter(Boolean)
    : [];
  const allergies: string[] = Array.isArray(structuredHistory.allergies)
    ? structuredHistory.allergies.filter(Boolean)
    : [];

  if (lang === 'hi') {
    const parts: string[] = [`मुख्य समस्या: ${complaint}`];
    if (duration) parts.push(`अवधि/शुरुआत: ${duration}`);
    if (location) parts.push(`स्थान: ${location}`);
    if (character) parts.push(`प्रकार: ${character}`);
    if (severity) parts.push(`तीव्रता: ${severity}`);
    if (progression) parts.push(`स्थिति: ${progression}`);
    if (associated.length > 0) parts.push(`अन्य लक्षण: ${associated.join(', ')}`);
    if (pmh.length > 0) parts.push(`पुरानी बीमारियाँ: ${pmh.join(', ')}`);
    if (meds.length > 0) parts.push(`दवाइयाँ: ${meds.join(', ')}`);
    if (allergies.length > 0) parts.push(`एलर्जी: ${allergies.join(', ')}`);
    return parts.join('; ');
  }

  const parts: string[] = [String(complaint)];
  if (duration) parts.push(`started/lasting ${duration}`);
  if (location) parts.push(`location: ${location}`);
  if (character) parts.push(`character: ${character}`);
  if (severity) parts.push(`severity: ${severity}`);
  if (progression) parts.push(`progression: ${progression}`);
  if (associated.length > 0) parts.push(`associated symptoms: ${associated.join(', ')}`);
  if (pmh.length > 0) parts.push(`medical history: ${pmh.join(', ')}`);
  if (meds.length > 0) parts.push(`medications: ${meds.join(', ')}`);
  if (allergies.length > 0) parts.push(`allergies: ${allergies.join(', ')}`);
  return parts.join(', ');
}

export function applyStructuredCorrection(
  structuredHistory: Record<string, any>,
  field: string,
  value: any,
  language: string = 'en'
): Record<string, any> {
  const updated: Record<string, any> = { ...(structuredHistory || {}) };
  if (
    field === 'associatedSymptoms' ||
    field === 'medications' ||
    field === 'symptoms' ||
    field === 'pastMedicalHistory' ||
    field === 'allergies'
  ) {
    updated[field] = Array.isArray(value)
      ? value
      : String(value || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
  } else {
    updated[field] = value;
  }

  if (field === 'onset' && !updated.duration) {
    updated.duration = value;
  } else if (field === 'duration' && !updated.onset) {
    updated.onset = value;
  }

  updated.confirmedByPatient = false;
  updated.confirmationSummary = generateConfirmationSummary(updated, language);
  return updated;
}

function buildFinalSummary(
  structuredHistory: Record<string, any>,
  language: string
): FinalMedicalSummary {
  const lang = normalizeLanguage(language);
  const complaint = String(
    structuredHistory.chiefComplaint || structuredHistory.chiefComplaintOriginal || 'Not specified'
  );
  const associated = Array.isArray(structuredHistory.associatedSymptoms)
    ? structuredHistory.associatedSymptoms.join(', ')
    : '';
  const pmh = Array.isArray(structuredHistory.pastMedicalHistory)
    ? structuredHistory.pastMedicalHistory.join(', ')
    : '';
  const meds = Array.isArray(structuredHistory.medications)
    ? structuredHistory.medications.join(', ')
    : '';
  const allergies = Array.isArray(structuredHistory.allergies)
    ? structuredHistory.allergies.join(', ')
    : '';

  if (lang === 'hi') {
    return {
      title: 'रोगी प्रारंभिक स्वास्थ्य सारांश (Patient Intake Summary)',
      chiefComplaint: complaint,
      language: 'hi',
      sections: [
        { label: 'मुख्य समस्या', value: complaint },
        { label: 'मूल विवरण', value: String(structuredHistory.chiefComplaintOriginal || complaint) },
        { label: 'शुरुआत / अवधि', value: String(structuredHistory.onset || structuredHistory.duration || 'उल्लेख नहीं') },
        { label: 'स्थान', value: String(structuredHistory.location || 'लागू नहीं / उल्लेख नहीं') },
        { label: 'प्रकार (Character)', value: String(structuredHistory.character || 'लागू नहीं / उल्लेख नहीं') },
        { label: 'तीव्रता', value: String(structuredHistory.severity || 'उल्लेख नहीं') },
        { label: 'स्थिति (Progression)', value: String(structuredHistory.progression || 'उल्लेख नहीं') },
        { label: 'अन्य लक्षण', value: associated || 'कोई अन्य लक्षण नहीं' },
        { label: 'पुरानी बीमारियाँ', value: pmh || 'कोई नहीं' },
        { label: 'ली गई दवाइयाँ', value: meds || 'कोई नहीं' },
        { label: 'एलर्जी', value: allergies || 'कोई ज्ञात एलर्जी नहीं' },
      ],
      disclaimer:
        'यह सारांश केवल डॉक्टर की सहायता के लिए है और यह कोई चिकित्सकीय निदान (Medical Diagnosis) नहीं है।',
    };
  }

  return {
    title: 'Patient Clinical Intake Summary',
    chiefComplaint: complaint,
    language: lang,
    sections: [
      { label: 'Chief Complaint', value: complaint },
      { label: 'Patient Original Statement', value: String(structuredHistory.chiefComplaintOriginal || complaint) },
      { label: 'Onset / Duration', value: String(structuredHistory.onset || structuredHistory.duration || 'Not specified') },
      { label: 'Location', value: String(structuredHistory.location || 'Not applicable / Not specified') },
      { label: 'Character', value: String(structuredHistory.character || 'Not applicable / Not specified') },
      { label: 'Severity', value: String(structuredHistory.severity || 'Not specified') },
      { label: 'Progression', value: String(structuredHistory.progression || 'Not specified') },
      { label: 'Associated Symptoms', value: associated || 'None reported' },
      { label: 'Past Medical History', value: pmh || 'None reported' },
      { label: 'Medications', value: meds || 'None reported' },
      { label: 'Allergies', value: allergies || 'No known allergies' },
    ],
    disclaimer:
      'This structured intake summary is for clinician review only and does not constitute a medical diagnosis.',
  };
}

function buildClarificationResponse(params: {
  lang: string;
  styleInfo: { detectedLanguage: string; inputStyle: string };
  questionNumber: number;
  prevState: Record<string, any>;
  reason: string;
  field?: string;
}): GeminiResponse {
  const { lang, styleInfo, questionNumber, prevState, reason } = params;
  const field = params.field || prevState._lastAskedField;
  let options: string[] = [];

  if (field === 'progression') {
    options = pickText(lang, {
      hi: ['बढ़ रहा है (Worsening)', 'कम हो रहा है (Improving)', 'वैसा ही है (Same)', 'कभी-कभी (Sometimes)', 'पता नहीं (Not sure)'],
      hinglish: ['Badh raha hai', 'Kam ho raha hai', 'Ek jaisa hai', 'Kabhi kabhi', 'Pata nahi'],
      en: ['Getting worse', 'Getting better', 'Staying the same', 'Sometimes', 'Not sure / Skip'],
    });
  } else if (field === 'severity') {
    options = pickText(lang, {
      hi: ['हल्का (Mild)', 'मध्यम (Moderate)', 'तेज (Severe)', 'पता नहीं (Not sure)'],
      hinglish: ['Halka (Mild)', 'Medium (Moderate)', 'Bahut tej (Severe)', 'Pata nahi'],
      en: ['Mild', 'Moderate', 'Severe', 'Not sure / Skip'],
    });
  } else if (field === 'character') {
    options = pickText(lang, {
      hi: ['तेज चुभन (Sharp)', 'हल्का/भारीपन (Dull)', 'जलन (Burning)', 'धड़कने जैसा (Throbbing)', 'पता नहीं (Not sure)'],
      hinglish: ['Sharp', 'Dull / heavy', 'Burning (Jalan)', 'Throbbing', 'Pata nahi'],
      en: ['Sharp', 'Dull / aching', 'Burning', 'Throbbing', 'Not sure / Skip'],
    });
  } else if (field === 'onset' || field === 'duration') {
    options = pickText(lang, {
      hi: ['आज सुबह से (Today)', 'कल से (Yesterday)', '2-3 दिन से (2-3 days)', 'एक हफ्ते से अधिक (1+ week)', 'पता नहीं (Not sure)'],
      hinglish: ['Aaj subah se', 'Kal se', '2-3 din se', '1 week se zyada', 'Pata nahi'],
      en: ['Since today', 'Since yesterday', '2-3 days ago', 'More than a week', 'Not sure / Skip'],
    });
  } else if (!prevState.chiefComplaint) {
    options = pickText(lang, {
      hi: ['बुखार (Fever)', 'सिरदर्द (Headache)', 'खांसी (Cough)', 'पेट में दर्द (Stomach pain)'],
      hinglish: ['Bukhar (Fever)', 'Sir dard (Headache)', 'Khansi (Cough)', 'Pet dard (Stomach pain)'],
      en: ['Fever', 'Headache', 'Cough', 'Stomach pain'],
    });
  }

  const counts = { ...(prevState._clarificationCounts || {}) };
  const currentCount = (counts[field || 'general'] || 0) + 1;
  counts[field || 'general'] = currentCount;

  return {
    status: 'continue',
    language: lang,
    detectedLanguage: styleInfo.detectedLanguage,
    inputStyle: styleInfo.inputStyle,
    questionNumber: (questionNumber || 1) + 1,
    assistantMessage: pickText(lang, {
      hi: 'माफ़ कीजिए, मैं आपकी बात ठीक से समझ नहीं पाया। क्या आप इनमें से कोई विकल्प चुन सकते हैं या दोबारा बता सकते हैं?',
      hinglish: 'Maaf kijiye, main aapki baat clearly samajh nahi paaya. Kya aap inme se select kar sakte hain ya dobara clearly bata sakte hain?',
      en: 'I am sorry, I did not catch that clearly. Could you please select one of the options below or repeat in a few words?',
    }),
    options,
    riskLevel: 'normal',
    urgentReason: '',
    reasonForQuestion: reason,
    extractedFromLastAnswer: { clarificationNeeded: true },
    structuredHistory: {
      ...prevState,
      _needsClarification: true,
      _lastAskedField: field || prevState._lastAskedField,
      _clarificationCounts: counts,
    },
  };
}

// ============================================================
// Main Turn Processor
// ============================================================

export function processDeterministicTurn(params: {
  history: Array<{ role: string; message?: string; content?: string }>;
  latestAnswer: string;
  questionNumber: number;
  structuredHistory: Record<string, any>;
  language: string;
  isInitial?: boolean;
  mode?: OperatingMode;
}): GeminiResponse {
  const lang = normalizeLanguage(params.language);
  const answer = (params.latestAnswer || '').trim();
  const prevState: Record<string, any> = { ...(params.structuredHistory || {}) };
  const styleInfo = detectInputStyle(answer, lang);

  // Initial welcome question
  if (params.isInitial || (!answer && !prevState.chiefComplaint && !prevState._lastAskedField)) {
    const assistantMessage = pickText(lang, {
      hi: 'नमस्ते! मेडीकिओस्क में आपका स्वागत है। मैं आपका स्वास्थ्य विवरण दर्ज करने में मदद करूँगा। बताइए, आज आपको क्या स्वास्थ्य समस्या हो रही है?',
      hinglish: 'Namaste! Welcome to MediKiosk. Main aapki health history record karne mein madad karunga. Bataiye, aaj aapko kya health problem ho rahi hai?',
      en: 'Namaste! Welcome to MediKiosk. I will help record your health history for the doctor. What health problem are you experiencing today?',
    });

    const options = pickText(lang, {
      hi: ['बुखार (Fever)', 'सिरदर्द (Headache)', 'खांसी (Cough)', 'पेट में दर्द (Stomach pain)', 'छाती में दर्द (Chest pain)'],
      hinglish: ['Bukhar (Fever)', 'Sir dard (Headache)', 'Khansi (Cough)', 'Pet dard (Stomach pain)', 'Chest pain'],
      en: ['Fever', 'Headache', 'Cough', 'Stomach pain', 'Chest pain'],
    });

    return {
      status: 'continue',
      language: lang,
      detectedLanguage: lang,
      inputStyle: lang === 'hinglish' ? 'hinglish' : 'native',
      questionNumber: 1,
      assistantMessage,
      options,
      riskLevel: 'normal',
      urgentReason: '',
      reasonForQuestion: 'Identify primary chief complaint',
      extractedFromLastAnswer: {},
      structuredHistory: {
        ...prevState,
        confirmedByPatient: Boolean(prevState.confirmedByPatient),
        awaitingConfirmation: false,
        _needsClarification: false,
        _lastAskedField: 'chiefComplaint',
      },
    };
  }

  const lastAskedField: string | undefined = prevState._lastAskedField;

  // Immediate noise / empty / filler safety guard (never guess or infer symptoms)
  if (isNoiseOrEmpty(answer)) {
    return buildClarificationResponse({
      lang,
      styleInfo,
      questionNumber: params.questionNumber,
      prevState,
      reason: 'Empty, short, or filler utterance; clarification requested safely',
    });
  }

  // Handle confirmation phase responses
  if (prevState.awaitingConfirmation) {
    const isConfirm =
      /^(\s*(confirm|yes|yeah|haan|han|ji|ji haan|सही है|हाँ|हां)\b|confirm\s*\(|हाँ,\s*सही)/iu.test(answer);
    const isRepeat =
      /^(\s*(repeat|again|दोहराएं|फिर से)\b|repeat\s*\()/iu.test(answer);
    const isCorrectClick =
      /^(\s*(correct|change|edit|बदलें|गलत)\b|correct\s*\()/iu.test(answer);

    if (isConfirm && !isCorrectClick) {
      const finalized: Record<string, any> = {
        ...prevState,
        confirmedByPatient: true,
        awaitingConfirmation: false,
        _needsClarification: false,
        confirmationSummary:
          prevState.confirmationSummary || generateConfirmationSummary(prevState, lang),
      };
      delete finalized._lastAskedField;

      return {
        status: 'complete',
        language: lang,
        detectedLanguage: styleInfo.detectedLanguage,
        inputStyle: styleInfo.inputStyle,
        questionNumber: params.questionNumber,
        assistantMessage: pickText(lang, {
          hi: 'धन्यवाद! आपकी जानकारी सुरक्षित रूप से दर्ज कर ली गई है। डॉक्टर साहब से मिलने के लिए कृपया प्रतीक्षा करें।',
          hinglish: 'Dhanyavaad! Aapki health details safely record ho gayi hain. Doctor se milne ke liye please thoda intezar kijiye.',
          en: 'Thank you! Your clinical intake summary has been confirmed and recorded for the doctor.',
        }),
        options: [],
        riskLevel: 'normal',
        urgentReason: '',
        reasonForQuestion: 'Patient confirmed read-back summary',
        extractedFromLastAnswer: { confirmedByPatient: true },
        structuredHistory: finalized,
        finalSummary: buildFinalSummary(finalized, lang),
      };
    }

    if (isRepeat) {
      const summaryText =
        prevState.confirmationSummary || generateConfirmationSummary(prevState, lang);
      return {
        status: 'continue',
        language: lang,
        detectedLanguage: styleInfo.detectedLanguage,
        inputStyle: styleInfo.inputStyle,
        questionNumber: params.questionNumber,
        assistantMessage: pickText(lang, {
          hi: `मैं फिर से दोहरा रहा हूँ—आपने बताया कि ${summaryText}। क्या यह जानकारी सही है?`,
          hinglish: `Main phir se repeat kar raha hoon—aapne bataya hai: ${summaryText}. Kya yeh details sahi hain?`,
          en: `Let me repeat that: You mentioned that you have had ${summaryText}. Is that correct?`,
        }),
        options: pickText(lang, {
          hi: ['Confirm (सही है)', 'Correct (बदलें)', 'Repeat (दोहराएं)'],
          hinglish: ['Confirm (Sahi hai)', 'Correct (Badlein)', 'Repeat (Dohrayein)'],
          en: ['Confirm', 'Correct', 'Repeat'],
        }),
        riskLevel: 'normal',
        urgentReason: '',
        reasonForQuestion: 'Repeating confirmation read-back at patient request',
        extractedFromLastAnswer: {},
        structuredHistory: {
          ...prevState,
          _needsClarification: false,
        },
      };
    }

    if (isCorrectClick) {
      return {
        status: 'continue',
        language: lang,
        detectedLanguage: styleInfo.detectedLanguage,
        inputStyle: styleInfo.inputStyle,
        questionNumber: params.questionNumber + 1,
        assistantMessage: pickText(lang, {
          hi: 'कोई बात नहीं। कृपया बताएं कि आप क्या बदलना या जोड़ना चाहते हैं (जैसे कब से है, तीव्रता, या दवाइयाँ)?',
          hinglish: 'Koi baat nahi. Please bataiye aap kya update ya change karna chahte hain (jaise duration, severity, ya dawaiyan)?',
          en: 'No problem. Please tell me what you would like to correct or update (for example, duration, severity, or medications).',
        }),
        options: [],
        riskLevel: 'normal',
        urgentReason: '',
        reasonForQuestion: 'Patient requested correction during confirmation',
        extractedFromLastAnswer: {},
        structuredHistory: {
          ...prevState,
          awaitingConfirmation: true,
          confirmedByPatient: false,
          _needsClarification: false,
          _lastAskedField: 'correction',
        },
      };
    }
    // Otherwise fall through so free-text correction updates structuredHistory and re-confirms
  }

  // Extract entities from current patient utterance
  const newSymptoms = extractSymptoms(answer);
  const { onset: initOnset, duration: initDuration } = extractOnsetAndDuration(answer);
  let onset = initOnset;
  let duration = initDuration;
  let location = extractLocation(answer, lastAskedField);
  let character = extractCharacter(answer, lastAskedField);
  let severity = extractSeverity(answer, lastAskedField);
  let progression = extractProgression(answer, lastAskedField);
  const pmhResult = extractPastMedicalHistory(answer, lastAskedField);
  const medications = extractMedications(answer, lastAskedField);
  const allergyResult = extractAllergies(answer, lastAskedField);

  const isNegativeAssociated =
    lastAskedField === 'associatedSymptoms' &&
    /(no\s*other|none|nothing\s*else|\bno\b|\bnahi\b|कोई\s*और\s*नहीं|और\s*कोई\s*लक्षण\s*नहीं|और\s*कुछ\s*नहीं|नहीं|skip|not sure|don't know|पता नहीं)/iu.test(
      answer
    );

  const extractedAnything = Boolean(
    newSymptoms.length > 0 ||
      onset ||
      duration ||
      location ||
      character ||
      severity ||
      progression ||
      pmhResult.checked ||
      (medications && medications.length > 0) ||
      allergyResult.checked ||
      isNegativeAssociated
  );

  const isSkipOrUnsure =
    isUncertainFillerPhrase(answer) ||
    /^(\s*(skip|pass|next|छोड़ें|आगे बढ़ें|स्किप)\b)/iu.test(answer);

  // Uncertain / unintelligible input safety check
  const expectingSymptom = !prevState.chiefComplaint || lastAskedField === 'chiefComplaint';
  
  if (!extractedAnything) {
    if (isSkipOrUnsure && lastAskedField && lastAskedField !== 'chiefComplaint') {
      // Patient cannot answer or asks to skip this specific question: allow skip and advance gracefully
      if (lastAskedField === 'severity') {
        severity = 'unspecified';
      } else if (lastAskedField === 'character') {
        character = 'unspecified';
      } else if (lastAskedField === 'progression') {
        progression = 'unspecified';
      } else if (lastAskedField === 'location') {
        location = 'unspecified';
      } else if (lastAskedField === 'onset' || lastAskedField === 'duration') {
        onset = 'unspecified';
        duration = 'unspecified';
      }
    } else {
      const fieldKey = lastAskedField || 'general';
      const prevClarifications = prevState._clarificationCounts?.[fieldKey] || 0;

      if (prevClarifications >= 1 && lastAskedField && lastAskedField !== 'chiefComplaint') {
        // Already clarified once: do not trap patient in an endless clarification loop, advance gracefully
        if (lastAskedField === 'severity') severity = 'unspecified';
        else if (lastAskedField === 'character') character = 'unspecified';
        else if (lastAskedField === 'progression') progression = 'unspecified';
        else if (lastAskedField === 'location') location = 'unspecified';
        else if (lastAskedField === 'onset' || lastAskedField === 'duration') {
          onset = 'unspecified';
          duration = 'unspecified';
        }
      } else if (
        (lastAskedField && lastAskedField !== 'chiefComplaint') ||
        isUncertainFillerPhrase(answer) ||
        (expectingSymptom && !hasRecognizableClinicalIntent(answer)) ||
        /^[^a-zA-Z\u0900-\u097F]+$/u.test(answer)
      ) {
        return buildClarificationResponse({
          lang,
          styleInfo,
          questionNumber: params.questionNumber,
          prevState,
          field: lastAskedField || 'general',
          reason: lastAskedField ? `Clarification needed for ${lastAskedField}` : 'Uncertain or unintelligible utterance without recognizable clinical intent',
        });
      }
    }
  }

  const existingSymptoms: string[] = Array.isArray(prevState.symptoms) ? [...prevState.symptoms] : [];
  for (const s of newSymptoms) {
    if (!existingSymptoms.includes(s)) existingSymptoms.push(s);
  }

  const extractedFromLastAnswer: Record<string, any> = {};
  if (newSymptoms.length > 0) extractedFromLastAnswer.symptoms = newSymptoms;
  if (onset) extractedFromLastAnswer.onset = onset;
  if (duration) extractedFromLastAnswer.duration = duration;
  if (location) extractedFromLastAnswer.location = location;
  if (character) extractedFromLastAnswer.character = character;
  if (severity) extractedFromLastAnswer.severity = severity;
  if (progression) extractedFromLastAnswer.progression = progression;
  if (pmhResult.items && pmhResult.items.length > 0) {
    extractedFromLastAnswer.pastMedicalHistory = pmhResult.items;
  }
  if (medications) extractedFromLastAnswer.medications = medications;
  if (allergyResult.items && allergyResult.items.length > 0) {
    extractedFromLastAnswer.allergies = allergyResult.items;
  }

  const updatedHistory: Record<string, any> = {
    ...prevState,
    symptoms: existingSymptoms,
    confirmedByPatient: false,
    awaitingConfirmation: false,
    _needsClarification: false,
  };

  if (!updatedHistory.chiefComplaintOriginal && answer) {
    updatedHistory.chiefComplaintOriginal = answer;
  }

  // Merge Past Medical History cleanly before chiefComplaint check so chronic-only statements are acknowledged
  if (pmhResult.items && pmhResult.items.length > 0) {
    const prevPmh: string[] = Array.isArray(updatedHistory.pastMedicalHistory)
      ? updatedHistory.pastMedicalHistory.filter((x: string) => x !== 'None reported')
      : [];
    const incomingRealPmh = pmhResult.items.filter((x) => x !== 'None reported');
    if (incomingRealPmh.length > 0) {
      updatedHistory.pastMedicalHistory = Array.from(new Set([...prevPmh, ...incomingRealPmh]));
    } else if (prevPmh.length === 0) {
      updatedHistory.pastMedicalHistory = ['None reported'];
    }
  }
  if (pmhResult.checked && lastAskedField === 'pastMedicalHistory') {
    updatedHistory._pastHistoryChecked = true;
  }

  if (!updatedHistory.chiefComplaint) {
    if (existingSymptoms.length > 0) {
      updatedHistory.chiefComplaint = formatChiefComplaint(existingSymptoms, answer);
    } else if (pmhResult.items && pmhResult.items.length > 0) {
      // Patient only stated a chronic condition (e.g., "Mujhe diabetes hai"); ask what symptom brought them in today
    } else if (lastAskedField === 'chiefComplaint' && location && /\b(pain|dard|ache)\b/i.test(answer)) {
      updatedHistory.chiefComplaint = 'Pain';
    } else if (lastAskedField === 'chiefComplaint' && answer && hasRecognizableClinicalIntent(answer)) {
      updatedHistory.chiefComplaint = answer;
    }
  }

  if (onset && !updatedHistory.onset) updatedHistory.onset = onset;
  else if (onset && lastAskedField === 'correction') updatedHistory.onset = onset;

  if (duration && !updatedHistory.duration) updatedHistory.duration = duration;
  else if (duration && lastAskedField === 'correction') updatedHistory.duration = duration;

  if (location) updatedHistory.location = location;
  if (character) updatedHistory.character = character;
  if (severity) updatedHistory.severity = severity;
  if (progression) updatedHistory.progression = progression;

  if (lastAskedField === 'progression' || updatedHistory.progression) {
    updatedHistory._progressionChecked = true;
  }
  if (lastAskedField === 'severity' || updatedHistory.severity) {
    updatedHistory._severityChecked = true;
  }
  if (lastAskedField === 'character' || updatedHistory.character) {
    updatedHistory._characterChecked = true;
  }
  if (lastAskedField === 'location' || updatedHistory.location) {
    updatedHistory._locationChecked = true;
  }
  if (lastAskedField === 'onset' || lastAskedField === 'duration' || updatedHistory.onset || updatedHistory.duration) {
    updatedHistory._onsetChecked = true;
    updatedHistory._durationChecked = true;
  }

  const completedStages = new Set<string>(
    Array.isArray(updatedHistory.completedStages) ? updatedHistory.completedStages : []
  );
  if (updatedHistory.chiefComplaint) completedStages.add('chiefComplaint');
  if (updatedHistory.onset || updatedHistory.duration || updatedHistory._onsetChecked) completedStages.add('onset');
  if (updatedHistory.location || updatedHistory._locationChecked) completedStages.add('location');
  if (updatedHistory.character || updatedHistory._characterChecked) completedStages.add('character');
  if (updatedHistory.severity || updatedHistory._severityChecked) completedStages.add('severity');
  if (updatedHistory.progression || updatedHistory._progressionChecked) completedStages.add('progression');
  if (updatedHistory._associatedSymptomsChecked) completedStages.add('associatedSymptoms');
  if (updatedHistory._medicationsChecked) completedStages.add('medications');
  if (updatedHistory._pastHistoryChecked) completedStages.add('pastMedicalHistory');
  if (updatedHistory._allergiesChecked) completedStages.add('allergies');
  updatedHistory.completedStages = Array.from(completedStages);

  if (medications) {
    updatedHistory.medications = medications;
    updatedHistory._medicationsChecked = true;
  }

  if (allergyResult.items && allergyResult.items.length > 0) {
    const prevAllergies: string[] = Array.isArray(updatedHistory.allergies)
      ? updatedHistory.allergies.filter((x: string) => x !== 'No known allergies')
      : [];
    const incomingRealAllergies = allergyResult.items.filter((x) => x !== 'No known allergies');
    if (incomingRealAllergies.length > 0) {
      updatedHistory.allergies = Array.from(new Set([...prevAllergies, ...incomingRealAllergies]));
    } else if (prevAllergies.length === 0) {
      updatedHistory.allergies = ['No known allergies'];
    }
  }
  if (allergyResult.checked) {
    updatedHistory._allergiesChecked = true;
  }

  // Track associated symptoms cleanly
  const existingAssoc: string[] = Array.isArray(updatedHistory.associatedSymptoms)
    ? [...updatedHistory.associatedSymptoms]
    : [];
  if (existingSymptoms.length > 1) {
    for (const s of existingSymptoms.slice(1)) {
      if (!existingAssoc.includes(s)) existingAssoc.push(s);
    }
  }
  if (lastAskedField === 'associatedSymptoms') {
    updatedHistory._associatedSymptomsChecked = true;
    if (isNegativeAssociated && newSymptoms.length === 0) {
      // Explicitly confirmed no additional symptoms
    } else if (newSymptoms.length > 0) {
      for (const s of newSymptoms) {
        if (!existingAssoc.includes(s)) existingAssoc.push(s);
      }
    }
  }
  updatedHistory.associatedSymptoms = existingAssoc;

  // Immediate Red-Flag Safety Check (never diagnoses)
  const redFlag = detectRedFlags(existingSymptoms, answer, updatedHistory.severity);
  if (redFlag.isUrgent) {
    updatedHistory.redFlags = Array.from(
      new Set([...(Array.isArray(updatedHistory.redFlags) ? updatedHistory.redFlags : []), redFlag.reason])
    );
    return {
      status: 'urgent_stop',
      language: lang,
      detectedLanguage: styleInfo.detectedLanguage,
      inputStyle: styleInfo.inputStyle,
      questionNumber: params.questionNumber,
      assistantMessage: pickText(lang, {
        hi: 'आपके द्वारा बताए गए लक्षणों के आधार पर आपको तुरंत चिकित्सकीय सहायता की आवश्यकता हो सकती है। कृपया घबराएं नहीं—अपने किसी परिजन या अस्पताल कर्मी को बताएं और तुरंत इमरजेंसी (Casualty / Emergency) डेस्क पर जाएं।',
        hinglish: 'Aapke bataye gaye symptoms ke basis par aapko turant medical attention ki zaroorat ho sakti hai. Please ghabrayein nahi—apne kisi family member ya hospital staff ko batayein aur turant Emergency / Casualty desk par jayein.',
        en: 'Based on the symptoms you described, you may need immediate medical attention. Please stay calm, alert a family member or nearby hospital staff member, and go directly to the Emergency / Casualty desk.',
      }),
      options: [],
      riskLevel: 'urgent',
      urgentReason: redFlag.reason,
      reasonForQuestion: 'Immediate emergency red-flag safety escalation (no diagnosis issued)',
      extractedFromLastAnswer,
      structuredHistory: updatedHistory,
    };
  }

  // Ask ONE missing question at a time (skipping irrelevant or already-answered slots)
  const nextQuestionNumber = params.questionNumber + 1;

  if (!updatedHistory.chiefComplaint) {
    updatedHistory._lastAskedField = 'chiefComplaint';
    const pmhList = Array.isArray(updatedHistory.pastMedicalHistory)
      ? updatedHistory.pastMedicalHistory.filter((x: string) => x !== 'None reported').join(', ')
      : '';
    const assistantMessage = pmhList
      ? pickText(lang, {
          hi: `मैंने दर्ज किया है कि आपको ${pmhList} की समस्या है। बताइए, आज मुख्य रूप से किस नए लक्षण या स्वास्थ्य तकलीफ के कारण आप आए हैं?`,
          hinglish: `Maine note kar liya hai ki aapko ${pmhList} ki problem hai. Bataiye, aaj main kis symptom ya takleef ki wajah se doctor ko dikhane aaye hain?`,
          en: `I have noted your history of ${pmhList}. What main symptom or health concern brings you in today?`,
        })
      : pickText(lang, {
          hi: 'नमस्ते! आपका स्वागत है। मैं आपकी परेशानी को समझने के लिए आपसे कुछ सवाल पूछूँगा। आप आराम से अपनी भाषा में बताइए। सबसे पहले बताइए, आज आपको क्या परेशानी हो रही है?',
          hinglish: 'Namaste! Aapka swagat hai. Main aapki pareshani ko samajhne ke liye aapse kuch sawal poochunga. Aap aaram se apni bhasha mein bataiye. Sabse pehle bataiye, aaj aapko kya pareshani ho rahi hai?',
          en: 'Hello! Welcome. I will ask you a few questions to understand your health concern. Please answer comfortably in your own language. First, tell me what is troubling you today?',
        });

    return {
      status: 'continue',
      language: lang,
      detectedLanguage: styleInfo.detectedLanguage,
      inputStyle: styleInfo.inputStyle,
      questionNumber: nextQuestionNumber,
      assistantMessage,
      options: pickText(lang, {
        hi: ['बुखार', 'सिरदर्द', 'खांसी', 'पेट में दर्द'],
        hinglish: ['Bukhar (Fever)', 'Sir dard (Headache)', 'Khansi (Cough)', 'Pet dard (Stomach pain)'],
        en: ['Fever', 'Headache', 'Cough', 'Stomach pain'],
      }),
      riskLevel: 'normal',
      urgentReason: '',
      reasonForQuestion: pmhList ? 'Chronic condition noted; ask presenting symptom' : 'Chief complaint missing',
      extractedFromLastAnswer,
      structuredHistory: updatedHistory,
    };
  }

  // Maximum question limit safety check: prevents any infinite conversation
  if (params.questionNumber >= 12 || nextQuestionNumber >= 12) {
    const confirmationSummary = generateConfirmationSummary(updatedHistory, lang);
    updatedHistory.confirmationSummary = confirmationSummary;
    updatedHistory.awaitingConfirmation = true;
    updatedHistory.confirmedByPatient = false;
    updatedHistory._lastAskedField = 'confirmation';

    return {
      status: 'continue',
      language: lang,
      detectedLanguage: styleInfo.detectedLanguage,
      inputStyle: styleInfo.inputStyle,
      questionNumber: nextQuestionNumber,
      assistantMessage: pickText(lang, {
        hi: `आपने बताया कि आपको ${confirmationSummary}। क्या यह जानकारी सही है?`,
        hinglish: `Aapne bataya ki ${confirmationSummary}. Kya yeh saari details sahi hain?`,
        en: `You mentioned that you have had ${confirmationSummary}. Is that correct?`,
      }),
      options: pickText(lang, {
        hi: ['Confirm (सही है)', 'Correct (बदलें)', 'Repeat (दोहराएं)'],
        hinglish: ['Confirm (Sahi hai)', 'Correct (Badlein)', 'Repeat (Dohrayein)'],
        en: ['Confirm', 'Correct', 'Repeat'],
      }),
      riskLevel: 'normal',
      urgentReason: '',
      reasonForQuestion: 'Maximum interview questions safety threshold reached',
      extractedFromLastAnswer,
      structuredHistory: updatedHistory,
    };
  }

  if (!updatedHistory.onset && !updatedHistory.duration) {
    updatedHistory._lastAskedField = 'onset';
    return {
      status: 'continue',
      language: lang,
      detectedLanguage: styleInfo.detectedLanguage,
      inputStyle: styleInfo.inputStyle,
      questionNumber: nextQuestionNumber,
      assistantMessage: pickText(lang, {
        hi: 'यह परेशानी आपको कब से शुरू हुई है?',
        hinglish: 'Yeh takleef aapko kab se shuru hui hai, ya kitne din se hai?',
        en: 'When did this symptom start, or how long have you had it?',
      }),
      options: pickText(lang, {
        hi: ['आज सुबह से', 'कल से', '2-3 दिन से', 'एक हफ्ते से अधिक'],
        hinglish: ['Aaj subah se', 'Kal se', '2-3 din se', '1 week se zyada'],
        en: ['Since this morning', 'Since yesterday', '2-3 days', 'More than a week'],
      }),
      riskLevel: 'normal',
      urgentReason: '',
      reasonForQuestion: 'Onset and duration missing',
      extractedFromLastAnswer,
      structuredHistory: updatedHistory,
    };
  }

  if (needsLocation(updatedHistory) && !updatedHistory.location && !updatedHistory._locationChecked && !completedStages.has('location')) {
    updatedHistory._lastAskedField = 'location';
    return {
      status: 'continue',
      language: lang,
      detectedLanguage: styleInfo.detectedLanguage,
      inputStyle: styleInfo.inputStyle,
      questionNumber: nextQuestionNumber,
      assistantMessage: pickText(lang, {
        hi: 'यह दर्द या सूजन शरीर के किस हिस्से या किस तरफ (जैसे बाएँ, दाएँ, बीच में, या पूरे हिस्से में) हो रही है?',
        hinglish: 'Yeh dard ya swelling kis jagah ya kis side (jaise left side, right side, ya beech mein) ho rahi hai?',
        en: 'Where exactly is this pain or swelling located (for example, left side, right side, center, or all over)?',
      }),
      options: pickText(lang, {
        hi: ['बाएँ तरफ (Left side)', 'दाएँ तरफ (Right side)', 'बीच में (Center)', 'पूरे हिस्से में (All over)'],
        hinglish: ['Left side', 'Right side', 'Beech mein (Center)', 'Poore hisse mein (All over)'],
        en: ['Left side', 'Right side', 'Center', 'All over'],
      }),
      riskLevel: 'normal',
      urgentReason: '',
      reasonForQuestion: 'Pain/swelling location missing',
      extractedFromLastAnswer,
      structuredHistory: updatedHistory,
    };
  }

  if (needsCharacter(updatedHistory) && !updatedHistory.character && !updatedHistory._characterChecked && !completedStages.has('character')) {
    updatedHistory._lastAskedField = 'character';
    const isCoughOnly =
      existingSymptoms.includes('cough') &&
      !/(pain|ache|headache|dard|दर्द)/i.test(
        `${updatedHistory.chiefComplaint || ''} ${updatedHistory.chiefComplaintOriginal || ''}`
      );

    return {
      status: 'continue',
      language: lang,
      detectedLanguage: styleInfo.detectedLanguage,
      inputStyle: styleInfo.inputStyle,
      questionNumber: nextQuestionNumber,
      assistantMessage: isCoughOnly
        ? pickText(lang, {
            hi: 'क्या आपकी खांसी सूखी है या इसमें बलगम (कफ) आ रहा है?',
            hinglish: 'Kya aapki khansi sookhi (dry) hai ya balgam (phlegm) ke saath aa rahi hai?',
            en: 'Is your cough dry, or is it producing phlegm/mucus?',
          })
        : pickText(lang, {
            hi: 'यह दर्द किस तरह का महसूस हो रहा है—तेज चुभन जैसा, हल्का/भारीपन, जलन, या धड़कने जैसा?',
            hinglish: 'Yeh dard kaisa feel ho raha hai—sharp/chubhne jaisa, dull/bhari, burning (jalan), ya throbbing?',
            en: 'What does the pain feel like—sharp, dull/aching, burning, throbbing, or squeezing?',
          }),
      options: isCoughOnly
        ? pickText(lang, {
            hi: ['सूखी खांसी (Dry)', 'बलगम वाली खांसी (With phlegm)', 'पता नहीं (Not sure)'],
            hinglish: ['Sookhi khansi (Dry)', 'Balgam wali khansi (With phlegm)', 'Pata nahi'],
            en: ['Dry cough', 'Wet cough with phlegm', 'Not sure / Skip'],
          })
        : pickText(lang, {
            hi: ['तेज चुभन (Sharp)', 'हल्का/भारीपन (Dull)', 'जलन (Burning)', 'धड़कने जैसा (Throbbing)', 'पता नहीं / अन्य'],
            hinglish: ['Sharp', 'Dull / heavy', 'Burning (Jalan)', 'Throbbing', 'Other / Pata nahi'],
            en: ['Sharp', 'Dull / aching', 'Burning', 'Throbbing', 'Other / Skip'],
          }),
      riskLevel: 'normal',
      urgentReason: '',
      reasonForQuestion: 'Symptom character missing',
      extractedFromLastAnswer,
      structuredHistory: updatedHistory,
    };
  }

  if (!updatedHistory.severity && !updatedHistory._severityChecked && !completedStages.has('severity')) {
    updatedHistory._lastAskedField = 'severity';
    return {
      status: 'continue',
      language: lang,
      detectedLanguage: styleInfo.detectedLanguage,
      inputStyle: styleInfo.inputStyle,
      questionNumber: nextQuestionNumber,
      assistantMessage: pickText(lang, {
        hi: 'यह तकलीफ अभी कैसी महसूस हो रही है—हल्की, मध्यम या तेज?',
        hinglish: 'Yeh takleef abhi kaisi feel ho rahi hai—halki (mild), medium (moderate), ya bahut tej (severe)?',
        en: 'How severe is this right now—mild, moderate, or severe?',
      }),
      options: pickText(lang, {
        hi: ['हल्का (Mild)', 'मध्यम (Moderate)', 'तेज (Severe)', 'पता नहीं (Not sure)'],
        hinglish: ['Halka (Mild)', 'Medium (Moderate)', 'Bahut tej (Severe)', 'Pata nahi'],
        en: ['Mild', 'Moderate', 'Severe', 'Not sure / Skip'],
      }),
      riskLevel: 'normal',
      urgentReason: '',
      reasonForQuestion: 'Severity missing',
      extractedFromLastAnswer,
      structuredHistory: updatedHistory,
    };
  }

  if (!updatedHistory.progression && !updatedHistory._progressionChecked && !completedStages.has('progression')) {
    updatedHistory._lastAskedField = 'progression';
    return {
      status: 'continue',
      language: lang,
      detectedLanguage: styleInfo.detectedLanguage,
      inputStyle: styleInfo.inputStyle,
      questionNumber: nextQuestionNumber,
      assistantMessage: pickText(lang, {
        hi: 'समय के साथ यह परेशानी बढ़ रही है, कम हो रही है, या वैसी ही है?',
        hinglish: 'Time ke saath yeh problem badh rahi hai, kam ho rahi hai, ya ek jaisi hai?',
        en: 'Over time, is it getting better, getting worse, or staying about the same?',
      }),
      options: pickText(lang, {
        hi: ['बढ़ रहा है (Worsening)', 'कम हो रहा है (Improving)', 'वैसा ही है (Same)', 'कभी-कभी (Sometimes)', 'पता नहीं (Not sure)'],
        hinglish: ['Badh raha hai (Worsening)', 'Kam ho raha hai (Improving)', 'Ek jaisa hai (Same)', 'Kabhi kabhi (Sometimes)', 'Pata nahi (Not sure)'],
        en: ['Getting worse', 'Getting better', 'Staying the same', 'Sometimes (Fluctuating)', 'Not sure / Skip'],
      }),
      riskLevel: 'normal',
      urgentReason: '',
      reasonForQuestion: 'Progression missing',
      extractedFromLastAnswer,
      structuredHistory: updatedHistory,
    };
  }

  if (!updatedHistory._associatedSymptomsChecked && !completedStages.has('associatedSymptoms')) {
    updatedHistory._lastAskedField = 'associatedSymptoms';
    return {
      status: 'continue',
      language: lang,
      detectedLanguage: styleInfo.detectedLanguage,
      inputStyle: styleInfo.inputStyle,
      questionNumber: nextQuestionNumber,
      assistantMessage: pickText(lang, {
        hi: 'क्या इसके साथ कोई अन्य लक्षण भी हैं, जैसे पसीना आना, सांस फूलना, उल्टी, चक्कर आना, या कमजोरी?',
        hinglish: 'Kya iske saath koi aur symptoms bhi hain, jaise pasina, saans phoolna, ulti, chakkar, ya kamzori?',
        en: 'Do you have any other symptoms along with this, such as sweating, shortness of breath, nausea, or dizziness?',
      }),
      options: pickText(lang, {
        hi: ['और कोई लक्षण नहीं', 'कमजोरी / थकान', 'उल्टी या मतली', 'चक्कर आना'],
        hinglish: ['Aur koi symptom nahi', 'Kamzori / fatigue', 'Ulti ya nausea', 'Chakkar aana'],
        en: ['No other symptoms', 'Weakness / fatigue', 'Nausea / vomiting', 'Dizziness'],
      }),
      riskLevel: 'normal',
      urgentReason: '',
      reasonForQuestion: 'Check for associated symptoms',
      extractedFromLastAnswer,
      structuredHistory: updatedHistory,
    };
  }

  if (
    !updatedHistory._medicationsChecked &&
    !completedStages.has('medications') &&
    (!Array.isArray(updatedHistory.medications) || updatedHistory.medications.length === 0)
  ) {
    updatedHistory._lastAskedField = 'medications';
    return {
      status: 'continue',
      language: lang,
      detectedLanguage: styleInfo.detectedLanguage,
      inputStyle: styleInfo.inputStyle,
      questionNumber: nextQuestionNumber,
      assistantMessage: pickText(lang, {
        hi: 'क्या आपने इसके लिए अभी तक कोई दवाई ली है या आप रोज़ कोई दवाई लेते हैं?',
        hinglish: 'Kya aapne iske liye abhi tak koi dawai li hai, ya aap regular koi medicine lete hain?',
        en: 'Have you taken any medications for this so far, or do you take any regular medicines?',
      }),
      options: pickText(lang, {
        hi: ['कोई दवाई नहीं ली', 'पैरासिटामोल (Paracetamol)', 'अन्य दवाई ली है'],
        hinglish: ['Koi dawai nahi li', 'Paracetamol', 'Doosri dawai li hai'],
        en: ['No medications', 'Paracetamol', 'Other medication'],
      }),
      riskLevel: 'normal',
      urgentReason: '',
      reasonForQuestion: 'Current medication history missing',
      extractedFromLastAnswer,
      structuredHistory: updatedHistory,
    };
  }

  // If in demo mode or standard 5-question clinical intake flow, or if question limit is reached, enter confirmation
  const is5QuestionFlowComplete =
    (updatedHistory._medicationsChecked || Boolean(updatedHistory.medications)) ||
    nextQuestionNumber >= 12 ||
    params.questionNumber >= 12;

  if (!is5QuestionFlowComplete) {
    if (
      !updatedHistory._pastHistoryChecked &&
      !completedStages.has('pastMedicalHistory') &&
      (!Array.isArray(updatedHistory.pastMedicalHistory) || updatedHistory.pastMedicalHistory.length === 0)
    ) {
      updatedHistory._lastAskedField = 'pastMedicalHistory';
      return {
        status: 'continue',
        language: lang,
        detectedLanguage: styleInfo.detectedLanguage,
        inputStyle: styleInfo.inputStyle,
        questionNumber: nextQuestionNumber,
        assistantMessage: pickText(lang, {
          hi: 'क्या आपको पहले से कोई पुरानी बीमारी है, जैसे डायबिटीज (शुगर), ब्लड प्रेशर (BP), अस्थमा, थायरॉइड, या दिल की समस्या?',
          hinglish: 'Kya aapko pehle se koi chronic problem hai, jaise Diabetes (sugar), BP, Asthma, Thyroid, ya heart condition?',
          en: 'Do you have any existing medical conditions such as diabetes, high blood pressure (BP), asthma, thyroid disorder, or a heart condition?',
        }),
        options: pickText(lang, {
          hi: ['कोई बीमारी नहीं है', 'डायबिटीज (Sugar)', 'ब्लड प्रेशर (BP)', 'अस्थमा / थायरॉइड'],
          hinglish: ['Koi bimari nahi', 'Diabetes (Sugar)', 'BP', 'Asthma / Thyroid'],
          en: ['None', 'Diabetes', 'High blood pressure (BP)', 'Asthma / Thyroid'],
        }),
        riskLevel: 'normal',
        urgentReason: '',
        reasonForQuestion: 'Past medical history missing',
        extractedFromLastAnswer,
        structuredHistory: updatedHistory,
      };
    }

    if (
      !updatedHistory._allergiesChecked &&
      !completedStages.has('allergies') &&
      (!Array.isArray(updatedHistory.allergies) || updatedHistory.allergies.length === 0)
    ) {
      updatedHistory._lastAskedField = 'allergies';
      return {
        status: 'continue',
        language: lang,
        detectedLanguage: styleInfo.detectedLanguage,
        inputStyle: styleInfo.inputStyle,
        questionNumber: nextQuestionNumber,
        assistantMessage: pickText(lang, {
          hi: 'क्या आपको किसी दवाई या खाने की चीज़ से कोई एलर्जी है?',
          hinglish: 'Kya aapko kisi dawai (medicine) ya khane ki cheez se koi allergy hai?',
          en: 'Do you have any allergies to any medicines or foods?',
        }),
        options: pickText(lang, {
          hi: ['कोई एलर्जी नहीं है', 'दवाई से एलर्जी', 'खाने या धूल से एलर्जी'],
          hinglish: ['Koi allergy nahi hai', 'Medicine allergy', 'Food ya dust allergy'],
          en: ['No allergies', 'Medicine allergy', 'Food / dust allergy'],
        }),
        riskLevel: 'normal',
        urgentReason: '',
        reasonForQuestion: 'Allergy history missing',
        extractedFromLastAnswer,
        structuredHistory: updatedHistory,
      };
    }
  }

  // All core slots captured -> Mandatory read-back confirmation
  const confirmationSummary = generateConfirmationSummary(updatedHistory, lang);
  updatedHistory.confirmationSummary = confirmationSummary;
  updatedHistory.awaitingConfirmation = true;
  updatedHistory.confirmedByPatient = false;
  updatedHistory._lastAskedField = 'confirmation';

  return {
    status: 'continue',
    language: lang,
    detectedLanguage: styleInfo.detectedLanguage,
    inputStyle: styleInfo.inputStyle,
    questionNumber: nextQuestionNumber,
    assistantMessage: pickText(lang, {
      hi: `आपने बताया कि आपको ${confirmationSummary}। क्या यह जानकारी सही है?`,
      hinglish: `Aapne bataya ki ${confirmationSummary}. Kya yeh saari details sahi hain?`,
      en: `You mentioned that you have had ${confirmationSummary}. Is that correct?`,
    }),
    options: pickText(lang, {
      hi: ['Confirm (सही है)', 'Correct (बदलें)', 'Repeat (दोहराएं)'],
      hinglish: ['Confirm (Sahi hai)', 'Correct (Badlein)', 'Repeat (Dohrayein)'],
      en: ['Confirm', 'Correct', 'Repeat'],
    }),
    riskLevel: 'normal',
    urgentReason: '',
    reasonForQuestion: 'Read-back confirmation before completing clinical intake',
    extractedFromLastAnswer,
    structuredHistory: updatedHistory,
  };
}

// ============================================================
// Adapter Class Implementing LanguageUnderstandingProvider
// ============================================================

export class DeterministicClinicalLUAdapter implements LanguageUnderstandingProvider {
  readonly name = 'deterministic_clinical_lu';

  async getStatus(): Promise<ProviderStatus> {
    return {
      name: 'Deterministic Clinical Language Understanding Engine',
      provider: this.name,
      configured: true,
      available: true,
      mode: 'deterministic',
      notes:
        'Rule-based Hindi/English/Hinglish clinical extraction, red-flag safety escalation, and read-back confirmation. IndicBERT/IndicBART are not conversational LLMs and are not used for open-ended dialogue.',
    };
  }

  evaluateConsent(transcript: string, language: string): ConsentEvaluationResult {
    return evaluateConsentUtterance(transcript, language);
  }

  async processTurn(params: {
    history: Array<{ role: string; message?: string; content?: string }>;
    latestAnswer: string;
    questionNumber: number;
    structuredHistory: Record<string, any>;
    language: string;
    isInitial?: boolean;
    mode?: OperatingMode;
  }): Promise<LUResult> {
    const response = processDeterministicTurn(params);
    return {
      success: true,
      provider: this.name,
      response,
      isFallback: false,
    };
  }
}
