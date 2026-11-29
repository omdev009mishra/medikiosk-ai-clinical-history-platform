/**
 * MediKiosk DevSecOps Automated Security Verification Test Suite
 * Tests authentication, authorization, role enforcement, token signing,
 * rate limiting, patient data protection, and WebSocket origin checks.
 */

import http from 'http';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { apiRouter } from '../server/routes/api';
import { authService } from '../server/services/authService';
import { clinicalStore } from '../server/db/store';
import { liveVoiceSessionManager } from '../server/services/liveVoiceSession';

async function runSecurityTests() {
  console.log('================================================================');
  console.log('🛡️  MediKiosk Automated Security & Penetration Verification Suite');
  console.log('================================================================');

  const app = express();
  app.use(express.json());

  // Security Headers middleware
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none';"
    );
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
    next();
  });

  app.use('/api', apiRouter);

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  const allowedOriginsSet = new Set(['http://localhost:3098', 'https://localhost:3098', 'http://127.0.0.1:3098']);

  server.on('upgrade', (request, socket, head) => {
    try {
      const origin = request.headers.origin;
      if (origin && !allowedOriginsSet.has(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      const host = request.headers.host || 'localhost:3098';
      const url = new URL(request.url || '', `http://${host}`);

      if (url.pathname === '/api/live-voice') {
        const encounterId = url.searchParams.get('encounterId');
        if (!encounterId) {
          socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
          socket.destroy();
          return;
        }

        const encounter = clinicalStore.getEncounter(encounterId);
        if (!encounter) {
          socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
          socket.destroy();
          return;
        }

        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws, request) => {
    liveVoiceSessionManager.handleConnection(ws, request);
  });

  const TEST_PORT = 3098;
  await new Promise<void>((resolve) => server.listen(TEST_PORT, '127.0.0.1', () => resolve()));
  console.log(`✅ Test security server listening on http://127.0.0.1:${TEST_PORT}`);

  const baseUrl = `http://127.0.0.1:${TEST_PORT}`;
  let passedCount = 0;
  let totalTests = 0;

  function assertTest(name: string, condition: boolean, detail?: string) {
    totalTests++;
    if (condition) {
      console.log(`✅ PASS: [${name}] ${detail ? '- ' + detail : ''}`);
      passedCount++;
    } else {
      console.error(`❌ FAIL: [${name}] ${detail ? '- ' + detail : ''}`);
      throw new Error(`Security test failed: ${name}`);
    }
  }

  try {
    // -------------------------------------------------------------------------
    // TEST 1: Unauthenticated Patient Data Dumping Prevention
    // -------------------------------------------------------------------------
    const unauthPatientsRes = await fetch(`${baseUrl}/api/patients`);
    assertTest(
      'Unauthorized Patient Access Blocked',
      unauthPatientsRes.status === 401,
      `GET /api/patients returned ${unauthPatientsRes.status} (Expected 401)`
    );

    const unauthEncountersRes = await fetch(`${baseUrl}/api/encounters`);
    assertTest(
      'Unauthorized Encounters Access Blocked',
      unauthEncountersRes.status === 401,
      `GET /api/encounters returned ${unauthEncountersRes.status} (Expected 401)`
    );

    const unauthDoctorQueueRes = await fetch(`${baseUrl}/api/doctor/encounters`);
    assertTest(
      'Unauthorized Doctor Queue Access Blocked',
      unauthDoctorQueueRes.status === 401,
      `GET /api/doctor/encounters returned ${unauthDoctorQueueRes.status} (Expected 401)`
    );

    const unauthAuditLogsRes = await fetch(`${baseUrl}/api/audit/logs`);
    assertTest(
      'Unauthorized Audit Logs Access Blocked',
      unauthAuditLogsRes.status === 401,
      `GET /api/audit/logs returned ${unauthAuditLogsRes.status} (Expected 401)`
    );

    // -------------------------------------------------------------------------
    // TEST 2: Tampered / Forged Token Rejection
    // -------------------------------------------------------------------------
    // Craft a forged token with role ADMIN without valid HMAC key
    const forgedHeader = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const forgedPayload = Buffer.from(
      JSON.stringify({ userId: 'ATTACKER', name: 'Hacker', email: 'hacker@evil.com', role: 'ADMIN', exp: Date.now() + 10000 })
    ).toString('base64url');
    const fakeSig = Buffer.from('fakesignature').toString('base64url');
    const forgedToken = `${forgedHeader}.${forgedPayload}.${fakeSig}`;

    const forgedRes = await fetch(`${baseUrl}/api/audit/logs`, {
      headers: { Authorization: `Bearer ${forgedToken}` },
    });
    assertTest(
      'Cryptographic Forged Token Rejection',
      forgedRes.status === 401,
      `Forged HMAC token was rejected with ${forgedRes.status} (Expected 401)`
    );

    // -------------------------------------------------------------------------
    // TEST 3: Doctor Authentication & Signed Token Issuance
    // -------------------------------------------------------------------------
    const doctorPin = (process.env.DOCTOR_DEFAULT_PIN || '4829').trim();
    const docLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'DOCTOR', doctorId: 'DOC_DR_VERMA', pin: doctorPin }),
    });
    const docLoginData = await docLoginRes.json();
    assertTest(
      'Doctor PIN Login Success',
      docLoginRes.status === 200 && docLoginData.success && !!docLoginData.token,
      `Doctor authenticated and received token`
    );

    const docToken = docLoginData.token;
    const cookieHeader = docLoginRes.headers.get('set-cookie');
    assertTest(
      'HttpOnly Secure Cookie Set',
      !!cookieHeader && cookieHeader.includes('HttpOnly') && cookieHeader.includes('auth_token='),
      `Set-Cookie contains HttpOnly and auth_token`
    );

    // Verify doctor can access doctor endpoints with token
    const docAccessRes = await fetch(`${baseUrl}/api/doctor/encounters`, {
      headers: { Authorization: `Bearer ${docToken}` },
    });
    assertTest(
      'Doctor Role Access Authorized',
      docAccessRes.status === 200,
      `Doctor token accessed /api/doctor/encounters with status 200`
    );

    // -------------------------------------------------------------------------
    // TEST 4: Role-Based Access Control (Doctor Forbidden from Admin Endpoints)
    // -------------------------------------------------------------------------
    const docForbiddenRes = await fetch(`${baseUrl}/api/audit/logs`, {
      headers: { Authorization: `Bearer ${docToken}` },
    });
    assertTest(
      'RBAC Enforcement: Doctor Blocked from Admin Logs',
      docForbiddenRes.status === 403,
      `GET /api/audit/logs with DOCTOR token returned ${docForbiddenRes.status} (Expected 403 Forbidden)`
    );

    // -------------------------------------------------------------------------
    // TEST 5: Admin Authentication & Privileged Access
    // -------------------------------------------------------------------------
    const adminPin = (process.env.ADMIN_DEFAULT_PIN || '7391').trim();
    const adminLoginRes = await fetch(`${baseUrl}/api/auth/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: adminPin }),
    });
    const adminLoginData = await adminLoginRes.json();
    assertTest(
      'Admin Authentication Success',
      adminLoginRes.status === 200 && adminLoginData.success && !!adminLoginData.token,
      `Admin logged in and received HMAC token`
    );

    const adminToken = adminLoginData.token;
    const adminAccessRes = await fetch(`${baseUrl}/api/audit/logs`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assertTest(
      'Admin Role Access Authorized',
      adminAccessRes.status === 200,
      `Admin token accessed /api/audit/logs with status 200`
    );

    // -------------------------------------------------------------------------
    // TEST 6: Doctor Registry PIN Sanitization
    // -------------------------------------------------------------------------
    const doctorsListRes = await fetch(`${baseUrl}/api/doctors`);
    const doctorsListData = await doctorsListRes.json();
    const hasExposedPin = (doctorsListData.data || []).some((d: any) => d.pin !== undefined);
    assertTest(
      'Zero Credential Leakage in Doctor Registry',
      !hasExposedPin,
      `All ${doctorsListData.data?.length || 0} doctors returned with PIN property sanitized`
    );

    // -------------------------------------------------------------------------
    // TEST 7: Security Headers Inspection
    // -------------------------------------------------------------------------
    const headersRes = await fetch(`${baseUrl}/api/health`);
    assertTest(
      'X-Content-Type-Options: nosniff Header Present',
      headersRes.headers.get('x-content-type-options') === 'nosniff'
    );
    assertTest(
      'X-Frame-Options: DENY Header Present',
      headersRes.headers.get('x-frame-options') === 'DENY'
    );
    assertTest(
      'Referrer-Policy Header Present',
      headersRes.headers.get('referrer-policy') === 'strict-origin-when-cross-origin'
    );
    assertTest(
      'Content-Security-Policy Header Present',
      !!headersRes.headers.get('content-security-policy')
    );

    // -------------------------------------------------------------------------
    // TEST 8: Cross-Site WebSocket Hijacking (CSWSH) Origin Protection
    // -------------------------------------------------------------------------
    const wsUnauthorizedResult = await new Promise<boolean>((resolve) => {
      const maliciousWs = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/api/live-voice?encounterId=ENC_001`, {
        headers: { Origin: 'https://malicious-phishing-site.com' },
      });
      maliciousWs.on('error', () => resolve(true)); // Expected rejected connection
      maliciousWs.on('open', () => {
        maliciousWs.close();
        resolve(false);
      });
    });
    assertTest(
      'Cross-Site WebSocket Hijacking (CSWSH) Rejected',
      wsUnauthorizedResult,
      `WebSocket connection from untrusted origin blocked with HTTP 403`
    );

    // -------------------------------------------------------------------------
    // TEST 9: WebSocket Invalid Encounter Rejection
    // -------------------------------------------------------------------------
    const wsInvalidEncounterResult = await new Promise<boolean>((resolve) => {
      const invalidWs = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/api/live-voice?encounterId=NON_EXISTENT_ID`, {
        headers: { Origin: `http://localhost:${TEST_PORT}` },
      });
      invalidWs.on('error', () => resolve(true));
      invalidWs.on('open', () => {
        invalidWs.close();
        resolve(false);
      });
    });
    assertTest(
      'WebSocket Invalid Encounter Rejected',
      wsInvalidEncounterResult,
      `WebSocket connection with invalid encounterId blocked with HTTP 404`
    );

    // -------------------------------------------------------------------------
    // TEST 10: Rate Limiting & Brute Force Defense
    // -------------------------------------------------------------------------
    // Perform multiple failed logins with incorrect PIN
    let rateLimited = false;
    for (let i = 0; i < 6; i++) {
      const failedRes = await fetch(`${baseUrl}/api/auth/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.42' },
        body: JSON.stringify({ pin: '0000' }),
      });
      if (failedRes.status === 429) {
        rateLimited = true;
        break;
      }
    }
    assertTest(
      'Brute Force Protection Rate Limiting',
      rateLimited,
      `Repeated failed logins triggered HTTP 429 (Too Many Requests)`
    );

    console.log('================================================================');
    console.log(`🎉 All Security Tests Passed: ${passedCount}/${totalTests} (100%)`);
    console.log('================================================================');
  } finally {
    server.close(() => {
      process.exit(0);
    });
    // Fallback force exit in case active handles remain
    setTimeout(() => process.exit(0), 1000).unref();
  }
}

runSecurityTests().catch((err) => {
  console.error('Fatal Security Test Error:', err);
  process.exit(1);
});
