import type { MongoClient } from 'mongodb';
import { dbConfig } from '#root/config/db.js';
import { createMongoClient } from '#root/shared/database/providers/mongo/mongoClient.js';

/** How long a health ping may take before the instance is reported unhealthy. */
const DB_PING_TIMEOUT_MS = 5_000;

// One small client reused by every health check, so probes do not open new pools.
// It goes through the same Tailscale proxy as the app's own client, so it fails when
// this instance can no longer reach MongoDB.
let healthClient: MongoClient | null = null;

// Returns the shared health-check client, creating it on first use.
const getHealthClient = (): MongoClient => {
  if (!healthClient) {
    healthClient = createMongoClient(dbConfig.url, 'health', {
      maxPoolSize: 1,
      serverSelectionTimeoutMS: DB_PING_TIMEOUT_MS,
      connectTimeoutMS: DB_PING_TIMEOUT_MS,
      timeoutMS: DB_PING_TIMEOUT_MS,
    });
  }
  return healthClient;
};

// Pings MongoDB and reports whether it answered in time and how long it took.
export async function checkDatabaseHealth(): Promise<{
  healthy: boolean;
  latencyMs: number;
  error?: string;
}> {
  const startedAt = Date.now();
  try {
    await getHealthClient().db(dbConfig.dbName).command({ ping: 1 });
    return { healthy: true, latencyMs: Date.now() - startedAt };
  } catch (error) {
    return {
      healthy: false,
      latencyMs: Date.now() - startedAt,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    };
  }
}
