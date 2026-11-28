import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';

async function testNodeTts() {
  const venvPython = path.join(process.cwd(), 'speech-service', '.venv', 'bin', 'python');
  const tmpPython = '/tmp/tts-env/bin/python';
  let pythonBin = 'python3';
  if (fs.existsSync(venvPython)) {
    pythonBin = venvPython;
  } else if (fs.existsSync(tmpPython)) {
    pythonBin = tmpPython;
  }

  const scriptPath = path.join(process.cwd(), 'scripts', 'synthesize.py');
  const text = 'Hello and welcome to MediKiosk. What brings you to the hospital today?';

  console.log(`Using python: ${pythonBin}`);
  const t0 = Date.now();

  const result = await new Promise<any>((resolve) => {
    const proc = spawn(pythonBin, [
      scriptPath,
      '--text', text,
      '--language', 'en',
      '--voice', 'en-IN-NeerjaNeural',
      '--base64',
      '--json',
    ]);

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });

    proc.on('close', (code) => {
      const elapsed = Date.now() - t0;
      if (code === 0 && stdout) {
        try {
          const parsed = JSON.parse(stdout.trim());
          resolve({ success: true, elapsed, ...parsed });
          return;
        } catch (e: any) {
          resolve({ success: false, error: e.message, stdout });
          return;
        }
      }
      resolve({ success: false, code, stderr, stdout });
    });
  });

  console.log('Result:', {
    success: result.success,
    elapsedMs: result.elapsed,
    voice: result.voice,
    audioLength: result.audioBase64?.length,
  });
}

testNodeTts();
