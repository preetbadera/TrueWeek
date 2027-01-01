/**
 * TrueWeek Planner — Server-Only Dual-Mode Orchestrator (Guest vs Cloud)
 *
 * Strictly server-side. Never imported by Client Components or browser bundles.
 *
 * MODE DETERMINATION:
 * - Always resolves identity exclusively on the server via `resolveAuth()`
 *   (bound in production to `createServerAuth().getUser()`).
 * - Never trusts any authentication flag, `user_id`, or option payload from
 *   the browser for authenticated database operations.
 *
 * MODES:
 * 1. `unauthenticated` (Guest mode): runs the existing stateless scheduler
 *    services with zero database access. Guest/localStorage behaviour is unchanged.
 * 2. `unavailable` (Auth backend down): fails closed — never falls back to
 *    guest/localStorage mode silently.
 * 3. `authenticated` (Verified user):
 *    - Loads the user's authoritative week snapshot from PostgreSQL.
 *    - If NO cloud planner exists yet for the user, returns
 *      `reason: "cloud_import_pending"` WITHOUT auto-importing localStorage
 *      data or overwriting either side (Step 8.5 owns explicit import).
 *    - Otherwise, executes the deterministic scheduler against the user's
 *      authoritative cloud state and persists successful transitions
 *      atomically with optimistic version checks.
 *    - If PostgreSQL write fails, returns `{ ok: false }` — never pretends the
 *      plan was saved and never falls back silently to localStorage.
 */

import { randomUUID } from "node:crypto";
import type { ServerAuthState } from "../auth/validation";
import type {
  AuthenticatedWeekSnapshot,
  PlannerRepository,
  RepositoryError,
} from "../db/planner-repository";
import type {
  Activity,
  ActivityProgress,
  AvailabilitySettings,
  FixedCommitment,
  IsoDate,
  PriorProgressTotals,
  ScheduleHistoryEntry,
  ScheduleHistoryState,
  WeeklySchedule,
  WeekRescueEvent,
} from "../scheduler/types";
import { isValidIsoDate, isValidTimeZone } from "../scheduler/validate";
import {
  mapActivitiesAndProgressIdsForUser,
  mapAvailabilityIdsForUser,
  mapFixedCommitmentsIdsForUser,
  prepareWorkspaceForCloudImport,
} from "./import-prepare";
import { buildImportPreview } from "./import-preview";
import { getLocalNowInTimezone } from "./session-status";
import {
  applyRescueService,
  generateRescueService,
  markSessionStatusService,
  planWeekService,
  redoScheduleService,
  simulateCommitmentService,
  undoScheduleService,
} from "./server-service";
import type {
  ApplyRescueRequest,
  ApplyRescueResponse,
  CloudPersistenceStatus,
  GenerateRescueRequest,
  GenerateRescueResponse,
  ImportGuestPlanRequest,
  ImportGuestPlanResponse,
  ImportPreviewCloudInfo,
  MarkSessionStatusRequest,
  MarkSessionStatusResponse,
  PlannerInputsPayload,
  PlannerWorkspaceState,
  PlanWeekRequest,
  PlanWeekResponse,
  PreviewImportResponse,
  RestoreScheduleRequest,
  RestoreScheduleResponse,
  SavePlannerDataResponse,
  SimulateCommitmentRequest,
  SimulateCommitmentResponse,
} from "./types";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * Returns true when the authenticated user already has any persisted cloud
 * planner data (settings, commitments, activities, workspace, or schedule).
 */
export function hasAnyCloudPlannerData(
  snapshot: AuthenticatedWeekSnapshot
): boolean {
  return Boolean(
    snapshot.availability ||
      snapshot.fixedCommitments.length > 0 ||
      snapshot.activities.length > 0 ||
      snapshot.workspace ||
      snapshot.schedule ||
      snapshot.rescueEvents.length > 0
  );
}

/**
 * Converts an authoritative PostgreSQL snapshot into a `PlannerWorkspaceState`
 * for initial server rendering when `cloud_ready` is active.
 */
export function mapSnapshotToWorkspaceState(
  snapshot: AuthenticatedWeekSnapshot
): PlannerWorkspaceState | null {
  if (!snapshot.availability) {
    return null;
  }

  return {
    schemaVersion: 1,
    weekStartDate: snapshot.weekStartDate,
    availability: snapshot.availability,
    fixedCommitments: snapshot.fixedCommitments,
    activities: snapshot.activities,
    progress: snapshot.progress,
    priorProgressTotals: snapshot.priorProgressTotals,
    cutoff: snapshot.workspace?.cutoff ?? undefined,
    preRescueCutoff: snapshot.workspace?.preRescueCutoff ?? null,
    temporaryBlockedIntervals:
      snapshot.workspace?.temporaryBlockedIntervals ?? [],
    rescueEvents: snapshot.rescueEvents,
    schedule: snapshot.schedule,
    history: snapshot.history,
    needsRecalculation:
      snapshot.workspace?.needsRecalculation ?? snapshot.schedule === null,
  };
}

function buildAuthoritativeInputs(
  snapshot: AuthenticatedWeekSnapshot
): PlannerInputsPayload {
  return {
    weekStartDate: snapshot.weekStartDate,
    availability: snapshot.availability!,
    fixedCommitments: snapshot.fixedCommitments,
    activities: snapshot.activities,
    progress: snapshot.progress,
    priorProgressTotals: snapshot.priorProgressTotals,
    cutoff: snapshot.workspace?.cutoff ?? undefined,
    temporaryBlockedIntervals:
      snapshot.workspace?.temporaryBlockedIntervals ?? [],
    rescueEvents: snapshot.rescueEvents,
  };
}

