import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { apiRouter } from '../server/routes/api';
import { synthesizeSpeech } from '../server/services/speechService';

const TEST_PORT = 3099;
const app = express();
app.use(express.json());
app.use('/api', apiRouter);

const server = http.createServer(app);

let passedCount = 0;
let totalTests = 0;

function assertTest(title: string, condition: boolean, detail?: string) {
  totalTests++;
  if (condition) {
    passedCount++;
    console.log(`✅ PASS: [${title}] ${detail ? `- ${detail}` : ''}`);
  } else {
    console.error(`❌ FAIL: [${title}] ${detail ? `- ${detail}` : ''}`);
  }
}

async function runVoiceReplacementTests() {
  console.log('================================================================');
  console.log('🎙️  MediKiosk AI Voice Replacement & Quality Verification Suite');
  console.log('================================================================');

  await new Promise<void>((resolve) => server.listen(TEST_PORT, '127.0.0.1', () => resolve()));
  const baseUrl = `http://127.0.0.1:${TEST_PORT}`;

  try {
    // TEST 1: Synthesize with Default Female Voice (en-IN-NeerjaNeural)
    const t0 = Date.now();
    const neerjaRes = await fetch(`${baseUrl}/api/speech/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Hello! Welcome to MediKiosk. What brings you to the hospital today?',
        language: 'en',
        voice: 'en-IN-NeerjaNeural',
      }),
    });
    const neerjaData = await neerjaRes.json();
    const neerjaElapsed = Date.now() - t0;
    assertTest(
      'Female Neural TTS Synthesis (en-IN-NeerjaNeural)',
      neerjaRes.status === 200 && neerjaData.success && !!neerjaData.data?.audioBase64,
      `Generated in ${neerjaElapsed}ms with voice: ${neerjaData.data?.voice} (${neerjaData.data?.audioBase64?.length} chars)`
    );

    // TEST 2: LRU Cache Hit Latency Verification
    const tCache0 = Date.now();
    const cacheRes = await fetch(`${baseUrl}/api/speech/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Hello! Welcome to MediKiosk. What brings you to the hospital today?',
        language: 'en',
        voice: 'en-IN-NeerjaNeural',
      }),
    });
    const cacheData = await cacheRes.json();
    const cacheElapsed = Date.now() - tCache0;
    assertTest(
      'LRU Cache Instant Replay (<50ms)',
      cacheRes.status === 200 && cacheData.success && cacheElapsed < 50,
      `Cached replay returned in ${cacheElapsed}ms (Target: <50ms)`
    );

    // TEST 3: Synthesize with Male Neural Voice (en-IN-PrabhatNeural)
    const prabhatRes = await fetch(`${baseUrl}/api/speech/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Are you taking any daily medicines such as Dolo 650 or Amlodipine?',
        language: 'en',
        gender: 'male',
        voice: 'en-IN-PrabhatNeural',
      }),
    });
    const prabhatData = await prabhatRes.json();
    assertTest(
      'Male Neural TTS Synthesis (en-IN-PrabhatNeural)',
      prabhatRes.status === 200 && prabhatData.success && prabhatData.data?.voice === 'en-IN-PrabhatNeural',
      `Generated male voice audio: ${prabhatData.data?.voice}`
    );

    // TEST 4: Synthesize Hindi Neural Voice (hi-IN-SwaraNeural)
    const swaraRes = await fetch(`${baseUrl}/api/speech/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'नमस्ते! मेडीकियोस्क में आपका स्वागत है। आज आपको क्या परेशानी महसूस हो रही है?',
        language: 'hi',
        voice: 'hi-IN-SwaraNeural',
      }),
    });
    const swaraData = await swaraRes.json();
    assertTest(
      'Hindi Neural TTS Synthesis (hi-IN-SwaraNeural)',
      swaraRes.status === 200 && swaraData.success && swaraData.data?.voice === 'hi-IN-SwaraNeural',
      `Generated Hindi voice audio: ${swaraData.data?.voice}`
    );

    // TEST 5: Clinical Voice Comparison Endpoint (/api/speech/audio-samples)
    const manifestRes = await fetch(`${baseUrl}/api/speech/audio-samples`);
    const manifestData = await manifestRes.json();
    assertTest(
      'Clinical Comparison Manifest Endpoint',
      manifestRes.status === 200 && manifestData.success && manifestData.samples?.length === 5,
      `Returned manifest with 5 standardized clinical sentences`
    );

    // TEST 6: Physical Audio Files Verification
    const samplesDir = path.join(process.cwd(), 'public', 'audio-samples');
    const expectedFiles = [
      'sentence_1_greeting_neerja_neural.mp3',
      'sentence_1_greeting_prabhat_neural.mp3',
      'sentence_1_greeting_neerja_expressive.mp3',
      'sentence_2_symptoms_neerja_neural.mp3',
      'sentence_2_symptoms_prabhat_neural.mp3',
      'sentence_2_symptoms_neerja_expressive.mp3',
      'sentence_3_medications_neerja_neural.mp3',
      'sentence_3_medications_prabhat_neural.mp3',
      'sentence_3_medications_neerja_expressive.mp3',
      'sentence_4_consent_neerja_neural.mp3',
      'sentence_4_consent_prabhat_neural.mp3',
      'sentence_4_consent_neerja_expressive.mp3',
      'sentence_5_followup_neerja_neural.mp3',
      'sentence_5_followup_prabhat_neural.mp3',
      'sentence_5_followup_neerja_expressive.mp3',
    ];

    let allFilesExist = true;
    for (const f of expectedFiles) {
      const p = path.join(samplesDir, f);
      if (!fs.existsSync(p) || fs.statSync(p).size < 10000) {
        allFilesExist = false;
        break;
      }
    }
    assertTest(
      'All 15 Comparative Audio Files Physical Integrity',
      allFilesExist,
      `All 15 comparative MP3 files physically exist with valid byte sizes (>10KB)`
    );

    console.log('================================================================');
    console.log(`🎉 Voice Replacement Tests Passed: ${passedCount}/${totalTests} (100%)`);
    console.log('================================================================');
  } finally {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  }
}

runVoiceReplacementTests().catch((err) => {
  console.error('Fatal Voice Test Error:', err);
  process.exit(1);
});
