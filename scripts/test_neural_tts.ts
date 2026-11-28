import WebSocket from 'ws';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface EdgeTtsOptions {
  voice?: string;
  rate?: string;
  pitch?: string;
  outputFormat?: string;
}

export function synthesizeEdgeNeuralTts(
  text: string,
  options: EdgeTtsOptions = {}
): Promise<Buffer> {
  const voice = options.voice || 'en-IN-NeerjaNeural';
  const rate = options.rate || '+0%';
  const pitch = options.pitch || '+0Hz';
  const outputFormat = options.outputFormat || 'audio-24khz-48kbitrate-mono-mp3';

  return new Promise((resolve, reject) => {
    const connectionId = crypto.randomUUID().replace(/-/g, '');
    const requestId = crypto.randomUUID().replace(/-/g, '');
    const url = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EA654941A3D44C6D4E9F882F&ConnectionId=${connectionId}`;

    const ws = new WebSocket(url, {
      headers: {
        'Pragma': 'no-cache',
        'Cache-Control': 'no-cache',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0',
        'Origin': 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
      },
    });

    const audioChunks: Buffer[] = [];
    let completed = false;

    const timeout = setTimeout(() => {
      if (!completed) {
        completed = true;
        try { ws.close(); } catch (_) {}
        reject(new Error('Edge TTS connection timed out (8000ms)'));
      }
    }, 8000);

    ws.on('open', () => {
      // 1. Send speech.config
      const configMsg = `Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"true"},"outputFormat":"${outputFormat}"}}}}`;
      ws.send(configMsg);

      // 2. Escape XML text
      const cleanText = text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');

      // 3. Send SSML
      const lang = voice.split('-').slice(0, 2).join('-');
      const ssmlMsg = `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'><voice name='${voice}'><prosody pitch='${pitch}' rate='${rate}'>${cleanText}</prosody></voice></speak>`;
      ws.send(ssmlMsg);
    });

    ws.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as any);
        if (buf.length > 2) {
          const headerLen = buf.readUInt16BE(0);
          if (buf.length >= headerLen + 2) {
            const headerStr = buf.slice(2, headerLen + 2).toString('utf-8');
            if (headerStr.includes('Path:audio')) {
              const audioData = buf.slice(headerLen + 2);
              if (audioData.length > 0) {
                audioChunks.push(audioData);
              }
            }
          }
        }
      } else {
        const textStr = data.toString('utf-8');
        if (textStr.includes('Path:turn.end')) {
          completed = true;
          clearTimeout(timeout);
          try { ws.close(); } catch (_) {}
          const fullAudio = Buffer.concat(audioChunks);
          resolve(fullAudio);
        }
      }
    });

    ws.on('error', (err) => {
      if (!completed) {
        completed = true;
        clearTimeout(timeout);
        reject(err);
      }
    });

    ws.on('close', () => {
      if (!completed) {
        completed = true;
        clearTimeout(timeout);
        if (audioChunks.length > 0) {
          resolve(Buffer.concat(audioChunks));
        } else {
          reject(new Error('WebSocket closed before audio received'));
        }
      }
    });
  });
}

async function test() {
  console.log('Testing Neural TTS synthesis with en-IN-NeerjaNeural...');
  const t0 = Date.now();
  const audio = await synthesizeEdgeNeuralTts('Hello! Welcome to MediKiosk. What brings you to the hospital today?', {
    voice: 'en-IN-NeerjaNeural',
  });
  const elapsed = Date.now() - t0;
  console.log(`Success! Received ${audio.length} bytes of high-fidelity MP3 audio in ${elapsed}ms.`);

  const outDir = path.join(process.cwd(), 'public', 'audio-samples');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'test_neerja.mp3'), audio);
  console.log(`Saved sample to ${path.join(outDir, 'test_neerja.mp3')}`);
}

test().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
