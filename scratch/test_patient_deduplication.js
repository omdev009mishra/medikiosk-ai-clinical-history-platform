#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const tsxCli = path.resolve(repoRoot, 'node_modules/tsx/dist/cli.mjs');
const testFile = path.join('tests', 'test_patient_deduplication.ts');

const result = spawnSync(process.execPath, [tsxCli, testFile], {
  cwd: repoRoot,
  stdio: 'inherit',
});

process.exit(result.status ?? (result.error ? 1 : 0));
