#!/usr/bin/env node
/**
 * Nook Background Worker Healthcheck Probe
 * Used by Docker Compose and container orchestrators to verify worker liveness and readiness.
 *
 * Modes:
 * - Liveness (--type=liveness, --liveness, HEALTHCHECK_TYPE=liveness):
 *   Verifies container runtime environment and shared SQLite database connectivity (SELECT 1).
 *   Allows fresh worker initialization without triggering premature container restarts.
 * - Readiness (--type=readiness, default):
 *   Verifies active heartbeat lease renewal in SQLite (worker is actively ticking).
 */

import { getDatabase, getWorkerHeartbeatStatus } from '../src/lib/db.ts';

const isLivenessOnly =
  process.argv.includes('--type=liveness') ||
  process.argv.includes('--liveness') ||
  process.env.HEALTHCHECK_TYPE === 'liveness';

const maxAgeMs = Number(process.env.WORKER_HEARTBEAT_MAX_AGE_MS) || 45000;

try {
  // 1. Verify shared SQLite database connectivity (required for both liveness and readiness)
  const db = getDatabase();
  db.prepare('SELECT 1').get();

  // 2. Liveness check: DB connectivity confirms process and volume storage liveness
  if (isLivenessOnly) {
    process.exit(0);
  }

  // 3. Readiness check: Worker must have actively ticking heartbeat lease
  const status = getWorkerHeartbeatStatus(maxAgeMs);
  if (status.status === 'ok') {
    process.exit(0);
  } else {
    console.error(
      `[Worker Readiness Failed] status=${status.status}, ageMs=${status.ageMs ?? 'unknown'}, workerId=${status.workerId ?? 'none'}`
    );
    process.exit(1);
  }
} catch (err) {
  console.error(`[Worker Healthcheck Exception] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
