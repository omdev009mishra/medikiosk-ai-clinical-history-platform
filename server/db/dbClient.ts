import { Pool, PoolConfig, QueryResult, QueryResultRow } from 'pg';
import {
  Patient,
  ClinicalEncounter,
  DoctorUser,
  AuditLog,
  ClinicalAuditEvent,
} from '../types/clinical';

export interface SyncQueueRecord {
  id: string;
  operation: string;
  entityType: string;
  entityId: string;
  status: string;
  [key: string]: any;
}

export interface DatabaseHealthStatus {
  status: 'healthy' | 'degraded' | 'unavailable' | 'in_memory';
  provider: 'postgresql' | 'file_backed' | 'in_memory_store';
  connected: boolean;
  required: boolean;
  activePatients: number;
  activeEncounters: number;
  latencyMs?: number;
  error?: string;
}

const TRANSIENT_PG_CODES = new Set(['57P01', '57P02', '57P03', '08000', '08003', '08006', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED']);

function isTransientPgError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return (
    TRANSIENT_PG_CODES.has(code) ||
    msg.includes('connection terminated') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('socket hang up')
  );
}

export class DatabaseClient {
  private pool: Pool | null = null;
  private isPostgresEnabled: boolean = false;
  private connectionUrl?: string;
  private schemaInitialized: boolean = false;
  private initPromise: Promise<boolean> | null = null;

  constructor(connectionUrl?: string) {
    this.configure(connectionUrl);
  }

  public configure(connectionUrl?: string) {
    const resolved = (connectionUrl ?? process.env.DATABASE_URL ?? '').trim();
    this.connectionUrl = resolved || undefined;
    this.isPostgresEnabled = Boolean(
      this.connectionUrl &&
      !this.connectionUrl.includes('placeholder') &&
      (this.connectionUrl.startsWith('postgres://') || this.connectionUrl.startsWith('postgresql://'))
    );
    this.schemaInitialized = false;
    this.initPromise = null;

    if (this.pool) {
      this.pool.end().catch(() => {});
      this.pool = null;
    }

    if (this.isPostgresEnabled) {
      this.initPool();
    }
  }

  public isConfigured(): boolean {
    return this.isPostgresEnabled && this.pool !== null;
  }

  /**
   * True when persistent PostgreSQL is mandatory and silent fallback to ephemeral memory/disk is forbidden.
   */
  public isPostgresRequired(): boolean {
    const mode = (process.env.DEPLOYMENT_MODE || '').toUpperCase();
    const isCloud = mode === 'CLOUD' || mode === 'CENTRAL_CLOUD' || process.env.RENDER === 'true';
    const explicitRequire = process.env.REQUIRE_POSTGRES === 'true';
    const explicitInMemory = (process.env.DATABASE_URL || '').trim() === 'in_memory';
    if (explicitInMemory && !isCloud && !explicitRequire) return false;
    return isCloud || explicitRequire || (process.env.NODE_ENV === 'production' && this.isPostgresEnabled);
  }

  /**
   * Determines whether SSL/TLS is required based on explicit config, deployment mode,
   * and connection URL host / query parameters (supports Neon, Supabase, AWS RDS).
   */
  public getSslConfig(url?: string): boolean | { rejectUnauthorized: boolean; ca?: string } | undefined {
    const envSsl = process.env.DATABASE_SSL?.trim().toLowerCase();
    const envSslMode = process.env.PGSSLMODE?.trim().toLowerCase();

    if (envSsl === 'false' || envSsl === '0' || envSslMode === 'disable') {
      return false;
    }

    const sslRejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true';
    const customCa = process.env.DATABASE_SSL_CA;

    if (envSsl === 'true' || envSsl === '1') {
      return {
        rejectUnauthorized: sslRejectUnauthorized,
        ...(customCa ? { ca: customCa } : {}),
      };
    }

    let host = '';
    let urlSslMode: string | undefined;
    let urlSsl: string | undefined;

    if (url) {
      try {
        const parsed = new URL(url);
        host = parsed.hostname.toLowerCase();
        urlSslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
        urlSsl = parsed.searchParams.get('ssl')?.toLowerCase();
      } catch {
        const hostMatch = url.match(/@([^/:?]+)/);
        if (hostMatch) host = hostMatch[1].toLowerCase();
        const sslmodeMatch = url.match(/[?&]sslmode=([^&]+)/i);
        if (sslmodeMatch) urlSslMode = sslmodeMatch[1].toLowerCase();
        const sslMatch = url.match(/[?&]ssl=([^&]+)/i);
        if (sslMatch) urlSsl = sslMatch[1].toLowerCase();
      }
    }

    if (urlSslMode === 'disable' || urlSsl === 'false' || urlSsl === '0') {
      return false;
    }

    const requiresSslFromUrl =
      urlSslMode === 'require' ||
      urlSslMode === 'prefer' ||
      urlSslMode === 'verify-ca' ||
      urlSslMode === 'verify-full' ||
      urlSsl === 'true' ||
      urlSsl === '1';

    if (requiresSslFromUrl) {
      return {
        rejectUnauthorized: sslRejectUnauthorized,
        ...(customCa ? { ca: customCa } : {}),
      };
    }

    const isCloudManagedPg =
      host.endsWith('.rds.amazonaws.com') ||
      host.includes('.amazonaws.com') ||
      host.endsWith('.neon.tech') ||
      host.endsWith('.supabase.co');

    const isCloudDeployment =
      process.env.DEPLOYMENT_MODE === 'CLOUD' ||
      process.env.DEPLOYMENT_MODE === 'CENTRAL_CLOUD' ||
      (process.env.NODE_ENV === 'production' && !['localhost', '127.0.0.1', 'postgres'].includes(host));

    const isLocalHost =
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === 'postgres';

    if (isCloudManagedPg || (isCloudDeployment && !isLocalHost)) {
      return {
        rejectUnauthorized: sslRejectUnauthorized,
        ...(customCa ? { ca: customCa } : {}),
      };
    }

    return undefined;
  }

  public sanitizeConnectionUrl(url?: string): string | undefined {
    if (!url) return url;
    try {
      const parsed = new URL(url);
      parsed.searchParams.delete('sslmode');
      parsed.searchParams.delete('ssl');
      return parsed.toString();
    } catch {
      return url
        .replace(/([?&])sslmode=[^&]+/gi, '')
        .replace(/([?&])ssl=[^&]+/gi, '')
        .replace(/\?&/, '?')
        .replace(/\?$/, '');
    }
  }

  private logConnectionMode(url?: string, sslConfig?: boolean | { rejectUnauthorized: boolean; ca?: string }) {
    if (!url) return;
    try {
      let host = 'unknown-host';
      let port = '5432';
      try {
        const parsed = new URL(url);
        host = parsed.hostname;
        port = parsed.port || '5432';
      } catch {
        const hostMatch = url.match(/@([^/:?]+)(?::(\d+))?/);
        if (hostMatch) {
          host = hostMatch[1];
          port = hostMatch[2] || '5432';
        }
      }

      let sslStatus = 'disabled (plain TCP)';
      if (sslConfig === false) {
        sslStatus = 'explicitly disabled';
      } else if (sslConfig && typeof sslConfig === 'object') {
        sslStatus = sslConfig.rejectUnauthorized
          ? 'enabled (TLS strict verification)'
          : 'enabled (TLS encrypted)';
      }

      console.log(`[DatabaseClient] PostgreSQL configured for ${host}:${port} with SSL: ${sslStatus}`);
    } catch {
      // Safe fallback
    }
  }

  private initPool() {
    try {
      const sslConfig = this.getSslConfig(this.connectionUrl);
      const sanitizedUrl = sslConfig !== undefined
        ? this.sanitizeConnectionUrl(this.connectionUrl)
        : this.connectionUrl;

      const poolConfig: PoolConfig = {
        connectionString: sanitizedUrl,
        max: Number(process.env.PG_POOL_MAX) || 10,
        idleTimeoutMillis: 30000,
        // Generous timeout to handle Neon free-tier scale-to-zero cold wake (typically 1-5s)
        connectionTimeoutMillis: Number(process.env.PG_CONNECTION_TIMEOUT_MS) || 15000,
        keepAlive: true,
      };

      if (sslConfig !== undefined) {
        poolConfig.ssl = sslConfig;
      }

      this.pool = new Pool(poolConfig);

      this.pool.on('error', (err) => {
        console.warn('[DatabaseClient] Unexpected idle client error in pg pool:', err.message);
      });

      this.logConnectionMode(this.connectionUrl, sslConfig);
    } catch (err: any) {
      console.warn('[DatabaseClient] Failed to initialize PostgreSQL pool:', err.message);
      this.pool = null;
    }
  }

  public getPool(): Pool | null {
    return this.pool;
  }

  /**
   * Executes a PostgreSQL query with bounded retry/backoff for Neon cold-start wakeups.
   */
  public async queryWithRetry<T extends QueryResultRow = any>(
    text: string,
    params?: any[],
    retries: number = 2
  ): Promise<QueryResult<T>> {
    if (!this.pool) {
      throw new Error('PostgreSQL pool is not initialized.');
    }

    let lastErr: any;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await this.pool.query<T>(text, params);
      } catch (err: any) {
        lastErr = err;
        if (attempt < retries && isTransientPgError(err)) {
          const backoffMs = 350 * Math.pow(2, attempt);
          console.warn(`[DatabaseClient] Transient DB error (attempt ${attempt + 1}/${retries + 1}), retrying in ${backoffMs}ms: ${err.message}`);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }

  public async initializeSchema(): Promise<boolean> {
    if (!this.pool) return false;
    if (this.schemaInitialized) return true;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      let lastErr: any = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        let client;
        try {
          client = await this.pool!.connect();
          await client.query('BEGIN');

          await client.query(`
            CREATE TABLE IF NOT EXISTS patients (
              id VARCHAR(64) PRIMARY KEY,
              hospital_patient_id VARCHAR(64),
              name VARCHAR(255) NOT NULL,
              phone VARCHAR(32),
              abha_id VARCHAR(64),
              data JSONB NOT NULL,
              created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
              updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_patients_phone ON patients (phone);
            CREATE INDEX IF NOT EXISTS idx_patients_abha ON patients (abha_id);
            CREATE INDEX IF NOT EXISTS idx_patients_hospital_id ON patients (hospital_patient_id);
          `);

          await client.query(`
            CREATE TABLE IF NOT EXISTS encounters (
              id VARCHAR(64) PRIMARY KEY,
              patient_id VARCHAR(64) NOT NULL,
              status VARCHAR(64) NOT NULL,
              data JSONB NOT NULL,
              created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
              updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_encounters_patient ON encounters (patient_id);
            CREATE INDEX IF NOT EXISTS idx_encounters_status ON encounters (status);
          `);

          await client.query(`
            CREATE TABLE IF NOT EXISTS doctors (
              id VARCHAR(64) PRIMARY KEY,
              email VARCHAR(255),
              reg_no VARCHAR(128),
              hpr_id VARCHAR(128),
              status VARCHAR(32),
              data JSONB NOT NULL,
              created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
              updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_doctors_email ON doctors (email);
          `);

          await client.query(`
            CREATE TABLE IF NOT EXISTS sync_queue (
              id VARCHAR(64) PRIMARY KEY,
              operation VARCHAR(64) NOT NULL,
              entity_type VARCHAR(32) NOT NULL,
              entity_id VARCHAR(64) NOT NULL,
              status VARCHAR(32) NOT NULL,
              data JSONB NOT NULL,
              created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_sync_queue_status ON sync_queue (status);
          `);

          await client.query(`
            CREATE TABLE IF NOT EXISTS idempotency_keys (
              key VARCHAR(128) PRIMARY KEY,
              result JSONB NOT NULL,
              created_at BIGINT NOT NULL
            );
          `);

          // Non-destructive legacy table retention + string-ID audit tables
          await client.query(`
            CREATE TABLE IF NOT EXISTS audit_logs (
              id SERIAL PRIMARY KEY,
              action VARCHAR(64) NOT NULL,
              actor VARCHAR(64) NOT NULL,
              role VARCHAR(32) NOT NULL,
              resource VARCHAR(64),
              resource_id VARCHAR(64),
              details JSONB,
              created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );
          `);

          await client.query(`
            CREATE TABLE IF NOT EXISTS app_audit_logs (
              id VARCHAR(64) PRIMARY KEY,
              actor VARCHAR(128) NOT NULL,
              role VARCHAR(32) NOT NULL,
              action VARCHAR(64) NOT NULL,
              resource VARCHAR(64) NOT NULL,
              resource_id VARCHAR(64),
              details JSONB,
              timestamp_iso VARCHAR(64) NOT NULL,
              created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_app_audit_logs_created_at ON app_audit_logs (created_at DESC);
          `);

          await client.query(`
            CREATE TABLE IF NOT EXISTS clinical_audit_events (
              id VARCHAR(64) PRIMARY KEY,
              encounter_id VARCHAR(64) NOT NULL,
              fact_id VARCHAR(64),
              action VARCHAR(64) NOT NULL,
              data JSONB NOT NULL,
              performed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_clinical_audit_encounter ON clinical_audit_events (encounter_id);
          `);

          await client.query('COMMIT');
          this.schemaInitialized = true;
          console.log('[DatabaseClient] PostgreSQL schemas and tables verified.');
          return true;
        } catch (err: any) {
          lastErr = err;
          if (client) await client.query('ROLLBACK').catch(() => {});
          if (attempt < 2 && isTransientPgError(err)) {
            const backoffMs = 400 * Math.pow(2, attempt);
            console.warn(`[DatabaseClient] Schema init transient failure, retrying in ${backoffMs}ms: ${err.message}`);
            await new Promise((r) => setTimeout(r, backoffMs));
            continue;
          }
          console.warn('[DatabaseClient] Schema initialization error:', err.message);
          return false;
        } finally {
          if (client) client.release();
        }
      }
      if (lastErr) {
        console.warn('[DatabaseClient] Schema initialization failed after retries:', lastErr.message);
      }
      return false;
    })();

    const result = await this.initPromise;
    if (!result) {
      this.initPromise = null;
    }
    return result;
  }

  public async ensureReady(): Promise<void> {
    if (!this.isConfigured()) {
      throw new Error('PostgreSQL DATABASE_URL is not configured.');
    }
    const ok = await this.initializeSchema();
    if (!ok) {
      throw new Error('Failed to initialize PostgreSQL schema.');
    }
  }

  async checkHealth(fallbackCounts?: { activePatients: number; activeEncounters: number }): Promise<DatabaseHealthStatus> {
    const startTime = Date.now();
    const required = this.isPostgresRequired();
    const fallbackPatients = fallbackCounts?.activePatients ?? 0;
    const fallbackEncounters = fallbackCounts?.activeEncounters ?? 0;

    if (!this.isPostgresEnabled || !this.pool) {
      if (required) {
        return {
          status: 'unavailable',
          provider: 'postgresql',
          connected: false,
          required: true,
          activePatients: fallbackPatients,
          activeEncounters: fallbackEncounters,
          latencyMs: Date.now() - startTime,
          error: 'DATABASE_URL is missing or not configured for PostgreSQL in cloud/production mode.',
        };
      }
      return {
        status: 'healthy',
        provider: 'file_backed',
        connected: true,
        required: false,
        activePatients: fallbackPatients,
        activeEncounters: fallbackEncounters,
        latencyMs: Date.now() - startTime,
      };
    }

    try {
      const res = await this.queryWithRetry('SELECT 1 as healthy;', [], 1);
      if (res.rows[0]?.healthy === 1) {
        let activePatients = fallbackPatients;
        let activeEncounters = fallbackEncounters;
        if (this.schemaInitialized) {
          try {
            const counts = await this.pool.query(
              'SELECT (SELECT COUNT(*)::int FROM patients) AS p_cnt, (SELECT COUNT(*)::int FROM encounters) AS e_cnt'
            );
            activePatients = counts.rows[0]?.p_cnt ?? fallbackPatients;
            activeEncounters = counts.rows[0]?.e_cnt ?? fallbackEncounters;
          } catch {
            // Ignore count fallback if schema not ready
          }
        }
        return {
          status: 'healthy',
          provider: 'postgresql',
          connected: true,
          required,
          activePatients,
          activeEncounters,
          latencyMs: Date.now() - startTime,
        };
      }
      throw new Error('Database ping query returned unexpected response');
    } catch (err: any) {
      console.warn('[DatabaseClient] PostgreSQL connection check failed:', err.message);
      return {
        status: required ? 'unavailable' : 'degraded',
        provider: required ? 'postgresql' : 'file_backed',
        connected: false,
        required,
        activePatients: fallbackPatients,
        activeEncounters: fallbackEncounters,
        latencyMs: Date.now() - startTime,
        error: err.message,
      };
    }
  }

  // ==========================================
  // Read / Hydration Operations
  // ==========================================

  async loadAllPatients(): Promise<Patient[]> {
    if (!this.isConfigured()) return [];
    await this.ensureReady();
    const res = await this.queryWithRetry<{ data: Patient }>(
      'SELECT data FROM patients ORDER BY created_at ASC'
    );
    return res.rows.map((r) => r.data);
  }

  async loadAllEncounters(): Promise<ClinicalEncounter[]> {
    if (!this.isConfigured()) return [];
    await this.ensureReady();
    const res = await this.queryWithRetry<{ data: ClinicalEncounter }>(
      'SELECT data FROM encounters ORDER BY created_at DESC'
    );
    return res.rows.map((r) => r.data);
  }

  async loadAllDoctors(): Promise<DoctorUser[]> {
    if (!this.isConfigured()) return [];
    await this.ensureReady();
    const res = await this.queryWithRetry<{ data: DoctorUser }>(
      'SELECT data FROM doctors ORDER BY created_at ASC'
    );
    return res.rows.map((r) => r.data);
  }

  async loadAuditLogs(limit: number = 500): Promise<AuditLog[]> {
    if (!this.isConfigured()) return [];
    await this.ensureReady();
    const res = await this.queryWithRetry<any>(
      `SELECT id, actor, role, action, resource, resource_id, details, timestamp_iso
       FROM app_audit_logs
       ORDER BY created_at DESC
       LIMIT $1`,
      [limit]
    );
    return res.rows.map((r) => ({
      id: r.id,
      actor: r.actor,
      role: r.role,
      action: r.action,
      resource: r.resource,
      resourceId: r.resource_id || undefined,
      details: r.details || undefined,
      timestamp: r.timestamp_iso,
    }));
  }

  async loadIdempotencyKeys(limit: number = 500): Promise<Array<[string, { result: any; createdAt: number }]>> {
    if (!this.isConfigured()) return [];
    await this.ensureReady();
    const res = await this.queryWithRetry<{ key: string; result: any; created_at: string | number }>(
      'SELECT key, result, created_at FROM idempotency_keys ORDER BY created_at DESC LIMIT $1',
      [limit]
    );
    return res.rows.map((r) => [r.key, { result: r.result, createdAt: Number(r.created_at) }]);
  }

  async loadSyncQueue(): Promise<SyncQueueRecord[]> {
    if (!this.isConfigured()) return [];
    await this.ensureReady();
    const res = await this.queryWithRetry<{ data: SyncQueueRecord }>(
      'SELECT data FROM sync_queue ORDER BY created_at ASC'
    );
    return res.rows.map((r) => r.data);
  }

  async loadClinicalAuditEvents(): Promise<ClinicalAuditEvent[]> {
    if (!this.isConfigured()) return [];
    await this.ensureReady();
    const res = await this.queryWithRetry<{ data: ClinicalAuditEvent }>(
      'SELECT data FROM clinical_audit_events ORDER BY performed_at DESC'
    );
    return res.rows.map((r) => r.data);
  }

  // ==========================================
  // Awaited Write Operations
  // ==========================================

  private handleWriteError(entity: string, err: any): void {
    const msg = `[DatabaseClient] Failed to persist ${entity} to PostgreSQL: ${err?.message || err}`;
    if (this.isPostgresRequired()) {
      console.error(msg);
      throw new Error(msg);
    }
    console.warn(msg);
  }

  async savePatient(patient: Patient, insertOnly: boolean = false): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      await this.ensureReady();
      const sql = insertOnly
        ? `INSERT INTO patients (id, hospital_patient_id, name, phone, abha_id, data, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT (id) DO NOTHING;`
        : `INSERT INTO patients (id, hospital_patient_id, name, phone, abha_id, data, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT (id) DO UPDATE SET
             hospital_patient_id = COALESCE(EXCLUDED.hospital_patient_id, patients.hospital_patient_id),
             name = EXCLUDED.name,
             phone = EXCLUDED.phone,
             abha_id = EXCLUDED.abha_id,
             data = EXCLUDED.data,
             updated_at = NOW();`;
      await this.queryWithRetry(sql, [
        patient.id,
        patient.hospitalPatientId || null,
        patient.name,
        patient.phone,
        patient.abhaId || null,
        JSON.stringify(patient),
      ]);
    } catch (err: any) {
      this.handleWriteError('patient', err);
    }
  }

  async saveEncounter(encounter: ClinicalEncounter, insertOnly: boolean = false): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      await this.ensureReady();
      const sql = insertOnly
        ? `INSERT INTO encounters (id, patient_id, status, data, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (id) DO NOTHING;`
        : `INSERT INTO encounters (id, patient_id, status, data, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (id) DO UPDATE SET
             status = EXCLUDED.status,
             data = EXCLUDED.data,
             updated_at = NOW();`;
      await this.queryWithRetry(sql, [
        encounter.id,
        encounter.patientId,
        encounter.status,
        JSON.stringify(encounter),
      ]);
    } catch (err: any) {
      this.handleWriteError('encounter', err);
    }
  }

  async saveDoctor(doctor: DoctorUser, insertOnly: boolean = false): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      await this.ensureReady();
      const sql = insertOnly
        ? `INSERT INTO doctors (id, email, reg_no, hpr_id, status, data, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT (id) DO NOTHING;`
        : `INSERT INTO doctors (id, email, reg_no, hpr_id, status, data, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT (id) DO UPDATE SET
             email = EXCLUDED.email,
             reg_no = EXCLUDED.reg_no,
             hpr_id = EXCLUDED.hpr_id,
             status = EXCLUDED.status,
             data = EXCLUDED.data,
             updated_at = NOW();`;
      await this.queryWithRetry(sql, [
        doctor.id,
        doctor.email || null,
        doctor.regNo || null,
        doctor.hprId || null,
        doctor.status || 'ACTIVE',
        JSON.stringify(doctor),
      ]);
    } catch (err: any) {
      this.handleWriteError('doctor', err);
    }
  }

  async deleteDoctor(doctorId: string): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      await this.ensureReady();
      await this.queryWithRetry('DELETE FROM doctors WHERE id = $1', [doctorId]);
    } catch (err: any) {
      this.handleWriteError('doctor delete', err);
    }
  }

  async saveAuditLog(log: AuditLog, insertOnly: boolean = true): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      await this.ensureReady();
      const sql = insertOnly
        ? `INSERT INTO app_audit_logs (id, actor, role, action, resource, resource_id, details, timestamp_iso)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (id) DO NOTHING;`
        : `INSERT INTO app_audit_logs (id, actor, role, action, resource, resource_id, details, timestamp_iso)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (id) DO UPDATE SET
             details = EXCLUDED.details;`;
      await this.queryWithRetry(sql, [
        log.id,
        log.actor,
        log.role,
        log.action,
        log.resource,
        log.resourceId || null,
        log.details ? JSON.stringify(log.details) : null,
        log.timestamp,
      ]);
    } catch (err: any) {
      this.handleWriteError('audit log', err);
    }
  }

  async saveClinicalAuditEvent(event: ClinicalAuditEvent): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      await this.ensureReady();
      await this.queryWithRetry(
        `INSERT INTO clinical_audit_events (id, encounter_id, fact_id, action, data, performed_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO NOTHING;`,
        [
          event.id,
          event.encounterId,
          event.factId || null,
          event.action,
          JSON.stringify(event),
          event.performedAt || new Date().toISOString(),
        ]
      );
    } catch (err: any) {
      this.handleWriteError('clinical audit event', err);
    }
  }

  async saveIdempotentResult(key: string, result: any, createdAt: number): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      await this.ensureReady();
      await this.queryWithRetry(
        `INSERT INTO idempotency_keys (key, result, created_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (key) DO NOTHING;`,
        [key, JSON.stringify(result), createdAt]
      );
    } catch (err: any) {
      this.handleWriteError('idempotency key', err);
    }
  }

  async saveSyncItem(item: SyncQueueRecord, insertOnly: boolean = false): Promise<void> {
    if (!this.isConfigured()) return;
    try {
      await this.ensureReady();
      const sql = insertOnly
        ? `INSERT INTO sync_queue (id, operation, entity_type, entity_id, status, data)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO NOTHING;`
        : `INSERT INTO sync_queue (id, operation, entity_type, entity_id, status, data)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO UPDATE SET
             status = EXCLUDED.status,
             data = EXCLUDED.data;`;
      await this.queryWithRetry(sql, [
        item.id,
        item.operation,
        item.entityType,
        item.entityId,
        item.status,
        JSON.stringify(item),
      ]);
    } catch (err: any) {
      this.handleWriteError('sync queue item', err);
    }
  }

  async close() {
    if (this.pool) {
      await this.pool.end().catch(() => {});
      this.pool = null;
    }
  }
}

export const dbClient = new DatabaseClient();
