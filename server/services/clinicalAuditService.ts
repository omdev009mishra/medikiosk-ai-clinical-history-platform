import { ClinicalAuditEvent } from '../types/clinical';
import { dbClient } from '../db/dbClient';

// Active clinical audit trail store (hydrated from PostgreSQL when configured)
const auditTrailStore: ClinicalAuditEvent[] = [];

export async function initializeClinicalAuditTrail(): Promise<void> {
  if (!dbClient.isConfigured()) return;
  try {
    const events = await dbClient.loadClinicalAuditEvents();
    auditTrailStore.length = 0;
    auditTrailStore.push(...events);
  } catch (err: any) {
    if (dbClient.isPostgresRequired()) {
      throw err;
    }
    console.warn('[ClinicalAuditService] Failed to hydrate clinical audit events:', err?.message || err);
  }
}

/**
 * Appends a new event to the Clinical Audit Trail and persists to PostgreSQL when configured.
 */
export function recordAuditEvent(event: Omit<ClinicalAuditEvent, 'id' | 'performedAt'>): ClinicalAuditEvent {
  const auditEvent: ClinicalAuditEvent = {
    id: `AUDIT_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
    performedAt: new Date().toISOString(),
    ...event,
  };

  auditTrailStore.push(auditEvent);
  if (dbClient.isConfigured()) {
    dbClient.saveClinicalAuditEvent(auditEvent).catch((err) => {
      console.warn('[ClinicalAuditService] Failed to persist clinical audit event:', err?.message || err);
    });
  }
  return auditEvent;
}

/**
 * Retrieves audit log history for a specific encounter.
 */
export function getEncounterAuditTrail(encounterId: string): ClinicalAuditEvent[] {
  return auditTrailStore
    .filter((e) => e.encounterId === encounterId)
    .sort((a, b) => new Date(b.performedAt).getTime() - new Date(a.performedAt).getTime());
}
