/**
 * TrueWeek Database — Next.js Server-Only Repository Singleton
 *
 * Binds `createPlannerRepository()` strictly to:
 *   - `getCurrentUser()` (`createServerAuth().getUser()` via `next/headers`)
 *   - `getDatabasePool()` (`@aws-amplifygen3/db-js` + `pg.Pool`)
 *
 * NEVER import this file into Client Components or browser bundles.
 */

import { getCurrentUser } from "@/lib/auth/server";
import { createPlannerRepository } from "./planner-repository";
import { getDatabasePool } from "./pool";

export const plannerRepository = createPlannerRepository({
  resolveAuth: getCurrentUser,
  getPool: getDatabasePool,
});
