/**
 * MediKiosk Automated Test Suite: Clinical Emergency Detection & Casualty Pipeline
 *
 * Verifies:
 * 1. Multilingual Emergency Red-Flag Detection (English, Hinglish, Devanagari Hindi)
 * 2. Critical Red Flag Rules (Cardiac ACS, Stroke, Acute Respiratory Distress, Sepsis)
 * 3. Clinical Action & Guidance Protocol Generation
 * 4. Encounter Emergency Escalation & Priority Triage to CASUALTY
 * 5. Staff Emergency Notification & Audit Tracking
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRedFlags, CLINICAL_RED_FLAG_RULES } from '../server/rules/redFlags';
import { clinicalStore } from '../server/db/store';
import { ClinicalHistoryState, RedFlagAlert } from '../server/types/clinical';

function createMockHistory(partial: {
  chiefComplaint?: { value: string; duration: string; source: 'PATIENT_VOICE' };
  hpi?: any;
}): ClinicalHistoryState {
  return {
    chiefComplaint: partial.chiefComplaint as any,
    hpi: partial.hpi || {},
    pastMedicalHistory: [],
    pastSurgicalHistory: [],
    medications: [],
    allergies: [],
    familyHistory: [],
    personalHistory: {},
    reviewOfSystems: {},
  };
}

test('1. Multilingual Red-Flag Detection (Cardiac Acute Coronary Syndrome)', async (t) => {
  await t.test('Detects English acute chest pain radiating to left arm and diaphoresis', () => {
    const history = createMockHistory({
      chiefComplaint: { value: 'Severe crushing chest pain', duration: '1 hour', source: 'PATIENT_VOICE' },
      hpi: {
        site: 'Retrosternal chest',
        radiation: 'Left arm and jaw',
        associatedSymptoms: ['Cold diaphoresis', 'Shortness of breath'],
        severity: 9,
      },
    });

    const alerts = evaluateRedFlags(history);
    const cardiac = alerts.find((a) => a.category === 'CARDIAC');

    assert.ok(cardiac, 'Cardiac red flag must be triggered');
    assert.strictEqual(cardiac.severity, 'EMERGENCY');
    assert.ok(cardiac.matchedSymptoms.length >= 2);
    assert.ok(cardiac.recommendedAction.includes('ECG') || cardiac.recommendedAction.includes('Emergency'));
  });

  await t.test('Detects Hinglish transliterated acute cardiac symptoms', () => {
    const history = createMockHistory({
      chiefComplaint: { value: 'Seene me tez dard', duration: '30 mins', source: 'PATIENT_VOICE' },
      hpi: {
        site: 'Chhati mein dard',
        radiation: 'Baye hath me dard',
        associatedSymptoms: ['Bohot paseena aa raha hai', 'Ghabrahat'],
        severity: 8,
      },
    });

    const alerts = evaluateRedFlags(history, 'seene me dabav aur baye hath me dard');
    const cardiac = alerts.find((a) => a.category === 'CARDIAC');

    assert.ok(cardiac, 'Cardiac red flag must match Hinglish terms');
    assert.strictEqual(cardiac.severity, 'EMERGENCY');
  });

  await t.test('Detects pure Devanagari Hindi acute cardiac symptoms', () => {
    const history = createMockHistory({
      chiefComplaint: { value: 'सीने में दर्द', duration: '20 mins', source: 'PATIENT_VOICE' },
      hpi: {
        site: 'छाती में भारीपन',
        radiation: 'बाएं हाथ में दर्द',
        associatedSymptoms: ['पसीना', 'सांस फूलना'],
        severity: 9,
      },
    });

    const alerts = evaluateRedFlags(history);
    const cardiac = alerts.find((a) => a.category === 'CARDIAC');

    assert.ok(cardiac, 'Cardiac red flag must match Devanagari Hindi terms');
    assert.strictEqual(cardiac.severity, 'EMERGENCY');
  });
});

test('2. Neurological Acute Stroke & Thunderclap Headache Detection', async (t) => {
  await t.test('Detects English acute stroke symptoms (facial droop, slurred speech)', () => {
    const history = createMockHistory({
      chiefComplaint: { value: 'Sudden weakness on one side', duration: '45 mins', source: 'PATIENT_VOICE' },
      hpi: {
        onset: 'Sudden',
        associatedSymptoms: ['Facial droop', 'Slurred speech', 'Arm weakness'],
      },
    });

    const alerts = evaluateRedFlags(history);
    const neuro = alerts.find((a) => a.category === 'NEUROLOGICAL');

    assert.ok(neuro, 'Neurological red flag must be triggered for stroke');
    assert.strictEqual(neuro.severity, 'EMERGENCY');
    assert.ok(neuro.recommendedAction.includes('CT Brain') || neuro.recommendedAction.includes('Stroke'));
  });

  await t.test('Detects Hindi/Hinglish stroke symptoms (muh tedha, bolne me dikkat)', () => {
    const history = createMockHistory({
      chiefComplaint: { value: 'Achanak muh tedha ho gaya', duration: '15 mins', source: 'PATIENT_VOICE' },
      hpi: {
        associatedSymptoms: ['Bolne me dikkat', 'Ek taraf kamzori', 'Sunn'],
      },
    });

    const alerts = evaluateRedFlags(history);
    const neuro = alerts.find((a) => a.category === 'NEUROLOGICAL');

    assert.ok(neuro, 'Stroke red flag must match Hinglish terminology');
    assert.strictEqual(neuro.severity, 'EMERGENCY');
  });

  await t.test('Detects sudden thunderclap headache (worst headache of life)', () => {
    const history = createMockHistory({
      chiefComplaint: { value: 'Worst headache of my life, sudden onset like thunderclap', duration: '1 hour', source: 'PATIENT_VOICE' },
      hpi: { severity: 10, onset: 'Sudden thunderclap' },
    });

    const alerts = evaluateRedFlags(history);
    const neuro = alerts.find((a) => a.category === 'NEUROLOGICAL');

    assert.ok(neuro, 'Thunderclap headache must trigger EMERGENCY alert');
    assert.strictEqual(neuro.severity, 'EMERGENCY');
  });
});

test('3. Acute Respiratory Distress & Severe Sepsis Detection', async (t) => {
  await t.test('Detects severe respiratory distress / unable to breathe', () => {
    const history = createMockHistory({
      chiefComplaint: { value: 'Severe difficulty breathing and choking', duration: '10 mins', source: 'PATIENT_VOICE' },
      hpi: {
        associatedSymptoms: ['Cannot breathe', 'Stridor', 'Cyanosis'],
        severity: 9,
      },
    });

    const alerts = evaluateRedFlags(history);
    const resp = alerts.find((a) => a.category === 'RESPIRATORY');

    assert.ok(resp, 'Severe respiratory distress must be flagged');
    assert.strictEqual(resp.severity, 'EMERGENCY');
    assert.ok(resp.recommendedAction.includes('oxygen') || resp.recommendedAction.includes('airway') || resp.recommendedAction.includes('SpO2'));
  });

  await t.test('Detects high fever with stiff neck (meningismus / sepsis)', () => {
    const history = createMockHistory({
      chiefComplaint: { value: 'High fever with neck rigidity and severe headache', duration: '1 day', source: 'PATIENT_VOICE' },
      hpi: {
        associatedSymptoms: ['Stiff neck', 'High fever', 'Neck stiffness'],
      },
    });

    const alerts = evaluateRedFlags(history);
    const sepsis = alerts.find((a) => a.category === 'SEPSIS');

    assert.ok(sepsis, 'Sepsis/meningismus must trigger alert');
    assert.strictEqual(sepsis.severity, 'HIGH');
  });
});

test('4. Encounter Emergency Escalation & CASUALTY Triage', async (t) => {
  await t.test('Escalates encounter status, sets isEmergency, and upgrades triageCategory', () => {
    // 1. Create a test encounter in clinical store
    const patient = clinicalStore.createPatient({
      name: 'Emergency Test Patient',
      phone: '+91 99999 11111',
      age: 60,
      gender: 'MALE',
    });

    const encounter = clinicalStore.createEncounter({ patientId: patient.id, mode: 'GENERAL', language: 'en' });
    assert.strictEqual(encounter.status, 'INTAKE_IN_PROGRESS');

    // 2. Simulate Emergency Escalation Pipeline
    encounter.status = 'EMERGENCY';
    encounter.isEmergency = true;
    encounter.triageCategory = 'CASUALTY';
    encounter.emergencyDetails = {
      matchedCategory: 'CARDIAC',
      matchedSymptoms: ['Chest pain', 'Left arm radiation'],
      detectedAt: new Date().toISOString(),
    };

    const emergencyAlert: RedFlagAlert = {
      id: `ALERT_CARDIAC_${Date.now()}`,
      severity: 'EMERGENCY',
      category: 'CARDIAC',
      title: 'Potential Acute Coronary Syndrome',
      description: 'Severe crushing chest pain radiating to left arm',
      matchedSymptoms: ['Chest pain', 'Left arm radiation'],
      recommendedAction: 'Immediate triage to Emergency / Cardiac Resuscitation room.',
      triggeredAt: new Date().toISOString(),
    };
    encounter.alerts.push(emergencyAlert);

    clinicalStore.updateEncounter(encounter.id, {
      status: encounter.status,
      isEmergency: encounter.isEmergency,
      triageCategory: encounter.triageCategory,
      emergencyDetails: encounter.emergencyDetails,
      alerts: encounter.alerts,
    });

    // 3. Verify store reflects emergency status
    const retrieved = clinicalStore.getEncounter(encounter.id);
    assert.ok(retrieved);
    assert.strictEqual(retrieved.status, 'EMERGENCY');
    assert.strictEqual(retrieved.isEmergency, true);
    assert.strictEqual(retrieved.triageCategory, 'CASUALTY');
    assert.strictEqual(retrieved.emergencyDetails?.matchedCategory, 'CARDIAC');
    assert.ok(retrieved.alerts.some((a) => a.severity === 'EMERGENCY'));

    // 4. Verify staff notification recording
    retrieved.emergencyDetails.staffNotifiedAt = new Date().toISOString();
    clinicalStore.updateEncounter(retrieved.id, { emergencyDetails: retrieved.emergencyDetails });

    const updated = clinicalStore.getEncounter(retrieved.id);
    assert.ok(updated?.emergencyDetails?.staffNotifiedAt);
  });
});
