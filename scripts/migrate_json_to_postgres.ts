/**
 * MediKiosk Safe JSON-to-PostgreSQL Migration Script
 *
 * Reads verified local JSON backup/data files and safely imports them into Neon/PostgreSQL
 * using non-destructive ON CONFLICT DO NOTHING semantics (unless --upsert is explicitly passed).
 *
 * Usage:
 *   DATABASE_URL="postgresql://..." npx tsx scripts/migrate_json_to_postgres.ts --source ./data
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { dbClient } from '../server/db/dbClient';

dotenv.config();

function hashPinIfNeeded(pin?: string): string | undefined {
  if (!pin || !pin.trim()) return undefined;
  const trimmed = pin.trim();
  if (trimmed.startsWith('pbkdf2:')) return trimmed;
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(trimmed, salt, 100000, 32, 'sha256').toString('hex');
  return `pbkdf2:100000:${salt}:${hash}`;
}

function readJsonArray<T = any>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf-8').trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Expected JSON array in ${filePath}`);
  }
  return parsed as T[];
}

async function main() {
  const args = process.argv.slice(2);
  let sourceDir = path.join(process.cwd(), 'data');
  let upsert = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--source' && args[i + 1]) {
      sourceDir = path.resolve(args[i + 1]);
      i++;
    } else if (args[i] === '--upsert') {
      upsert = true;
    }
  }

  if (!dbClient.isConfigured()) {
    console.error('[Migration] ERROR: DATABASE_URL is not configured for PostgreSQL.');
    process.exit(1);
  }

  if (!fs.existsSync(sourceDir)) {
    console.error(`[Migration] ERROR: Source directory does not exist: ${sourceDir}`);
    process.exit(1);
  }

  const insertOnly = !upsert;
  console.log(`[Migration] Starting non-destructive import from ${sourceDir} (mode: ${insertOnly ? 'insert-only' : 'upsert'})`);

  await dbClient.ensureReady();

  const patients = readJsonArray(path.join(sourceDir, 'patients.json'));
  const encounters = readJsonArray(path.join(sourceDir, 'encounters.json'));
  const doctors = readJsonArray(path.join(sourceDir, 'doctors.json'));
  const auditLogs = readJsonArray(path.join(sourceDir, 'audit_logs.json'));
  const idempotency = readJsonArray<[string, { result: any; createdAt: number }]>(path.join(sourceDir, 'idempotency.json'));
  const syncQueue = readJsonArray(path.join(sourceDir, 'sync_queue.json'));

  for (const p of patients) {
    await dbClient.savePatient(p, insertOnly);
  }

  for (const e of encounters) {
    await dbClient.saveEncounter(e, insertOnly);
  }

  for (const d of doctors) {
    const safeDoctor = { ...d };
    if (safeDoctor.pin) {
      safeDoctor.pin = hashPinIfNeeded(safeDoctor.pin);
    }
    await dbClient.saveDoctor(safeDoctor, insertOnly);
  }

  for (const log of auditLogs) {
    await dbClient.saveAuditLog(log, insertOnly);
  }

  for (const entry of idempotency) {
    if (Array.isArray(entry) && entry[0] && entry[1]) {
      await dbClient.saveIdempotentResult(entry[0], entry[1].result, entry[1].createdAt || Date.now());
    }
  }

  for (const item of syncQueue) {
    await dbClient.saveSyncItem(item, insertOnly);
  }

  const pool = dbClient.getPool()!;
  const counts = await pool.query(`
    SELECT
      (SELECT COUNT(*)::int FROM patients) AS patients,
      (SELECT COUNT(*)::int FROM encounters) AS encounters,
      (SELECT COUNT(*)::int FROM doctors) AS doctors,
      (SELECT COUNT(*)::int FROM app_audit_logs) AS audit_logs,
      (SELECT COUNT(*)::int FROM idempotency_keys) AS idempotency_keys,
      (SELECT COUNT(*)::int FROM sync_queue) AS sync_queue
  `);

  console.log('[Migration] Source record counts:', {
    patients: patients.length,
    encounters: encounters.length,
    doctors: doctors.length,
    auditLogs: auditLogs.length,
    idempotency: idempotency.length,
    syncQueue: syncQueue.length,
  });
  console.log('[Migration] Verified PostgreSQL table counts:', counts.rows[0]);

  await dbClient.close();
}

main().catch(async (err) => {
  console.error('[Migration] FAILED:', err?.message || err);
  await dbClient.close().catch(() => {});
  process.exit(1);
});
