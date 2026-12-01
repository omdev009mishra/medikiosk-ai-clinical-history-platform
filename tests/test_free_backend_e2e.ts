import assert from 'node:assert/strict';
import { spawn, ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVER_BUNDLE = path.join(REPO_ROOT, 'dist', 'server.cjs');

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(baseUrl: string, timeoutMs = 12000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // ignore until up
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for server at ${baseUrl}`);
}

function startServerProcess(port: number, dataDir: string, extraEnv: Record<string, string> = {}): ChildProcess {
  const child = spawn(process.execPath, [SERVER_BUNDLE], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'production',
      DATA_DIR: dataDir,
      AI_PROVIDER: 'deterministic',
      DOCTOR_DEFAULT_PIN: '4829',
      ADMIN_DEFAULT_PIN: '7391',
      SESSION_SECRET: 'e2e-verification-session-secret-key',
      ENABLE_S3: 'false',
      REQUIRE_POSTGRES: 'false',
      DATABASE_URL: '',
      GROQ_API_KEY: '',
      GEMINI_API_KEY: '',
      SSL_KEY_PATH: path.join(dataDir, 'no-key.pem'),
      SSL_CERT_PATH: path.join(dataDir, 'no-cert.pem'),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return child;
}

async function stopServerProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  const deadline = Date.now() + 5000;
  while (child.exitCode === null && Date.now() < deadline) {
    await sleep(100);
  }
  if (child.exitCode === null) {
    child.kill('SIGKILL');
  }
}

async function runTests() {
  assert.ok(fs.existsSync(SERVER_BUNDLE), `Missing production server bundle at ${SERVER_BUNDLE}; run npm run build first.`);

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medikiosk-e2e-'));
  const port1 = 39411;
  const baseUrl1 = `http://127.0.0.1:${port1}`;

  console.log(`[E2E] Using temporary DATA_DIR: ${tempDataDir}`);

  let server1: ChildProcess | null = null;
  let server2: ChildProcess | null = null;

  let patientId = '';
  let encounterId = '';
  let emergencyEncounterId = '';
  let patientToken = '';

  try {
    // 1. Start Server Instance #1
    server1 = startServerProcess(port1, tempDataDir);
    let logs1 = '';
    server1.stdout?.on('data', (d) => { logs1 += d.toString(); });
    server1.stderr?.on('data', (d) => { logs1 += d.toString(); });

    try {
      await waitForServer(baseUrl1);
    } catch (err) {
      console.error('[E2E] Server 1 logs on startup failure:\n', logs1);
      throw err;
    }
    console.log('✓ 1. Server started and /api/health responded 200');

    // 2. Website loads (GET /)
    const rootRes = await fetch(`${baseUrl1}/`);
    assert.equal(rootRes.status, 200, 'GET / should return 200');
    const rootHtml = await rootRes.text();
    assert.ok(rootHtml.toLowerCase().includes('<html') || rootHtml.includes('id="root"'), 'GET / should serve HTML app shell');
    console.log('✓ 2. Website SPA shell loads cleanly (HTTP 200 HTML)');

    // 3. Unknown /api/* route returns JSON 404 (not HTML fallback!)
    const missingApiRes = await fetch(`${baseUrl1}/api/does-not-exist`);
    assert.equal(missingApiRes.status, 404, 'Unknown /api route must return 404');
    assert.match(missingApiRes.headers.get('content-type') || '', /application\/json/i, 'Unknown /api route must return JSON');
    const missingApiJson = await missingApiRes.json();
    assert.equal(missingApiJson.success, false);
    console.log('✓ 3. Unknown /api/* endpoint returns JSON 404 instead of HTML fallback');

    // 4. Readiness check (/api/ready) & AI health (/api/health/ai)
    const readyRes = await fetch(`${baseUrl1}/api/ready`);
    assert.equal(readyRes.status, 200);
    const readyJson = await readyRes.json();
    assert.equal(readyJson.ready, true);

    const aiHealthRes = await fetch(`${baseUrl1}/api/health/ai`);
    assert.equal(aiHealthRes.status, 200);
    const aiHealthJson = await aiHealthRes.json();
    assert.equal(aiHealthJson.providers?.deterministic?.available, true);
    assert.equal(aiHealthJson.activeProvider, 'deterministic');
    console.log('✓ 4. /api/ready and /api/health/ai report deterministic fallback availability');

    // 5. Public /api/doctors must mask phone/email and omit PINs
    const doctorsRes = await fetch(`${baseUrl1}/api/doctors`);
    assert.equal(doctorsRes.status, 200);
    const doctorsJson = await doctorsRes.json();
    assert.ok(Array.isArray(doctorsJson.data) && doctorsJson.data.length > 0, 'Default doctors seeded without hardcoded 1234 PIN');
    for (const doc of doctorsJson.data) {
      assert.equal(doc.pin, undefined, 'PIN must never be returned');
      assert.equal(doc.phone, undefined, 'Public /doctors must not leak doctor phone');
      assert.equal(doc.email, undefined, 'Public /doctors must not leak doctor email');
    }
    console.log('✓ 5. Public GET /api/doctors omits PIN, phone, and email');

    // 6. Auth guard before login (401 without token)
    const unauthDoctorRes = await fetch(`${baseUrl1}/api/doctor/encounters`);
    assert.equal(unauthDoctorRes.status, 401, 'Doctor workstation endpoint must reject unauthenticated calls with 401');
    console.log('✓ 6. Protected doctor endpoints reject unauthenticated calls (401)');

    // 7. Patient registration -> returns patient + scoped PATIENT token
    const createPatRes = await fetch(`${baseUrl1}/api/patients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Aarav Test Patient',
        age: 34,
        gender: 'MALE',
        phone: '9876501234',
        preferredLanguage: 'en',
      }),
    });
    assert.equal(createPatRes.status, 200, `Expected 200 on POST /api/patients, got ${createPatRes.status}`);
    const createPatJson = await createPatRes.json();
    assert.equal(createPatJson.success, true);
    patientId = createPatJson.data.id;
    patientToken = createPatJson.token;
    assert.ok(patientId && patientToken, 'POST /api/patients must issue scoped patient session token');
    console.log('✓ 7. Patient registration creates record and issues scoped PATIENT token');

    // 8. Patient token cannot access doctor routes (403)
    const patientOnDoctorRes = await fetch(`${baseUrl1}/api/doctor/encounters`, {
      headers: { Authorization: `Bearer ${patientToken}` },
    });
    assert.equal(patientOnDoctorRes.status, 403, 'Patient token must receive 403 on doctor workstation routes');
    console.log('✓ 8. Scoped PATIENT token is blocked from doctor workstation (403)');

    // 9. Encounter creation, Consent, Interview Start/Respond/Complete, Summary Generation
    const createEncRes = await fetch(`${baseUrl1}/api/encounters`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${patientToken}`,
      },
      body: JSON.stringify({
        patientId,
        mode: 'CLINIC',
        language: 'en',
      }),
    });
    assert.equal(createEncRes.status, 200);
    const createEncJson = await createEncRes.json();
    encounterId = createEncJson.data.id;
    if (createEncJson.token) patientToken = createEncJson.token;
    assert.ok(encounterId);

    const consentRes = await fetch(`${baseUrl1}/api/encounters/${encounterId}/consent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${patientToken}`,
      },
      body: JSON.stringify({ status: 'GRANTED', method: 'AUDIO_GUIDED' }),
    });
    assert.equal(consentRes.status, 200);

    const startIntRes = await fetch(`${baseUrl1}/api/encounters/${encounterId}/interview/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${patientToken}`,
      },
      body: JSON.stringify({ language: 'en' }),
    });
    assert.equal(startIntRes.status, 200);
    const startIntJson = await startIntRes.json();
    assert.ok(startIntJson.data.question?.text || startIntJson.data.nextQuestion);

    const resp1Res = await fetch(`${baseUrl1}/api/encounters/${encounterId}/interview/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${patientToken}`,
      },
      body: JSON.stringify({
        answer: 'I have had mild fever and cough since 2 days ago',
        language: 'en',
      }),
    });
    assert.equal(resp1Res.status, 200);
    const resp1Json = await resp1Res.json();
    assert.equal(resp1Json.success, true);

    const completeIntRes = await fetch(`${baseUrl1}/api/encounters/${encounterId}/interview/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${patientToken}`,
      },
    });
    assert.equal(completeIntRes.status, 200);

    const summaryRes = await fetch(`${baseUrl1}/api/encounters/${encounterId}/summary/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${patientToken}`,
      },
    });
    assert.equal(summaryRes.status, 200);
    const summaryJson = await summaryRes.json();
    assert.equal(summaryJson.success, true);
    assert.ok(summaryJson.data?.sections?.chiefComplaint || summaryJson.data?.id, 'Summary generation returned clinical output');
    console.log('✓ 9. Consent, encounter creation, interview start/respond/complete, and summary generation succeeded');

    // 10. OCR Safety: Document upload must NOT fabricate sample meds/labs when OCR is unavailable
    const docRes = await fetch(`${baseUrl1}/api/encounters/${encounterId}/documents`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${patientToken}`,
      },
      body: JSON.stringify({
        documentType: 'PRESCRIPTION',
        fileName: 'unreadable_rx.jpg',
        mimeType: 'image/jpeg',
        base64Data: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==',
      }),
    });
    assert.equal(docRes.status, 200);
    const docJson = await docRes.json();
    assert.equal(docJson.data.document.processingStatus, 'NEEDS_MANUAL_REVIEW', 'Unreadable OCR must return NEEDS_MANUAL_REVIEW');
    assert.equal(docJson.data.document.extractedEntities.medications.length, 0, 'Must NEVER fabricate medications');
    assert.equal(docJson.data.document.extractedEntities.investigations.length, 0, 'Must NEVER fabricate lab results');
    console.log('✓ 10. Document upload returns NEEDS_MANUAL_REVIEW with zero fabricated medications/labs');

    // 11. Speech transcription endpoint handles missing audio (400) and unavailable STT (503 JSON, no crash)
    const emptySpeechRes = await fetch(`${baseUrl1}/api/speech/transcribe`, { method: 'POST' });
    assert.equal(emptySpeechRes.status, 400);
    const emptySpeechJson = await emptySpeechRes.json();
    assert.equal(emptySpeechJson.success, false);

    const form = new FormData();
    form.append('audio', new Blob([Buffer.from('RIFF....WAVEfmt ')], { type: 'audio/wav' }), 'test.wav');
    form.append('language', 'en');
    const sttRes = await fetch(`${baseUrl1}/api/speech/transcribe`, { method: 'POST', body: form });
    assert.equal(sttRes.status, 503);
    const sttJson = await sttRes.json();
    assert.equal(sttJson.error?.code, 'SPEECH_SERVICE_UNAVAILABLE');
    console.log('✓ 11. Speech transcription returns structured JSON 400/503 without crashing');

    // 12. Emergency Red-Flag Detection during interview
    const emergEncRes = await fetch(`${baseUrl1}/api/encounters`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${patientToken}`,
      },
      body: JSON.stringify({ patientId, mode: 'CLINIC', language: 'en' }),
    });
    assert.equal(emergEncRes.status, 200);
    const emergEncJson = await emergEncRes.json();
    emergencyEncounterId = emergEncJson.data.id;
    const emergToken = emergEncJson.token || patientToken;

    await fetch(`${baseUrl1}/api/encounters/${emergencyEncounterId}/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${emergToken}` },
      body: JSON.stringify({ status: 'GRANTED', method: 'AUDIO_GUIDED' }),
    });
    await fetch(`${baseUrl1}/api/encounters/${emergencyEncounterId}/interview/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${emergToken}` },
      body: JSON.stringify({ language: 'en' }),
    });
    const emergRespRes = await fetch(`${baseUrl1}/api/encounters/${emergencyEncounterId}/interview/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${emergToken}` },
      body: JSON.stringify({
        answer: 'I have severe crushing chest pain radiating to my left arm and sweating',
        language: 'en',
      }),
    });
    assert.equal(emergRespRes.status, 200);
    const emergRespJson = await emergRespRes.json();
    assert.ok(
      emergRespJson.data.emergencyAlert || emergRespJson.data.emergency?.detected || emergRespJson.data.status === 'EMERGENCY_ESCALATION',
      'Emergency red-flag symptoms must trigger escalation'
    );
    console.log('✓ 12. Emergency red-flag symptoms detected and escalated cleanly');

    // 13. Stop Server #1 & Start Server #2 against same DATA_DIR -> verify Persistence across Restart + Doctor Auth & Workstation
    await stopServerProcess(server1);
    server1 = null;

    const port2 = 39412;
    const baseUrl2 = `http://127.0.0.1:${port2}`;
    server2 = startServerProcess(port2, tempDataDir);
    let logs2 = '';
    server2.stdout?.on('data', (d) => { logs2 += d.toString(); });
    server2.stderr?.on('data', (d) => { logs2 += d.toString(); });
    try {
      await waitForServer(baseUrl2);
    } catch (err) {
      console.error('[E2E] Server 2 logs on startup failure:\n', logs2);
      throw err;
    }

    // Doctor login after restart
    const wrongLoginRes = await fetch(`${baseUrl2}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'DOCTOR', doctorId: 'DOC_DR_VERMA', pin: '0000' }),
    });
    assert.equal(wrongLoginRes.status, 401, 'Invalid doctor PIN must be rejected');

    const docLoginRes = await fetch(`${baseUrl2}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'DOCTOR', doctorId: 'DOC_DR_VERMA', pin: '4829' }),
    });
    assert.equal(docLoginRes.status, 200, 'Doctor login with configured PIN should succeed');
    const docLoginJson = await docLoginRes.json();
    const doctorToken = docLoginJson.token;
    assert.ok(doctorToken);

    // Verify both persisted encounters exist after restart
    const queueRes = await fetch(`${baseUrl2}/api/doctor/encounters`, {
      headers: { Authorization: `Bearer ${doctorToken}` },
    });
    assert.equal(queueRes.status, 200);
    const queueJson = await queueRes.json();
    const ids = (queueJson.data || []).map((item: any) => item.id || item.encounter?.id);
    assert.ok(ids.includes(encounterId), 'Routine encounter must survive backend restart');
    assert.ok(ids.includes(emergencyEncounterId), 'Emergency encounter must survive backend restart');

    // Verify encounter detail retrieval in workstation
    const encDetailRes = await fetch(`${baseUrl2}/api/doctor/encounters/${encounterId}`, {
      headers: { Authorization: `Bearer ${doctorToken}` },
    });
    assert.equal(encDetailRes.status, 200);
    const encDetailJson = await encDetailRes.json();
    assert.equal(encDetailJson.data.encounter.id, encounterId);
    assert.equal(encDetailJson.data.patient.id, patientId);
    console.log('✓ 13. Backend restart persistence, doctor PIN authentication, and doctor workstation retrieval succeeded');

    // 14. Security Audit Regressions: Sync auth, unauthenticated encounter minting, standalone AI auth, cross-encounter isolation
    const unauthSyncStatus = await fetch(`${baseUrl2}/api/sync/status`);
    assert.equal(unauthSyncStatus.status, 401, 'Unauthenticated GET /api/sync/status must return 401');

    const unauthSyncIngest = await fetch(`${baseUrl2}/api/sync/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'UPSERT_PATIENT', entityType: 'Patient', entityId: patientId, payload: {} }),
    });
    assert.equal(unauthSyncIngest.status, 401, 'Unauthenticated POST /api/sync/ingest must return 401');

    const unauthEncMint = await fetch(`${baseUrl2}/api/encounters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ patientId, mode: 'GENERAL', language: 'en' }),
    });
    assert.equal(unauthEncMint.status, 401, 'Unauthenticated POST /api/encounters must not mint a PATIENT token');

    const unauthMedicalQ = await fetch(`${baseUrl2}/api/medical/next-question`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isInitial: true, language: 'en' }),
    });
    assert.equal(unauthMedicalQ.status, 401, 'Unauthenticated POST /api/medical/next-question must return 401');

    // Cross-encounter strict binding check: register fresh session for same patient and create new encounter #3,
    // verify encounter #3 token cannot access encounter #1.
    const patReauthRes = await fetch(`${baseUrl2}/api/patients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Aarav Test Patient', age: 34, gender: 'MALE', phone: '9876501234' }),
    });
    const patReauthJson = await patReauthRes.json();
    const enc3Res = await fetch(`${baseUrl2}/api/encounters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${patReauthJson.token}` },
      body: JSON.stringify({ patientId: patReauthJson.data.id, mode: 'GENERAL', language: 'en' }),
    });
    assert.equal(enc3Res.status, 200);
    const enc3Json = await enc3Res.json();
    const crossEncRead = await fetch(`${baseUrl2}/api/encounters/${encounterId}`, {
      headers: { Authorization: `Bearer ${enc3Json.token}` },
    });
    assert.equal(crossEncRead.status, 403, 'Encounter-scoped PATIENT token must be blocked from reading other encounters of same patient');
    console.log('✓ 14. Sync auth, unauthenticated encounter-mint guard, AI auth, and cross-encounter isolation verified');

    // 15. Verify CLOUD / REQUIRE_POSTGRES=true fail-fast behavior without DATABASE_URL
    await stopServerProcess(server2);
    server2 = null;

    const port3 = 39413;
    const serverFailFast = startServerProcess(port3, tempDataDir, {
      REQUIRE_POSTGRES: 'true',
      DEPLOYMENT_MODE: 'CLOUD',
      DATABASE_URL: '',
    });
    const exitCode: number | null = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        serverFailFast.kill('SIGKILL');
        resolve(null);
      }, 6000);
      serverFailFast.on('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    assert.equal(exitCode, 1, `CLOUD / REQUIRE_POSTGRES=true without DATABASE_URL must fail fast with exit code 1 (got ${exitCode})`);
    console.log(`✓ 15. Fail-fast verified when REQUIRE_POSTGRES=true without DATABASE_URL (exit=${exitCode})`);

    // 16. Verify missing SESSION_SECRET in production/CLOUD fails fast
    const port4 = 39414;
    const serverNoSecret = startServerProcess(port4, tempDataDir, {
      SESSION_SECRET: '',
      JWT_SECRET: '',
    });
    const noSecretExitCode: number | null = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        serverNoSecret.kill('SIGKILL');
        resolve(null);
      }, 6000);
      serverNoSecret.on('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    assert.notEqual(noSecretExitCode, 0, 'Production startup without SESSION_SECRET/JWT_SECRET must fail fast');
    assert.notEqual(noSecretExitCode, null, 'Production startup without SESSION_SECRET/JWT_SECRET must exit immediately without hanging');
    console.log(`✓ 16. Fail-fast verified when SESSION_SECRET is missing in production (exit=${noSecretExitCode})`);

    console.log('\nALL 16 END-TO-END CHECKS PASSED!');
  } finally {
    if (server1) await stopServerProcess(server1);
    if (server2) await stopServerProcess(server2);
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('[E2E] FAILED:', err);
  process.exit(1);
});