function mapRepoErrorReason(
  error: RepositoryError
):
  | "unauthenticated"
  | "auth_unavailable"
  | "validation_failed"
  | "version_conflict"
  | "database_error" {
  switch (error.code) {
    case "unauthenticated":
      return "unauthenticated";
    case "auth_unavailable":
      return "auth_unavailable";
    case "validation_failed":
      return "validation_failed";
    case "version_conflict":
    case "conflict":
    case "not_found":
      return "version_conflict";
    default:
      return "database_error";
  }
}

/**
 * Ensures newly generated schedules carry a valid UUID `id` so PostgreSQL
 * `weekly_schedules.id` (`uuid`) always accepts them without altering
 * deterministic scheduler internals.
 */
function ensureUuidScheduleAndHistory(
  schedule: WeeklySchedule,
  history: ScheduleHistoryState
): { schedule: WeeklySchedule; history: ScheduleHistoryState } {
  const scheduleId = isUuid(schedule.id) ? schedule.id : randomUUID();

  const normalizeEntry = (entry: ScheduleHistoryEntry): ScheduleHistoryEntry => ({
    ...entry,
    id: isUuid(entry.id) ? entry.id : randomUUID(),
    scheduleId,
    beforeSnapshot: {
      ...entry.beforeSnapshot,
      id: scheduleId,
    },
    afterSnapshot: {
      ...entry.afterSnapshot,
      id: scheduleId,
    },
  });

  return {
    schedule: {
      ...schedule,
      id: scheduleId,
    },
    history: {
      ...history,
      scheduleId,
      undoStack: history.undoStack.map(normalizeEntry),
      redoStack: history.redoStack.map(normalizeEntry),
    },
  };
}

function mapSnapshotToCloudInfo(
  snapshot: AuthenticatedWeekSnapshot
): ImportPreviewCloudInfo {
  const logical = new Set<string>();
  for (const c of snapshot.fixedCommitments) {
    logical.add(
      c.overnightLink ? `overnight:${c.overnightLink.linkedOccurrenceId}` : c.id
    );
  }
  return {
    exists: hasAnyCloudPlannerData(snapshot),
    weekStartDate: snapshot.weekStartDate,
    hasAvailability: snapshot.availability !== null,
    fixedCommitmentCount: snapshot.fixedCommitments.length,
    logicalCommitmentCount: logical.size,
    activityCount: snapshot.activities.length,
    progressCount: snapshot.progress.length,
    priorProgressCount: snapshot.priorProgressTotals.length,
    hasSchedule: snapshot.schedule !== null,
    scheduleVersion: snapshot.schedule?.version ?? null,
    rescueEventCount: snapshot.rescueEvents.length,
    historyEntryCount: snapshot.history
      ? snapshot.history.undoStack.length + snapshot.history.redoStack.length
      : 0,
    needsRecalculation:
      snapshot.workspace?.needsRecalculation ?? snapshot.schedule === null,
  };
}

const PENDING_IMPORT_MESSAGE =
  "No cloud planner is saved for your account yet. Your existing local browser plan is preserved and has not been imported or overwritten. Click Review & Import Plan to preview and import it safely.";

export interface CloudPlannerServiceDeps {
  resolveAuth: () => Promise<ServerAuthState>;
  repository: PlannerRepository;
  /** Optional injectable server clock for deterministic testing (defaults to `() => new Date()`). */
  now?: () => Date;
}

function getLocalNowFromDate(
  timezone: string,
  referenceDate: Date
): { date: IsoDate; minute: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(referenceDate);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const rawHour = Number(get("hour"));
  const hour = rawHour === 24 ? 0 : rawHour;
  const min = Number(get("minute"));
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  return { date, minute: hour * 60 + min };
}

