/**
 * TrueWeek Planner — Next.js Server-Only Cloud Service Binding
 *
 * Binds `createCloudPlannerService` exclusively to:
 *   - `getCurrentUser()` (`createServerAuth().getUser()`)
 *   - `plannerRepository` (`@aws-amplifygen3/db-js` + `pg.Pool`)
 *
 * NEVER import this file into Client Components or browser bundles.
 */

import { getCurrentUser } from "@/lib/auth/server";
import { plannerRepository } from "@/lib/db/server-repository";
import { createCloudPlannerService } from "./cloud-service";

export const cloudPlannerService = createCloudPlannerService({
  resolveAuth: getCurrentUser,
  repository: plannerRepository,
});
