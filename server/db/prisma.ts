import { dbClient } from './dbClient';

/**
 * DB Layer Status Module
 * Reports live status from DatabaseClient (PostgreSQL or verified local file-backed store).
 */
export const isPostgresConfigured = (): boolean => {
  return dbClient.isConfigured();
};

export const getDbStatus = async (): Promise<{ status: string; engine: string; connected: boolean; error?: string }> => {
  const health = await dbClient.checkHealth();
  return {
    status: health.status,
    engine: health.provider === 'postgresql' ? 'PostgreSQL (Neon/pg)' : 'MediKiosk Persistent Store Adapter',
    connected: health.connected,
    ...(health.error ? { error: health.error } : {}),
  };
};
