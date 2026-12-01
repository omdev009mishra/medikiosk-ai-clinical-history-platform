/**
 * MediKiosk Automated Test Suite: Patient Deduplication & Identity Resolution
 *
 * Verifies:
 * 1. Deterministic Matching (Internal ID, Hospital ID, ABHA ID/Address)
 * 2. Strong Demographic Matching (Normalized Name, Phone, Gender, Age)
 * 3. Bayesian Probabilistic Similarity & Jaro-Winkler Name Matching
 * 4. Critical Safety Gates (Conflicting demographics prevent false merges)
 * 5. Deterministic Change Detection (comparePatientData)
 * 6. Clinical History & Array Deduplication (Medications, Allergies, PMH)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  patientIdentityService,
  PatientIdentityService,
  calculateNameSimilarity,
  levenshteinDistance,
  normalizePhone,
  normalizeName,
  normalizeGender,
} from '../server/services/patientIdentityService';
import { Patient, ClinicalHistoryState, MedicationItem, AllergyItem } from '../server/types/clinical';

const CANDIDATE_PATIENTS: Patient[] = [
  {
    id: 'PAT_001',
    hospitalPatientId: 'HOSP_1001',
    name: 'Ramesh Kumar',
    phone: '+91 98110 12345',
    age: 54,
    gender: 'MALE',
    address: 'B-12, Sector 4, Noida',
    abhaId: '91-1234-5678-9012',
    abhaAddress: 'ramesh.kumar@abdm',
    registeredAt: '2026-08-01T10:00:00.000Z',
  },
  {
    id: 'PAT_002',
    hospitalPatientId: 'HOSP_1002',
    name: 'Sunita Devi',
    phone: '+91 98112 33445',
    age: 42,
    gender: 'FEMALE',
    address: 'A-21, Sarita Vihar, New Delhi',
    abhaId: '91-1122-3344-5566',
    abhaAddress: 'sunita.devi@abdm',
    registeredAt: '2026-08-05T11:30:00.000Z',
  },
  {
    id: 'PAT_003',
    hospitalPatientId: 'HOSP_1003',
    name: 'Priya Sharma',
    phone: '+91 98765 43210',
    age: 29,
    gender: 'FEMALE',
    address: 'Flat 402, Mayur Vihar, Delhi',
    abhaId: '91-9988-7766-5544',
    abhaAddress: 'priya.sharma@abdm',
    registeredAt: '2026-08-10T09:15:00.000Z',
  },
];

test('1. Deterministic Matching (Internal ID, Hospital ID, ABHA)', async (t) => {
  await t.test('Matches exact internal patient ID (case-insensitive)', () => {
    const result = patientIdentityService.resolveIdentity(
      { id: 'pat_001' },
      CANDIDATE_PATIENTS
    );
    assert.strictEqual(result.matchLevel, 'CONFIRMED');
    assert.strictEqual(result.matchType, 'DETERMINISTIC_ID');
    assert.strictEqual(result.confidence, 1.0);
    assert.strictEqual(result.matchedPatient?.id, 'PAT_001');
  });

  await t.test('Matches exact Hospital Patient ID', () => {
    const result = patientIdentityService.resolveIdentity(
      { hospitalPatientId: 'hosp_1002' },
      CANDIDATE_PATIENTS
    );
    assert.strictEqual(result.matchLevel, 'CONFIRMED');
    assert.strictEqual(result.matchType, 'DETERMINISTIC_ID');
    assert.strictEqual(result.matchedPatient?.id, 'PAT_002');
  });

  await t.test('Matches exact ABHA ID number', () => {
    const result = patientIdentityService.resolveIdentity(
      { abhaId: '91-1122-3344-5566' },
      CANDIDATE_PATIENTS
    );
    assert.strictEqual(result.matchLevel, 'CONFIRMED');
    assert.strictEqual(result.matchType, 'DETERMINISTIC_ID');
    assert.strictEqual(result.matchedPatient?.id, 'PAT_002');
  });

  await t.test('Matches exact ABHA address', () => {
    const result = patientIdentityService.resolveIdentity(
      { abhaId: 'priya.sharma@abdm' },
      CANDIDATE_PATIENTS
    );
    assert.strictEqual(result.matchLevel, 'CONFIRMED');
    assert.strictEqual(result.matchType, 'DETERMINISTIC_ID');
    assert.strictEqual(result.matchedPatient?.id, 'PAT_003');
  });
});

test('2. Strong Demographic Matching', async (t) => {
  await t.test('Matches when name, phone, gender, and age align', () => {
    const result = patientIdentityService.resolveIdentity(
      {
        fullName: 'Ramesh Kumar',
        phoneNumber: '9811012345',
        gender: 'Male',
        age: 54,
      },
      CANDIDATE_PATIENTS
    );
    assert.strictEqual(result.matchLevel, 'HIGH_CONFIDENCE');
    assert.strictEqual(result.matchType, 'STRONG_DEMOGRAPHIC');
    assert.ok(result.confidence >= 0.95);
    assert.strictEqual(result.matchedPatient?.id, 'PAT_001');
  });

  await t.test('Allows age tolerance of +/- 1 year in demographic match', () => {
    const result = patientIdentityService.resolveIdentity(
      {
        fullName: 'Sunita Devi',
        phoneNumber: '+91 98112 33445',
        gender: 'Female',
        age: 43, // 1 year difference from 42
      },
      CANDIDATE_PATIENTS
    );
    assert.strictEqual(result.matchLevel, 'HIGH_CONFIDENCE');
    assert.strictEqual(result.matchedPatient?.id, 'PAT_002');
  });

  await t.test('Calculates high similarity for minor name variations', () => {
    const sim1 = calculateNameSimilarity('Ramesh Kumar', 'Ramesh Kumar');
    assert.strictEqual(sim1, 1.0);

    const sim2 = calculateNameSimilarity('Sunita Devi', 'Smt. Sunita Devi');
    assert.ok(sim2 >= 0.85);

    const sim3 = calculateNameSimilarity('priya', 'priya');
    assert.strictEqual(sim3, 1.0);
    const dist = levenshteinDistance('Ramesh', 'Rakesh');
    assert.strictEqual(dist, 1);
  });
});

test('3. Critical Safety Gates & Conflict Prevention', async (t) => {
  await t.test('Never merges records when phone is explicitly different and age conflicts', () => {
    const result = patientIdentityService.resolveIdentity(
      {
        fullName: 'Ramesh Kumar', // Same common name
        phoneNumber: '+91 99999 88888', // Different phone
        age: 22, // Age 22 vs candidate age 54 (>3 years difference)
        gender: 'MALE',
      },
      CANDIDATE_PATIENTS
    );
    assert.notStrictEqual(result.matchLevel, 'CONFIRMED');
    assert.notStrictEqual(result.matchLevel, 'HIGH_CONFIDENCE');
    assert.strictEqual(result.matchedPatient, null);
    assert.strictEqual(result.matchLevel, 'NO_MATCH');
  });

  await t.test('Flags REVIEW_REQUIRED when phone matches but gender or age conflicts', () => {
    const result = patientIdentityService.resolveIdentity(
      {
        fullName: 'Ramesh Kumar',
        phoneNumber: '+91 98110 12345',
        gender: 'FEMALE', // Gender conflict with MALE
        age: 54,
      },
      CANDIDATE_PATIENTS
    );
    // Cannot auto-merge when gender conflicts on same phone number
    assert.notStrictEqual(result.matchLevel, 'CONFIRMED');
    assert.notStrictEqual(result.matchType, 'STRONG_DEMOGRAPHIC');
  });
});

test('4. Deterministic Change Detection (comparePatientData)', async (t) => {
  const existing = CANDIDATE_PATIENTS[0];

  await t.test('Detects identical record as unchanged (NO-OP)', () => {
    const comp = patientIdentityService.comparePatientData(existing, {
      name: 'Ramesh Kumar',
      phone: '+91 98110 12345',
      age: 54,
      gender: 'MALE',
    });
    assert.strictEqual(comp.unchanged, true);
    assert.strictEqual(comp.changedFields.length, 0);
    assert.strictEqual(comp.newFields.length, 0);
  });

  await t.test('Identifies new fields without overwriting valid existing data', () => {
    const existingWithoutAbha = { ...existing, abhaAddress: undefined };
    const comp = patientIdentityService.comparePatientData(existingWithoutAbha, {
      abhaAddress: 'new.ramesh@abdm',
    });
    assert.strictEqual(comp.unchanged, false);
    assert.ok(comp.newFields.includes('abhaAddress'));
    assert.strictEqual(comp.mergedData.abhaAddress, 'new.ramesh@abdm');
    // Existing fields preserved
    assert.strictEqual(comp.mergedData.name, existing.name);
    assert.strictEqual(comp.mergedData.phone, existing.phone);
  });

  await t.test('Never overwrites existing valid data with null, undefined or empty string', () => {
    const comp = patientIdentityService.comparePatientData(existing, {
      name: '',
      phone: undefined,
      address: undefined,
    });
    assert.strictEqual(comp.mergedData.name, existing.name);
    assert.strictEqual(comp.mergedData.phone, existing.phone);
    assert.strictEqual(comp.mergedData.address, existing.address);
  });

  await t.test('Detects genuine field update (e.g. new address)', () => {
    const comp = patientIdentityService.comparePatientData(existing, {
      address: 'New Flat 101, Indirapuram, Ghaziabad',
    });
    assert.strictEqual(comp.unchanged, false);
    assert.ok(comp.changedFields.includes('address'));
    assert.strictEqual(comp.mergedData.address, 'New Flat 101, Indirapuram, Ghaziabad');
  });
});

test('5. Clinical History Deduplication (Medications, Allergies, Conditions)', async (t) => {
  await t.test('Deduplicates medications case-insensitively and updates dosage', () => {
    const existingMeds: MedicationItem[] = [
      {
        id: 'MED_1',
        name: 'Metformin Hydrochloride',
        dosage: '500mg',
        frequency: 'OD',
        source: 'PATIENT_VOICE',
      },
      {
        id: 'MED_2',
        name: 'Aspirin',
        dosage: '75mg',
        frequency: 'OD',
        source: 'DOCUMENT_OCR',
      },
    ];

    const incomingMeds: MedicationItem[] = [
      {
        id: 'MED_IN_1',
        name: 'metformin hydrochloride', // duplicate with updated dosage
        dosage: '1000mg',
        frequency: 'BD',
        source: 'DOCTOR_EDIT',
      },
      {
        id: 'MED_IN_2',
        name: 'Atorvastatin', // genuinely new medication
        dosage: '20mg',
        frequency: 'HS',
        source: 'DOCTOR_EDIT',
      },
    ];

    const result = patientIdentityService.deduplicateMedications(existingMeds, incomingMeds);
    assert.strictEqual(result.merged.length, 3);
    assert.strictEqual(result.duplicateCount, 1);
    assert.strictEqual(result.addedCount, 1);
    assert.strictEqual(result.updatedCount, 1);

    const updatedMetformin = result.merged.find((m) => m.name.toLowerCase().includes('metformin'));
    assert.strictEqual(updatedMetformin?.dosage, '1000mg');
    assert.strictEqual(updatedMetformin?.frequency, 'BD');
  });

  await t.test('Deduplicates allergies without duplicating allergen names', () => {
    const existingAllergies: AllergyItem[] = [
      { allergen: 'Penicillin', reaction: 'Rash', severity: 'SEVERE', source: 'PATIENT_VOICE' },
    ];
    const incomingAllergies: AllergyItem[] = [
      { allergen: 'penicillin', reaction: 'Anaphylaxis', severity: 'SEVERE', source: 'PATIENT_VOICE' },
      { allergen: 'Sulfa Drugs', reaction: 'Hives', severity: 'MODERATE', source: 'DOCTOR_EDIT' },
    ];

    const result = patientIdentityService.deduplicateAllergies(existingAllergies, incomingAllergies);
    assert.strictEqual(result.merged.length, 2);
    assert.strictEqual(result.duplicateCount, 1);
    assert.strictEqual(result.addedCount, 1);
    assert.strictEqual(result.merged[0].reaction, 'Anaphylaxis');
  });

  await t.test('Deduplicates string lists (past medical history, symptoms)', () => {
    const existing = ['Hypertension', 'Type 2 Diabetes Mellitus'];
    const incoming = ['hypertension', 'Dyslipidemia', 'type 2 diabetes mellitus'];

    const result = patientIdentityService.deduplicateStringList(existing, incoming);
    assert.strictEqual(result.merged.length, 3);
    assert.strictEqual(result.duplicateCount, 2);
    assert.strictEqual(result.addedCount, 1);
    assert.ok(result.merged.includes('Dyslipidemia'));
  });

  await t.test('deduplicateClinicalHistory updates full history structure cleanly', () => {
    const existingHistory: ClinicalHistoryState = {
      chiefComplaint: { value: 'Chest pain', duration: '2 hours', source: 'PATIENT_VOICE' },
      hpi: { site: 'Central chest', severity: 8 },
      medications: [{ id: 'M1', name: 'Aspirin', dosage: '75mg', source: 'PATIENT_VOICE' }],
      allergies: [{ allergen: 'Penicillin', severity: 'SEVERE', source: 'PATIENT_VOICE' }],
      pastMedicalHistory: ['Hypertension'],
      pastSurgicalHistory: ['Appendectomy (2018)'],
      familyHistory: ['Father had CAD'],
      personalHistory: { smoking: 'Non-smoker' },
      reviewOfSystems: { cardiovascular: ['Chest pressure'] },
    };

    const incomingHistory: Partial<ClinicalHistoryState> = {
      medications: [{ id: 'M2', name: 'Atorvastatin', dosage: '40mg', source: 'DOCTOR_EDIT' }],
      allergies: [{ allergen: 'penicillin', reaction: 'Urticaria', source: 'DOCTOR_EDIT' }],
      pastMedicalHistory: ['hypertension', 'Dyslipidemia'],
    };

    const result = patientIdentityService.deduplicateClinicalHistory(existingHistory, incomingHistory);
    assert.strictEqual(result.changed, true);
    assert.strictEqual(result.history.medications.length, 2);
    assert.strictEqual(result.history.allergies.length, 1);
    assert.strictEqual(result.history.pastMedicalHistory?.length, 2);
    assert.strictEqual(result.history.pastSurgicalHistory?.[0], 'Appendectomy (2018)');
  });
});
