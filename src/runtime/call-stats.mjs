import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';

const context = new AsyncLocalStorage();
let workerContext;
const originalFetch = globalThis.fetch;
globalThis.fetch = function (...args) {
  countCall('api');
  return originalFetch.apply(this, args);
};

export function countCall(kind) {
  const active = context.getStore() ?? workerContext;
  if (!active) return;
  if (!['api', 'opencli', 'larkcli'].includes(kind)) throw new Error('Invalid call kind');
  active.db
    .prepare('UPDATE run_call_counts SET ' + kind + ' = ' + kind + ' + 1 WHERE run_id = ?')
    .run(active.runId);
}

export function callStatsEnv() {
  const active = context.getStore() ?? workerContext;
  return active
    ? { AUTOBOT_STATS_DATABASE: active.database, AUTOBOT_STATS_RUN_ID: active.runId }
    : {};
}

export async function withCallStats(database, runId, action) {
  const db = new DatabaseSync(database);
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    return await context.run({ db, database, runId }, action);
  } finally {
    db.close();
  }
}

export function useWorkerCallStats() {
  if (workerContext || !process.env.AUTOBOT_STATS_DATABASE || !process.env.AUTOBOT_STATS_RUN_ID)
    return;
  const database = process.env.AUTOBOT_STATS_DATABASE;
  const runId = process.env.AUTOBOT_STATS_RUN_ID;
  const db = new DatabaseSync(database);
  db.exec('PRAGMA busy_timeout = 5000');
  workerContext = { db, database, runId };
  process.once('exit', () => db.close());
}
