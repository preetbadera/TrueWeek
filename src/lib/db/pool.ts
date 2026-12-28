/**
 * TrueWeek Database — Server-Only PostgreSQL Pool & Transaction Helpers
 *
 * Uses `@aws-amplifygen3/db-js` (`createDatabaseConnector`) exclusively:
 * - Locally (`aws amplifygen3 local run`): connects via `AMPLIFY_BACKEND_URL`
 *   to the local stack's PostgreSQL 17 instance (no TLS).
 * - Deployed: connects via `AMPLIFY_BACKEND_BRANCH_ARN` and the Amplify
 *   Postgres relay with short-lived AWS Sign-In tokens and TLS verification.
 *
 * SECURITY:
 * - Connects as `amplify_admin`, which BYPASSES Row Level Security (RLS).
 *   Every query executed on this pool MUST explicitly filter and assign
 *   `user_id` derived from a verified `createServerAuth().getUser()` session.
 * - Never read `DATABASE_URL` or log connection credentials/tokens.
 * - Never import this file into Client Components or browser bundles.
 */

import { createDatabaseConnector } from "@aws-amplifygen3/db-js";
import { Pool, type PoolClient } from "pg";

export interface TransactionOptions {
  /** Override pool (used by integration tests with an isolated connector). */
  pool?: Pool;
  /** Per-transaction lock wait cap in ms (default 5000). */
  lockTimeoutMs?: number;
  /** Per-statement timeout in ms (default 8000). */
  statementTimeoutMs?: number;
  /** Use REPEATABLE READ snapshot for consistent multi-table reads. */
  isolationLevel?: "READ COMMITTED" | "REPEATABLE READ";
  /** Mark transaction READ ONLY when performing multi-table loads. */
  readOnly?: boolean;
}

const DEFAULT_LOCK_TIMEOUT_MS = 5000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 8000;

interface GlobalPoolCache {
  __trueweekPgPoolPromise?: Promise<Pool>;
  __trueweekPgPool?: Pool;
}

const globalForDb = globalThis as typeof globalThis & GlobalPoolCache;

function sanitizeTimeoutMs(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 100 || value > 60000) {
    return fallback;
  }
  return value;
}

/**
 * Creates a new `pg.Pool` backed by `@aws-amplifygen3/db-js`.
 * Callers creating standalone pools (such as tests) are responsible for calling `pool.end()`.
 */
export async function createAmplifyPgPool(options?: {
  backendUrl?: string;
  local?: boolean;
  max?: number;
}): Promise<Pool> {
  const connector = createDatabaseConnector({
    backendUrl: options?.backendUrl,
    local: options?.local,
  });
  const baseConfig = await connector.pgConfig();
  return new Pool({
    ...baseConfig,
    max: options?.max ?? baseConfig.max,
  });
}

/**
 * Returns the process-wide lazy singleton `pg.Pool` backed by `@aws-amplifygen3/db-js`.
 * Reused safely across Next.js HMR reloads in development.
 */
export async function getDatabasePool(): Promise<Pool> {
  if (globalForDb.__trueweekPgPool) {
    return globalForDb.__trueweekPgPool;
  }

  if (!globalForDb.__trueweekPgPoolPromise) {
    globalForDb.__trueweekPgPoolPromise = createAmplifyPgPool()
      .then((pool) => {
        globalForDb.__trueweekPgPool = pool;
        return pool;
      })
      .catch((error) => {
        globalForDb.__trueweekPgPoolPromise = undefined;
        throw error;
      });
  }

  return globalForDb.__trueweekPgPoolPromise;
}

/**
 * Runs a short database transaction with bounded `lock_timeout` and
 * `statement_timeout`. Rolls back cleanly on any failure and always releases
 * the connection. Never hold a transaction open across network/auth calls.
 */
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  options: TransactionOptions = {}
): Promise<T> {
  const pool = options.pool ?? (await getDatabasePool());
  const lockTimeoutMs = sanitizeTimeoutMs(
    options.lockTimeoutMs,
    DEFAULT_LOCK_TIMEOUT_MS
  );
  const statementTimeoutMs = sanitizeTimeoutMs(
    options.statementTimeoutMs,
    DEFAULT_STATEMENT_TIMEOUT_MS
  );
  const isolation =
    options.isolationLevel === "REPEATABLE READ"
      ? "REPEATABLE READ"
      : "READ COMMITTED";
  const accessMode = options.readOnly ? "READ ONLY" : "READ WRITE";

  const client = await pool.connect();
  let inTransaction = false;

  try {
    await client.query(`BEGIN ISOLATION LEVEL ${isolation} ${accessMode}`);
    inTransaction = true;
    await client.query(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms'`);
    await client.query(`SET LOCAL statement_timeout = '${statementTimeoutMs}ms'`);

    const result = await fn(client);
    await client.query("COMMIT");
    inTransaction = false;
    return result;
  } catch (error) {
    if (inTransaction) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original failure when rollback itself fails on a dropped socket.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}
