import fs from 'fs';
import path from 'path';
import type { ClinicalEncounter } from '../types/clinical';

export interface SqliteConsultationRow {
  id: string;
  patient_id: string;
  language: string;
  operating_mode: string;
  consent_status: string;
  chief_complaint_original: string | null;
  structured_history_json: string;
  summary_json: string | null;
  is_demo: number;
  created_at: string;
  updated_at: string;
}

export interface SqliteHealthStatus {
  enabled: boolean;
  available: boolean;
  engine: string;
  dbPath: string;
  consultationCount: number;
  error?: string;
}

type SqliteDbLike = {
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    run: (...args: any[]) => any;
    get: (...args: any[]) => any;
    all: (...args: any[]) => any[];
  };
};

class SqlitePrototypeStore {
  private db: SqliteDbLike | null = null;
  private initPromise: Promise<boolean> | null = null;
  private unavailableReason: string | null = null;
  private dbPath: string;

  constructor() {
    const dataDir = process.env.DATA_DIR || path.join(process.cwd(), 'data');
    this.dbPath = path.join(dataDir, 'medikiosk_bharat.db');
  }

  private async ensureInitialized(): Promise<boolean> {
    if (this.db) return true;
    if (this.unavailableReason) return false;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const dataDir = path.dirname(this.dbPath);
        if (!fs.existsSync(dataDir)) {
          fs.mkdirSync(dataDir, { recursive: true });
        }

        // Dynamic import keeps older Node versions (<22.5) gracefully working as a no-op
        const sqliteMod: any = await import('node:sqlite');
        const DatabaseSync = sqliteMod?.DatabaseSync || sqliteMod?.default?.DatabaseSync;
        if (!DatabaseSync) {
          this.unavailableReason = 'node:sqlite DatabaseSync export unavailable';
          return false;
        }

        const db: SqliteDbLike = new DatabaseSync(this.dbPath);
        db.exec(`
          PRAGMA journal_mode = WAL;
          CREATE TABLE IF NOT EXISTS consultations (
            id TEXT PRIMARY KEY,
            patient_id TEXT NOT NULL,
            language TEXT NOT NULL DEFAULT 'en',
            operating_mode TEXT NOT NULL DEFAULT 'ZERO_KEY_DEMO',
            consent_status TEXT NOT NULL DEFAULT 'PENDING',
            chief_complaint_original TEXT,
            structured_history_json TEXT NOT NULL DEFAULT '{}',
            summary_json TEXT,
            is_demo INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_consultations_patient_id ON consultations(patient_id);
          CREATE INDEX IF NOT EXISTS idx_consultations_updated_at ON consultations(updated_at);
        `);

        this.db = db;
        return true;
      } catch (err: any) {
        this.unavailableReason = err?.message || 'node:sqlite unavailable';
        console.warn(`[SqlitePrototypeStore] Disabled (graceful no-op): ${this.unavailableReason}`);
        return false;
      }
    })();

    return this.initPromise;
  }

  async upsertEncounter(encounter: ClinicalEncounter | Record<string, any>): Promise<boolean> {
    try {
      if (!encounter || !encounter.id) return false;
      const ready = await this.ensureInitialized();
      if (!ready || !this.db) return false;

      const enc: any = encounter;
      const now = new Date().toISOString();
      const structuredPayload = enc.structuredHistory || enc.history || {};
      const chiefComplaintOriginal =
        enc.chiefComplaintOriginal ??
        enc.chief_complaint_original ??
        enc.history?.chiefComplaint?.value ??
        enc.structuredHistory?.chiefComplaint ??
        null;

      const stmt = this.db.prepare(`
        INSERT INTO consultations (
          id,
          patient_id,
          language,
          operating_mode,
          consent_status,
          chief_complaint_original,
          structured_history_json,
          summary_json,
          is_demo,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          patient_id = excluded.patient_id,
          language = excluded.language,
          operating_mode = excluded.operating_mode,
          consent_status = excluded.consent_status,
          chief_complaint_original = COALESCE(excluded.chief_complaint_original, consultations.chief_complaint_original),
          structured_history_json = excluded.structured_history_json,
          summary_json = COALESCE(excluded.summary_json, consultations.summary_json),
          is_demo = excluded.is_demo,
          updated_at = excluded.updated_at
      `);

      stmt.run(
        String(enc.id),
        String(enc.patientId || enc.patient_id || 'UNKNOWN'),
        String(enc.language || 'en'),
        String(enc.operatingMode || enc.operating_mode || enc.mode || 'ZERO_KEY_DEMO'),
        String(enc.consent?.status || enc.consentStatus || 'PENDING'),
        chiefComplaintOriginal !== null && chiefComplaintOriginal !== undefined ? String(chiefComplaintOriginal) : null,
        JSON.stringify(structuredPayload),
        enc.summary ? JSON.stringify(enc.summary) : null,
        enc.isDemo || enc.is_demo ? 1 : 0,
        String(enc.createdAt || now),
        String(enc.updatedAt || now)
      );

      return true;
    } catch (err: any) {
      console.warn('[SqlitePrototypeStore] upsertEncounter failed (non-fatal):', err?.message || err);
      return false;
    }
  }

  async getEncounter(id: string): Promise<SqliteConsultationRow | null> {
    try {
      const ready = await this.ensureInitialized();
      if (!ready || !this.db) return null;
      const row = this.db.prepare('SELECT * FROM consultations WHERE id = ?').get(id);
      return (row as SqliteConsultationRow) || null;
    } catch (err: any) {
      console.warn('[SqlitePrototypeStore] getEncounter failed:', err?.message || err);
      return null;
    }
  }

  async listEncounters(limit = 50): Promise<SqliteConsultationRow[]> {
    try {
      const ready = await this.ensureInitialized();
      if (!ready || !this.db) return [];
      const rows = this.db
        .prepare('SELECT * FROM consultations ORDER BY updated_at DESC LIMIT ?')
        .all(limit);
      return (rows as SqliteConsultationRow[]) || [];
    } catch (err: any) {
      console.warn('[SqlitePrototypeStore] listEncounters failed:', err?.message || err);
      return [];
    }
  }

  async healthCheck(): Promise<SqliteHealthStatus> {
    const ready = await this.ensureInitialized();
    if (!ready || !this.db) {
      return {
        enabled: false,
        available: false,
        engine: 'node:sqlite',
        dbPath: this.dbPath,
        consultationCount: 0,
        error: this.unavailableReason || 'node:sqlite not initialized',
      };
    }

    try {
      const row = this.db.prepare('SELECT COUNT(*) as cnt FROM consultations').get() as { cnt?: number } | undefined;
      return {
        enabled: true,
        available: true,
        engine: 'node:sqlite (DatabaseSync)',
        dbPath: this.dbPath,
        consultationCount: Number(row?.cnt || 0),
      };
    } catch (err: any) {
      return {
        enabled: false,
        available: false,
        engine: 'node:sqlite',
        dbPath: this.dbPath,
        consultationCount: 0,
        error: err?.message || 'SQLite query failed',
      };
    }
  }
}

export const sqlitePrototypeStore = new SqlitePrototypeStore();
