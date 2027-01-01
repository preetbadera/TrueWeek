"use server";

/**
 * TrueWeek Planner — Dual-Mode Next.js Server Actions (Guest & Cloud)
 *
 * Strictly exports only `async` Server Action functions at runtime (per
 * Next.js 16 `use server` rules). Keeps `history.ts` (`node:crypto`),
 * `import-prepare.ts`, and `plannerRepository` (`@aws-amplifygen3/db-js` / `pg`)
 * strictly server-side.
 *
 * Mode is determined exclusively on the server via `createServerAuth().getUser()`:
 * - Unauthenticated guests: existing stateless scheduler + localStorage flow.
 * - Authenticated users: PostgreSQL-backed authoritative load, explicit import,
 *   conflict resolution, CRUD saves, and atomic schedule transitions.
 */

import { cloudPlannerService } from "@/lib/planner/server-cloud";
import type {
  Activity,
  ActivityProgress,
  ApplyRescueRequest,
  ApplyRescueResponse,
  AvailabilitySettings,
  FixedCommitment,
  GenerateRescueRequest,
  GenerateRescueResponse,
  ImportGuestPlanRequest,
  ImportGuestPlanResponse,
  IsoDate,
  MarkSessionStatusRequest,
  MarkSessionStatusResponse,
  PlannerWorkspaceState,
  PlanWeekRequest,
  PlanWeekResponse,
  PreviewImportResponse,
  PriorProgressTotals,
  RestoreScheduleRequest,
  RestoreScheduleResponse,
  SavePlannerDataResponse,
  SimulateCommitmentRequest,
  SimulateCommitmentResponse,
} from "@/lib/planner/types";

export async function planWeekAction(
  request: PlanWeekRequest
): Promise<PlanWeekResponse> {
  return cloudPlannerService.planWeek(request);
}

export async function generateRescueAction(
  request: GenerateRescueRequest
): Promise<GenerateRescueResponse> {
  return cloudPlannerService.generateRescue(request);
}

export async function applyRescueAction(
  request: ApplyRescueRequest
): Promise<ApplyRescueResponse> {
  return cloudPlannerService.applyRescue(request);
}

export async function undoScheduleAction(
  request: RestoreScheduleRequest
): Promise<RestoreScheduleResponse> {
  return cloudPlannerService.restoreSchedule(request, "undo");
}

export async function redoScheduleAction(
  request: RestoreScheduleRequest
): Promise<RestoreScheduleResponse> {
  return cloudPlannerService.restoreSchedule(request, "redo");
}

export async function markSessionStatusAction(
  request: MarkSessionStatusRequest
): Promise<MarkSessionStatusResponse> {
  return cloudPlannerService.markSessionStatus(request);
}

export async function previewLocalImportAction(
  workspace: PlannerWorkspaceState
): Promise<PreviewImportResponse> {
  return cloudPlannerService.previewLocalImport(workspace);
}

export async function importGuestPlanAction(
  request: ImportGuestPlanRequest
): Promise<ImportGuestPlanResponse> {
  return cloudPlannerService.importGuestPlan(request);
}

export async function saveAvailabilityAction(input: {
  weekStartDate: IsoDate;
  availability: AvailabilitySettings;
}): Promise<SavePlannerDataResponse<AvailabilitySettings>> {
  return cloudPlannerService.saveAvailability(
    input.weekStartDate,
    input.availability
  );
}

export async function saveFixedCommitmentsAction(input: {
  weekStartDate: IsoDate;
  fixedCommitments: FixedCommitment[];
}): Promise<SavePlannerDataResponse<FixedCommitment[]>> {
  return cloudPlannerService.saveFixedCommitments(
    input.weekStartDate,
    input.fixedCommitments
  );
}

export async function saveActivitiesAction(input: {
  weekStartDate: IsoDate;
  activities: Activity[];
  progress: ActivityProgress[];
  priorProgressTotals: PriorProgressTotals[];
}): Promise<
  SavePlannerDataResponse<{
    activities: Activity[];
    progress: ActivityProgress[];
    priorProgressTotals: PriorProgressTotals[];
  }>
> {
  return cloudPlannerService.saveActivities(
    input.weekStartDate,
    input.activities,
    input.progress,
    input.priorProgressTotals
  );
}

export async function simulateCommitmentAction(
  request: SimulateCommitmentRequest
): Promise<SimulateCommitmentResponse> {
  return cloudPlannerService.simulateCommitment(request);
}
