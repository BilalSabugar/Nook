#!/usr/bin/env node
/**
 * Nook Background Worker Healthcheck Probe
 * Used by Docker Compose to ensure the dedicated background worker process
 * is actively ticking and renewing its heartbeat lease in SQLite.
 */

import { getWorkerHeartbeatStatus } from '../src/lib/db.ts';

const status = getWorkerHeartbeatStatus(45000);
if (status.status === 'ok') {
  process.exit(0);
} else {
  console.error(`[Worker Healthcheck Failed] status=${status.status}, ageMs=${status.ageMs ?? 'unknown'}`);
  process.exit(1);
}