export function createCloudPlannerService(deps: CloudPlannerServiceDeps) {
  async function loadCloudSnapshotOrError(weekStartDate: string): Promise<
    | { ok: true; snapshot: AuthenticatedWeekSnapshot }
    | {
        ok: false;
        reason:
          | "unauthenticated"
          | "auth_unavailable"
          | "cloud_import_pending"
          | "validation_failed"
          | "version_conflict"
          | "database_error";
        message: string;
      }
  > {
    const snapRes = await deps.repository.loadAuthenticatedWeekSnapshot(weekStartDate);
    if (!snapRes.ok) {
      return {
        ok: false,
        reason: mapRepoErrorReason(snapRes.error),
        message: snapRes.error.message,
      };
    }

    if (!hasAnyCloudPlannerData(snapRes.data)) {
      return {
        ok: false,
        reason: "cloud_import_pending",
        message: PENDING_IMPORT_MESSAGE,
      };
    }

    if (!snapRes.data.availability) {
      return {
        ok: false,
        reason: "validation_failed",
        message:
          "Your cloud account is missing availability settings. Complete cloud setup or import before generating a plan.",
      };
    }

    return { ok: true, snapshot: snapRes.data };
  }

  return {
    /**
     * Server-side loader for `/planner` SSR. Never writes to PostgreSQL and
     * never overwrites guest `localStorage`.
     */
    async loadInitialPlannerState(weekStartDate: string): Promise<{
      initialAuth: ServerAuthState;
      cloudStatus: CloudPersistenceStatus;
      initialCloudWorkspace: PlannerWorkspaceState | null;
    }> {
      const initialAuth = await deps.resolveAuth();
      if (initialAuth.status === "unauthenticated") {
        return {
          initialAuth,
          cloudStatus: { mode: "guest" },
          initialCloudWorkspace: null,
        };
      }
      if (initialAuth.status === "unavailable") {
        return {
          initialAuth,
          cloudStatus: {
            mode: "auth_unavailable",
            message: initialAuth.message,
          },
          initialCloudWorkspace: null,
        };
      }

      const snapRes = await deps.repository.loadAuthenticatedWeekSnapshot(weekStartDate);
      if (!snapRes.ok) {
        return {
          initialAuth,
          cloudStatus: {
            mode: "cloud_error",
            message: snapRes.error.message,
          },
          initialCloudWorkspace: null,
        };
      }

      if (!hasAnyCloudPlannerData(snapRes.data)) {
        return {
          initialAuth,
          cloudStatus: {
            mode: "authenticated_pending_import",
            weekStartDate,
          },
          initialCloudWorkspace: null,
        };
      }

      return {
        initialAuth,
        cloudStatus: {
          mode: "authenticated_ready",
          weekStartDate,
          hasSchedule: snapRes.data.schedule !== null,
          version: snapRes.data.schedule?.version ?? null,
        },
        initialCloudWorkspace: mapSnapshotToWorkspaceState(snapRes.data),
      };
    },

    // -----------------------------------------------------------------------
    // 1. planWeek
    // -----------------------------------------------------------------------
    async planWeek(request: PlanWeekRequest): Promise<PlanWeekResponse> {
      const auth = await deps.resolveAuth();
      if (auth.status === "unauthenticated") {
        const guest = planWeekService(request);
        return guest.ok ? { ...guest, persistence: "guest" } : guest;
      }
      if (auth.status === "unavailable") {
        return {
          ok: false,
          reason: "auth_unavailable",
          message: auth.message,
        };
      }

      const loaded = await loadCloudSnapshotOrError(request.weekStartDate);
      if (!loaded.ok) {
        return loaded;
      }
      const { snapshot } = loaded;
      const cloudSchedule = snapshot.schedule;

      // Optimistic concurrency: reject stale browser view before computing/writing
      const clientVersion = request.previousSchedule?.version ?? null;
      const cloudVersion = cloudSchedule?.version ?? null;
      if (clientVersion !== null && cloudVersion !== clientVersion) {
        return {
          ok: false,
          reason: "version_conflict",
          message: `Your view is out of date (local v${clientVersion}, cloud v${cloudVersion ?? "none"}). Reload to see the latest saved schedule.`,
        };
      }
      if (clientVersion === null && cloudVersion !== null) {
        return {
          ok: false,
          reason: "version_conflict",
          message: `A cloud schedule (v${cloudVersion}) already exists for this week. Reload before recalculating.`,
        };
      }

      const authInputs = buildAuthoritativeInputs(snapshot);
      // Enforce server clock in the user's configured timezone so current-week
      // planning never places new sessions in elapsed time.
      const serverNow = getLocalNowInTimezone(snapshot.availability!.timezone);
      const computed = planWeekService({
        ...authInputs,
        previousSchedule: cloudSchedule,
        previousHistory: snapshot.history,
        now: { date: serverNow.date, minute: serverNow.minute },
        generatedBy: cloudSchedule ? "recalculate" : "initial_plan",
        generatedAt: request.generatedAt,
      });
      if (!computed.ok) {
        return computed;
      }

      const normalized = ensureUuidScheduleAndHistory(
        computed.schedule,
        computed.history
      );

      const persistedCutoff =
        computed.appliedCutoff ?? snapshot.workspace?.cutoff ?? null;
      const persisted = await deps.repository.commitScheduleTransition({
        weekStartDate: snapshot.weekStartDate,
        expectedVersion: cloudVersion,
        schedule: normalized.schedule,
        history: normalized.history,
        workspace: {
          cutoff: persistedCutoff,
          preRescueCutoff: persistedCutoff,
          temporaryBlockedIntervals:
            snapshot.workspace?.temporaryBlockedIntervals ?? [],
          needsRecalculation: false,
        },
      });

      if (!persisted.ok) {
        return {
          ok: false,
          reason: mapRepoErrorReason(persisted.error),
          message: persisted.error.message,
        };
      }

      return {
        ok: true,
        schedule: persisted.data.schedule,
        history: persisted.data.history,
        ...(computed.appliedCutoff
          ? { appliedCutoff: computed.appliedCutoff }
          : {}),
        warnings: computed.warnings,
        persistence: "cloud",
      };
    },

    // -----------------------------------------------------------------------
    // 2. generateRescue
    // -----------------------------------------------------------------------
    async generateRescue(
      request: GenerateRescueRequest
    ): Promise<GenerateRescueResponse> {
      const auth = await deps.resolveAuth();
      if (auth.status === "unauthenticated") {
        const guest = generateRescueService(request);
        return guest.ok ? { ...guest, persistence: "guest" } : guest;
      }
      if (auth.status === "unavailable") {
        return {
          ok: false,
          reason: "auth_unavailable",
          message: auth.message,
        };
      }

      const loaded = await loadCloudSnapshotOrError(request.inputs.weekStartDate);
      if (!loaded.ok) {
        return loaded;
      }
      const { snapshot } = loaded;
      if (!snapshot.schedule) {
        return {
          ok: false,
          reason: "stale_constraints",
          message:
            "Generate a cloud weekly schedule first before running Week Rescue.",
        };
      }

      if (request.currentSchedule?.version !== snapshot.schedule.version) {
        return {
          ok: false,
          reason: "version_conflict",
          message: `Your view is out of date (local v${request.currentSchedule?.version ?? "none"}, cloud v${snapshot.schedule.version}). Reload before running Week Rescue.`,
        };
      }

      const authInputs = buildAuthoritativeInputs(snapshot);
      const eventWithUuid: WeekRescueEvent = {
        ...request.event,
        id: isUuid(request.event.id) ? request.event.id : randomUUID(),
        sourceScheduleVersion: snapshot.schedule.version,
        status: "pending",
      };

      const computed = generateRescueService({
        currentSchedule: snapshot.schedule,
        inputs: authInputs,
        event: eventWithUuid,
        existingRescueEvents: snapshot.rescueEvents,
        missedSessionIds: request.missedSessionIds,
        generatedAt: request.generatedAt,
      });
      if (!computed.ok) {
        return computed;
      }

      // Persist pending rescue event so applyRescue reads server-trusted options.
      const savedEvent = await deps.repository.upsertWeekRescueEvent(
        computed.event
      );
      if (!savedEvent.ok) {
        return {
          ok: false,
          reason: mapRepoErrorReason(savedEvent.error),
          message: savedEvent.error.message,
        };
      }

      return {
        ...computed,
        event: savedEvent.data,
        persistence: "cloud",
      };
    },

    // -----------------------------------------------------------------------
    // 3. applyRescue
    // -----------------------------------------------------------------------
    async applyRescue(
      request: ApplyRescueRequest
    ): Promise<ApplyRescueResponse> {
      const auth = await deps.resolveAuth();
      if (auth.status === "unauthenticated") {
        const guest = applyRescueService(request);
        return guest.ok ? { ...guest, persistence: "guest" } : guest;
      }
      if (auth.status === "unavailable") {
        return {
          ok: false,
          reason: "auth_unavailable",
          message: auth.message,
        };
      }

      const loaded = await loadCloudSnapshotOrError(request.inputs.weekStartDate);
      if (!loaded.ok) {
        return loaded;
      }
      const { snapshot } = loaded;
      if (!snapshot.schedule || !snapshot.history) {
        return {
          ok: false,
          reason: "stale_constraints",
          message:
            "Generate a cloud weekly schedule first before applying Week Rescue.",
        };
      }

      if (request.currentSchedule?.version !== snapshot.schedule.version) {
        return {
          ok: false,
          reason: "version_conflict",
          message: `Schedule changed in another session (local v${request.currentSchedule?.version ?? "none"}, cloud v${snapshot.schedule.version}). Reload and regenerate recovery options.`,
        };
      }

      // Trust ONLY the persisted pending rescue event from PostgreSQL.
      const authoritativeEvent = snapshot.rescueEvents.find(
        (evt) => evt.id === request.event?.id
      );
      if (!authoritativeEvent) {
        return {
          ok: false,
          reason: "invalid_state",
          message:
            "This Week Rescue event was not found in your cloud account. Generate recovery options again.",
        };
      }

      const authInputs = buildAuthoritativeInputs(snapshot);
      const applied = applyRescueService({
        currentSchedule: snapshot.schedule,
        history: snapshot.history,
        inputs: authInputs,
        event: authoritativeEvent,
        selectedOptionId: request.selectedOptionId,
        resolvedAt: request.resolvedAt,
      });
      if (!applied.ok) {
        return applied;
      }

      const normalized = ensureUuidScheduleAndHistory(
        applied.schedule,
        applied.history
      );
      const hadPriorApplied = snapshot.rescueEvents.some(
        (evt) => evt.status === "applied"
      );
      const nextPreRescueCutoff = hadPriorApplied
        ? snapshot.workspace?.preRescueCutoff ?? null
        : applied.previousCutoff;

      const persisted = await deps.repository.commitScheduleTransition({
        weekStartDate: snapshot.weekStartDate,
        expectedVersion: snapshot.schedule.version,
        schedule: normalized.schedule,
        history: normalized.history,
        rescueEvents: applied.rescueEvents,
        ...(applied.progressUpdated
          ? {
              progress: applied.progress.map((p) => ({
                ...p,
                id: isUuid(p.id) ? p.id : randomUUID(),
              })),
            }
          : {}),
        workspace: {
          cutoff: applied.appliedCutoff,
          preRescueCutoff: nextPreRescueCutoff,
          temporaryBlockedIntervals:
            snapshot.workspace?.temporaryBlockedIntervals ?? [],
          needsRecalculation: false,
        },
      });

      if (!persisted.ok) {
        return {
          ok: false,
          reason: mapRepoErrorReason(persisted.error),
          message: persisted.error.message,
        };
      }

      const savedEntry =
        persisted.data.history.undoStack[
          persisted.data.history.undoStack.length - 1
        ] ?? applied.entry;

      return {
        ok: true,
        schedule: persisted.data.schedule,
        history: persisted.data.history,
        rescueEvents: persisted.data.rescueEvents,
        progress: applied.progress,
        progressUpdated: applied.progressUpdated,
        appliedCutoff: applied.appliedCutoff,
        previousCutoff: applied.previousCutoff,
        entry: savedEntry,
        persistence: "cloud",
      };
    },

    // -----------------------------------------------------------------------
    // 4. undoSchedule & redoSchedule
    // -----------------------------------------------------------------------
    async restoreSchedule(
      request: RestoreScheduleRequest,
      direction: "undo" | "redo"
    ): Promise<RestoreScheduleResponse> {
      const auth = await deps.resolveAuth();
      if (auth.status === "unauthenticated") {
        const guest =
          direction === "undo"
            ? undoScheduleService(request)
            : redoScheduleService(request);
        return guest.ok ? { ...guest, persistence: "guest" } : guest;
      }
      if (auth.status === "unavailable") {
        return {
          ok: false,
          reason: "auth_unavailable",
          message: auth.message,
        };
      }

      const loaded = await loadCloudSnapshotOrError(request.inputs.weekStartDate);
      if (!loaded.ok) {
        return loaded;
      }
      const { snapshot } = loaded;
      if (!snapshot.schedule || !snapshot.history) {
        return {
          ok: false,
          reason: "stack_empty",
          message: "No cloud schedule history is available for this week.",
        };
      }

      if (request.expectedVersion !== snapshot.schedule.version) {
        return {
          ok: false,
          reason: "version_conflict",
          message: `Schedule changed in another session (expected v${request.expectedVersion}, cloud v${snapshot.schedule.version}). Reload before trying to ${direction === "undo" ? "undo" : "re-apply"}.`,
        };
      }

      const authInputs = buildAuthoritativeInputs(snapshot);
      const restoreRequest: RestoreScheduleRequest = {
        history: snapshot.history,
        currentSchedule: snapshot.schedule,
        inputs: authInputs,
        expectedVersion: snapshot.schedule.version,
        previousCutoff: snapshot.workspace?.preRescueCutoff ?? null,
      };
      const restored =
        direction === "undo"
          ? undoScheduleService(restoreRequest)
          : redoScheduleService(restoreRequest);
      if (!restored.ok) {
        return restored;
      }

      const normalized = ensureUuidScheduleAndHistory(
        restored.schedule,
        restored.history
      );
      const nextCutoff = restored.cutoffUpdated
        ? restored.nextCutoff
        : snapshot.workspace?.cutoff ?? null;

      const persisted = await deps.repository.commitScheduleTransition({
        weekStartDate: snapshot.weekStartDate,
        expectedVersion: snapshot.schedule.version,
        schedule: normalized.schedule,
        history: normalized.history,
        rescueEvents: restored.rescueEvents,
        ...(restored.progressUpdated
          ? {
              progress: restored.progress.map((p) => ({
                ...p,
                id: isUuid(p.id) ? p.id : randomUUID(),
              })),
            }
          : {}),
        workspace: {
          cutoff: nextCutoff,
          preRescueCutoff: snapshot.workspace?.preRescueCutoff ?? null,
          temporaryBlockedIntervals:
            snapshot.workspace?.temporaryBlockedIntervals ?? [],
          needsRecalculation: false,
        },
      });

      if (!persisted.ok) {
        return {
          ok: false,
          reason: mapRepoErrorReason(persisted.error),
          message: persisted.error.message,
        };
      }

      return {
        ok: true,
        schedule: persisted.data.schedule,
        history: persisted.data.history,
        rescueEvents: persisted.data.rescueEvents,
        progress: restored.progress,
        progressUpdated: restored.progressUpdated,
        nextCutoff: restored.nextCutoff,
        cutoffUpdated: restored.cutoffUpdated,
        ...(restored.updatedRescueEventStatus
          ? { updatedRescueEventStatus: restored.updatedRescueEventStatus }
          : {}),
        persistence: "cloud",
      };
    },

    // -----------------------------------------------------------------------
    // 4b. markSessionStatus (Explicit Done / Missed Check-in)
    // -----------------------------------------------------------------------
    async markSessionStatus(
      request: MarkSessionStatusRequest
    ): Promise<MarkSessionStatusResponse> {
      const auth = await deps.resolveAuth();
      if (auth.status === "unauthenticated") {
        const guest = markSessionStatusService(request);
        return guest.ok ? { ...guest, persistence: "guest" } : guest;
      }
      if (auth.status === "unavailable") {
        return {
          ok: false,
          reason: "auth_unavailable",
          message: auth.message,
        };
      }

      const loaded = await loadCloudSnapshotOrError(request.inputs.weekStartDate);
      if (!loaded.ok) {
        return loaded;
      }
      const { snapshot } = loaded;
      if (!snapshot.schedule) {
        return {
          ok: false,
          reason: "stale_constraints",
          message: "Generate a cloud weekly schedule before checking in sessions.",
        };
      }

      if (request.currentSchedule?.version !== snapshot.schedule.version) {
        return {
          ok: false,
          reason: "version_conflict",
          message: `Your view is out of date (local v${request.currentSchedule?.version ?? "none"}, cloud v${snapshot.schedule.version}). Reload before checking in sessions.`,
        };
      }

      const authInputs = buildAuthoritativeInputs(snapshot);
      // Always enforce server clock & server audit timestamp in cloud mode
      const serverNow = getLocalNowInTimezone(snapshot.availability!.timezone);
      const serverUpdatedAt = new Date().toISOString();
      const computed = markSessionStatusService({
        currentSchedule: snapshot.schedule,
        history: snapshot.history,
        inputs: authInputs,
        sessionId: request.sessionId,
        newStatus: request.newStatus,
        now: serverNow,
        updatedAt: serverUpdatedAt,
      });
      if (!computed.ok) {
        return computed;
      }

      const normalized = ensureUuidScheduleAndHistory(
        computed.schedule,
        computed.history
      );
      const progressWithUuids = computed.progress.map((p) => ({
        ...p,
        id: isUuid(p.id) ? p.id : randomUUID(),
      }));

      const persisted = await deps.repository.commitScheduleTransition({
        weekStartDate: snapshot.weekStartDate,
        expectedVersion: snapshot.schedule.version,
        schedule: normalized.schedule,
        history: normalized.history,
        progress: progressWithUuids,
        workspace: {
          cutoff: snapshot.workspace?.cutoff ?? null,
          preRescueCutoff: snapshot.workspace?.preRescueCutoff ?? null,
          temporaryBlockedIntervals:
            snapshot.workspace?.temporaryBlockedIntervals ?? [],
          needsRecalculation: false,
        },
      });

      if (!persisted.ok) {
        return {
          ok: false,
          reason: mapRepoErrorReason(persisted.error),
          message: persisted.error.message,
        };
      }

      return {
        ok: true,
        schedule: persisted.data.schedule,
        history: persisted.data.history,
        progress: progressWithUuids,
        persistence: "cloud",
      };
    },

    // -----------------------------------------------------------------------
    // 5. Explicit Import Preview (Read-Only, Zero Mutations)
    // -----------------------------------------------------------------------
    async previewLocalImport(
      rawWorkspace: PlannerWorkspaceState
    ): Promise<PreviewImportResponse> {
      const auth = await deps.resolveAuth();
      if (auth.status === "unauthenticated") {
        return {
          ok: false,
          reason: "unauthenticated",
          message: "Sign in to review and import your local plan.",
        };
      }
      if (auth.status === "unavailable") {
        return {
          ok: false,
          reason: "auth_unavailable",
          message: auth.message,
        };
      }

      const preview = buildImportPreview(rawWorkspace);
      const targetWeek = preview.weekStartDate || rawWorkspace?.weekStartDate;
      if (!targetWeek || !/^\d{4}-\d{2}-\d{2}$/.test(targetWeek)) {
        return {
          ok: false,
          reason: "validation_failed",
          message: "Local workspace is missing a valid Monday weekStartDate.",
        };
      }

      const snapRes = await deps.repository.loadAuthenticatedWeekSnapshot(targetWeek);
      if (!snapRes.ok) {
        return {
          ok: false,
          reason:
            snapRes.error.code === "unauthenticated"
              ? "unauthenticated"
              : snapRes.error.code === "auth_unavailable"
                ? "auth_unavailable"
                : snapRes.error.code === "validation_failed"
                  ? "validation_failed"
                  : "database_error",
          message: snapRes.error.message,
        };
      }

      return {
        ok: true,
        preview,
        cloud: mapSnapshotToCloudInfo(snapRes.data),
      };
    },

    // -----------------------------------------------------------------------
    // 6. Explicit Atomic Import / Conflict Replacement
    // -----------------------------------------------------------------------
    async importGuestPlan(
      request: ImportGuestPlanRequest
    ): Promise<ImportGuestPlanResponse> {
      const auth = await deps.resolveAuth();
      if (auth.status === "unauthenticated") {
        return {
          ok: false,
          reason: "unauthenticated",
          message: "Sign in to import your local plan to your account.",
        };
      }
      if (auth.status === "unavailable") {
        return {
          ok: false,
          reason: "auth_unavailable",
          message: auth.message,
        };
      }

      if (
        request.mode !== "import_if_empty" &&
        request.mode !== "replace_existing"
      ) {
        return {
          ok: false,
          reason: "validation_failed",
          message: "Invalid import mode requested.",
        };
      }

      if (request.mode === "replace_existing" && request.confirmReplace !== true) {
        return {
          ok: false,
          reason: "confirmation_required",
          message:
            "Please confirm that you want to replace your existing cloud plan before continuing.",
        };
      }

      const preview = buildImportPreview(request.workspace);
      if (!preview.valid) {
        const first = preview.errors[0];
        return {
          ok: false,
          reason: "validation_failed",
          message: first
            ? `${first.field}: ${first.message}`
            : "Local planner data failed validation and was not imported.",
          preview,
        };
      }

      const minimumScheduleVersion =
        request.mode === "replace_existing" &&
        typeof request.expectedCloudVersion === "number" &&
        request.expectedCloudVersion >= 1
          ? request.expectedCloudVersion + 1
          : undefined;

      const prepared = prepareWorkspaceForCloudImport(
        auth.user.id,
        request.workspace,
        { minimumScheduleVersion }
      );

      const saved = await deps.repository.importOrReplaceWeekTransaction({
        mode: request.mode,
        confirmReplace: request.confirmReplace,
        expectedCloudVersion: request.expectedCloudVersion,
        weekStartDate: prepared.workspace.weekStartDate,
        availability: prepared.availability,
        fixedCommitments: prepared.fixedCommitments,
        activities: prepared.activities,
        progress: prepared.progress,
        priorProgressTotals: prepared.priorProgressTotals,
        workspace: {
          cutoff: prepared.workspace.cutoff,
          preRescueCutoff: prepared.workspace.preRescueCutoff,
          temporaryBlockedIntervals: prepared.workspace.temporaryBlockedIntervals,
          needsRecalculation: prepared.workspace.needsRecalculation,
        },
        schedule: prepared.schedule,
        rescueEvents: prepared.rescueEvents,
        history: prepared.history,
      });

      if (!saved.ok) {
        return {
          ok: false,
          reason:
            saved.error.code === "conflict"
              ? "conflict"
              : saved.error.code === "version_conflict"
                ? "version_conflict"
                : saved.error.code === "unauthenticated"
                  ? "unauthenticated"
                  : saved.error.code === "auth_unavailable"
                    ? "auth_unavailable"
                    : saved.error.code === "validation_failed"
                      ? "validation_failed"
                      : "database_error",
          message: saved.error.message,
        };
      }

      const mappedWorkspace = mapSnapshotToWorkspaceState(saved.data)!;
      return {
        ok: true,
        workspace: mappedWorkspace,
        cloudStatus: {
          mode: "authenticated_ready",
          weekStartDate: saved.data.weekStartDate,
          hasSchedule: saved.data.schedule !== null,
          version: saved.data.schedule?.version ?? null,
        },
        mappedIdCount: prepared.idMapSummary.mappedCount,
        replacedExisting: request.mode === "replace_existing",
      };
    },

    // -----------------------------------------------------------------------
    // 7. Authenticated Direct CRUD Persistence
    // -----------------------------------------------------------------------
    async saveAvailability(
      weekStartDate: IsoDate,
      availability: AvailabilitySettings
    ): Promise<SavePlannerDataResponse<AvailabilitySettings>> {
      const auth = await deps.resolveAuth();
      if (auth.status === "unauthenticated") {
        return {
          ok: false,
          reason: "unauthenticated",
          message: "Your session expired. Sign in again to save availability changes.",
        };
      }
      if (auth.status === "unavailable") {
        return {
          ok: false,
          reason: "auth_unavailable",
          message: auth.message,
        };
      }

      const existing = await loadCloudSnapshotOrError(weekStartDate);
      if (!existing.ok) {
        return {
          ok: false,
          reason:
            existing.reason === "cloud_import_pending"
              ? "cloud_import_pending"
              : existing.reason === "validation_failed"
                ? "validation_failed"
                : existing.reason === "unauthenticated"
                  ? "unauthenticated"
                  : existing.reason === "auth_unavailable"
                    ? "auth_unavailable"
                    : "database_error",
          message: existing.message,
        };
      }

      const mapped = mapAvailabilityIdsForUser(auth.user.id, availability);
      const saved = await deps.repository.saveAvailabilityAndInvalidateWeek(
        weekStartDate,
        mapped
      );
      if (!saved.ok) {
        return {
          ok: false,
          reason:
            saved.error.code === "validation_failed"
              ? "validation_failed"
              : saved.error.code === "unauthenticated"
                ? "unauthenticated"
                : saved.error.code === "auth_unavailable"
                  ? "auth_unavailable"
                  : saved.error.code === "conflict"
                    ? "conflict"
                    : "database_error",
          message: saved.error.message,
        };
      }
      return { ok: true, data: saved.data, needsRecalculation: true };
    },

    async saveFixedCommitments(
      weekStartDate: IsoDate,
      fixedCommitments: FixedCommitment[]
    ): Promise<SavePlannerDataResponse<FixedCommitment[]>> {
      const auth = await deps.resolveAuth();
      if (auth.status === "unauthenticated") {
        return {
          ok: false,
          reason: "unauthenticated",
          message: "Your session expired. Sign in again to save fixed commitments.",
        };
      }
      if (auth.status === "unavailable") {
        return {
          ok: false,
          reason: "auth_unavailable",
          message: auth.message,
        };
      }

      const existing = await loadCloudSnapshotOrError(weekStartDate);
      if (!existing.ok) {
        return {
          ok: false,
          reason:
            existing.reason === "cloud_import_pending"
              ? "cloud_import_pending"
              : existing.reason === "validation_failed"
                ? "validation_failed"
                : existing.reason === "unauthenticated"
                  ? "unauthenticated"
                  : existing.reason === "auth_unavailable"
                    ? "auth_unavailable"
                    : "database_error",
          message: existing.message,
        };
      }

      const mapped = mapFixedCommitmentsIdsForUser(auth.user.id, fixedCommitments);
      const saved = await deps.repository.saveFixedCommitmentsAndInvalidateWeek(
        weekStartDate,
        mapped
      );
      if (!saved.ok) {
        return {
          ok: false,
          reason:
            saved.error.code === "validation_failed"
              ? "validation_failed"
              : saved.error.code === "unauthenticated"
                ? "unauthenticated"
                : saved.error.code === "auth_unavailable"
                  ? "auth_unavailable"
                  : saved.error.code === "conflict"
                    ? "conflict"
                    : "database_error",
          message: saved.error.message,
        };
      }
      return { ok: true, data: saved.data, needsRecalculation: true };
    },

    async saveActivities(
      weekStartDate: IsoDate,
      activities: Activity[],
      progress: ActivityProgress[],
      priorProgressTotals: PriorProgressTotals[]
    ): Promise<
      SavePlannerDataResponse<{
        activities: Activity[];
        progress: ActivityProgress[];
        priorProgressTotals: PriorProgressTotals[];
      }>
    > {
      const auth = await deps.resolveAuth();
      if (auth.status === "unauthenticated") {
        return {
          ok: false,
          reason: "unauthenticated",
          message: "Your session expired. Sign in again to save activities.",
        };
      }
      if (auth.status === "unavailable") {
        return {
          ok: false,
          reason: "auth_unavailable",
          message: auth.message,
        };
      }

      const existing = await loadCloudSnapshotOrError(weekStartDate);
      if (!existing.ok) {
        return {
          ok: false,
          reason:
            existing.reason === "cloud_import_pending"
              ? "cloud_import_pending"
              : existing.reason === "validation_failed"
                ? "validation_failed"
                : existing.reason === "unauthenticated"
                  ? "unauthenticated"
                  : existing.reason === "auth_unavailable"
                    ? "auth_unavailable"
                    : "database_error",
          message: existing.message,
        };
      }

      const mapped = mapActivitiesAndProgressIdsForUser(
        auth.user.id,
        activities,
        progress,
        priorProgressTotals
      );
      const saved = await deps.repository.saveActivitiesProgressAndInvalidateWeek(
        weekStartDate,
        mapped.activities,
        mapped.progress,
        mapped.priorProgressTotals
      );
      if (!saved.ok) {
        return {
          ok: false,
          reason:
            saved.error.code === "validation_failed"
              ? "validation_failed"
              : saved.error.code === "unauthenticated"
                ? "unauthenticated"
                : saved.error.code === "auth_unavailable"
                  ? "auth_unavailable"
                  : saved.error.code === "conflict"
                    ? "conflict"
                    : "database_error",
          message: saved.error.message,
        };
      }
      return { ok: true, data: saved.data, needsRecalculation: true };
    },

    // -----------------------------------------------------------------------
    // 8. Read-Only "Can I Say Yes?" Simulation (Authenticated Cloud Only)
    // -----------------------------------------------------------------------
    async simulateCommitment(
      request: SimulateCommitmentRequest
    ): Promise<SimulateCommitmentResponse> {
      try {
        const auth = await deps.resolveAuth();
        if (auth.status === "unauthenticated") {
          return {
            ok: false,
            reason: "unauthenticated",
            message:
              "Sign in to check commitments against your saved cloud schedule.",
          };
        }
        if (auth.status === "unavailable") {
          return {
            ok: false,
            reason: "auth_unavailable",
            message: auth.message,
          };
        }

        if (
          !request ||
          typeof request !== "object" ||
          Array.isArray(request) ||
          !isValidIsoDate(request.weekStartDate)
        ) {
          return {
            ok: false,
            reason: "validation_failed",
            message: "A valid weekStartDate (YYYY-MM-DD) is required.",
            validation: {
              valid: false,
              errors: [
                {
                  severity: "error",
                  code: "INVALID_DATE",
                  field: "weekStartDate",
                  message: "A valid weekStartDate (YYYY-MM-DD) is required.",
                },
              ],
              warnings: [],
            },
          };
        }

        if (
          request.expectedVersion !== undefined &&
          (!Number.isInteger(request.expectedVersion) ||
            request.expectedVersion < 1)
        ) {
          return {
            ok: false,
            reason: "validation_failed",
            message: "expectedVersion must be a positive integer when provided.",
            validation: {
              valid: false,
              errors: [
                {
                  severity: "error",
                  code: "INVALID_VERSION",
                  field: "expectedVersion",
                  message: "expectedVersion must be a positive integer.",
                },
              ],
              warnings: [],
            },
          };
        }

        const loaded = await loadCloudSnapshotOrError(request.weekStartDate);
        if (!loaded.ok) {
          return loaded;
        }
        const { snapshot } = loaded;

        if (!snapshot.schedule) {
          return {
            ok: false,
            reason: "stale_constraints",
            message:
              "Generate a cloud weekly schedule first before checking a new commitment.",
          };
        }

        if (snapshot.schedule.weekStartDate !== snapshot.weekStartDate) {
          return {
            ok: false,
            reason: "stale_constraints",
            message:
              "Your saved schedule does not match the requested week. Recalculate your week first.",
          };
        }

        if (
          request.expectedVersion !== undefined &&
          request.expectedVersion !== snapshot.schedule.version
        ) {
          return {
            ok: false,
            reason: "version_conflict",
            message: `Your view is out of date (local v${request.expectedVersion}, cloud v${snapshot.schedule.version}). Reload before checking a new commitment.`,
          };
        }

        if (snapshot.workspace?.needsRecalculation === true) {
          return {
            ok: false,
            reason: "stale_constraints",
            message:
              "Your schedule inputs changed since this plan was generated. Recalculate your week before checking a new commitment.",
          };
        }

        const timezone = snapshot.availability!.timezone;
        if (!isValidTimeZone(timezone)) {
          return {
            ok: false,
            reason: "validation_failed",
            message:
              "Your planner timezone setting is missing or invalid. Update availability settings before checking a commitment.",
            validation: {
              valid: false,
              errors: [
                {
                  severity: "error",
                  code: "INVALID_TIMEZONE",
                  field: "availability.timezone",
                  message: `Invalid or missing IANA timezone "${String(timezone ?? "")}".`,
                },
              ],
              warnings: [],
            },
          };
        }

        const evaluatedDate = (deps.now ?? (() => new Date()))();
        const serverNow = getLocalNowFromDate(timezone, evaluatedDate);
        const authInputs = buildAuthoritativeInputs(snapshot);

        const simulated = simulateCommitmentService({
          baselineSchedule: snapshot.schedule,
          inputs: authInputs,
          proposed: request.proposed,
          now: serverNow,
          isBaselineStale: false,
        });

        if (!simulated.ok) {
          return simulated;
        }

        return {
          ok: true,
          simulation: simulated.simulation,
          baselineVersion: snapshot.schedule.version,
          evaluatedAt: evaluatedDate.toISOString(),
          persistence: "cloud",
        };
      } catch {
        return {
          ok: false,
          reason: "internal_error",
          message: "Unexpected error while simulating this commitment.",
        };
      }
    },
  };
}
