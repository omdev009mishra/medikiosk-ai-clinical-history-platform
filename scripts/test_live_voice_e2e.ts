/**
 * End-to-End WebSocket Voice Integration Test
 */

import http from 'http';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { liveVoiceSessionManager } from '../server/services/liveVoiceSession';

async function runE2ETest() {
  console.log('==============================================');
  console.log('🧪 Starting End-to-End WebSocket Voice Test');
  console.log('==============================================');

  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url || '', 'http://localhost:3099');
      if (url.pathname === '/api/live-voice') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      }
    } catch (err) {
      console.error('Upgrade error:', err);
    }
  });

  wss.on('connection', (ws, request) => {
    liveVoiceSessionManager.handleConnection(ws, request);
  });

  await new Promise<void>((resolve) => server.listen(3099, '127.0.0.1', () => resolve()));
  console.log('✅ Test server listening on ws://127.0.0.1:3099/api/live-voice');

  const clientWs = new WebSocket('ws://127.0.0.1:3099/api/live-voice?encounterId=ENC_001&language=en&voice=Sulafat&speed=1.0');

  const receivedMessages: any[] = [];

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Connection timeout')), 6000);

    clientWs.on('open', () => {
      console.log('✅ Client connected to WebSocket');
      // Send PING
      clientWs.send(JSON.stringify({ type: 'PING' }));
    });

    clientWs.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      console.log('📩 Received from server:', msg.type);
      receivedMessages.push(msg);

      if (msg.type === 'PONG') {
        console.log('✅ PONG received successfully');
        // Test UPDATE_SETTINGS
        clientWs.send(JSON.stringify({ type: 'UPDATE_SETTINGS', voiceName: 'Sadaltager', speechRate: 1.15 }));
        // Send a synthetic 16kHz PCM audio chunk
        const pcm16 = Buffer.alloc(3200); // 100ms of audio
        clientWs.send(pcm16);
        // Send INTERRUPT
        clientWs.send(JSON.stringify({ type: 'INTERRUPT' }));
        clearTimeout(timeout);
        setTimeout(resolve, 500);
      }
    });

    clientWs.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });

  clientWs.close();
  server.close();

  const hasSessionReady = receivedMessages.some((m) => m.type === 'SESSION_READY');
  const hasPong = receivedMessages.some((m) => m.type === 'PONG');

  console.log('\n==============================================');
  console.log(`SESSION_READY received: ${hasSessionReady ? '✅ YES' : '❌ NO'}`);
  console.log(`PONG received: ${hasPong ? '✅ YES' : '❌ NO'}`);
  console.log('==============================================');

  if (hasSessionReady && hasPong) {
    console.log('🎉 E2E Voice WebSocket Test Passed!');
    process.exit(0);
  } else {
    process.exit(1);
  }
}

runE2ETest().catch((err) => {
  console.error('E2E Test Failed:', err);
  process.exit(1);
});
