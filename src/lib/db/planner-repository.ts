/**
 * TrueWeek Database — Server-Only Transactional PostgreSQL Planner Repository
 *
 * Covers all 9 approved multi-week-ready tables in `public`:
 *   1. availability_settings
 *   2. fixed_commitments
 *   3. activities
 *   4. activity_progress
 *   5. prior_progress_totals
 *   6. week_workspaces
 *   7. weekly_schedules
 *   8. week_rescue_events
 *   9. schedule_history_entries
 *
 * SECURITY INVARIANT:
 * - `@aws-amplifygen3/db-js` connects as `amplify_admin`, which BYPASSES RLS.
 * - NO public method accepts a caller-supplied `userId`.
 * - EVERY public method resolves identity via `resolveAuth()` (bound in
 *   production to `createServerAuth().getUser()` in `server-repository.ts`)
 *   BEFORE acquiring a database client or executing any SQL.
 * - EVERY `SELECT`, `INSERT`, `UPDATE`, and `DELETE` explicitly scopes rows
 *   to the verified authenticated user's `user_id`.
 *
 * CONCURRENCY INVARIANT:
 * - Multi-table writes run in short PostgreSQL transactions with explicit
 *   `lock_timeout` and `statement_timeout`.
 * - Row locks are always acquired in one deterministic order:
 *     1. `week_workspaces` (user_id, week_start_date)
 *     2. `weekly_schedules` (user_id, week_start_date)
 *     3. `week_rescue_events` (ordered by id ASC)
 *     4. `schedule_history_entries` (for schedule_id, user_id)
 * - Schedule updates enforce optimistic concurrency (`expectedVersion`) and
 *   strict version monotonicity (`nextVersion === expectedVersion + 1`).
 */

import type { Pool, PoolClient } from "pg";
import type { ServerAuthState } from "../auth/validation";
import type {
  Activity,
  ActivityProgress,
  ActivityWeeklySummary,
  AvailabilitySettings,
  ConstraintsFingerprint,
  DailyAvailabilityWindow,
  DailyProgressEntry,
  EntityId,
  FixedCommitment,
  FreeSlot,
  IsoDate,
  IsoTimestamp,
  PriorProgressTotals,
  ProtectedBreak,
  RecurrenceRule,
  ScheduledSession,
  ScheduleDiff,
  ScheduleHistoryEntry,
  ScheduleHistoryState,
  SchedulingCutoff,
  ShortfallItem,
  TemporaryBlockedInterval,
  WeeklySchedule,
  WeeklyScheduleSummary,
  WeekRescueEvent,
} from "../scheduler/types";
import {
  getDayOfWeek,
  isValidIsoDate,
  validateActivity,
  validateActivityProgress,
  validateAvailabilitySettings,
  validateFixedCommitments,
  validatePriorProgressTotals,
  validateSchedulingCutoff,
  validateTemporaryBlockedInterval,
} from "../scheduler/validate";
import { withTransaction } from "./pool";

// ---------------------------------------------------------------------------
// Constants & Shared Repository Result Types
// ---------------------------------------------------------------------------

export const DEFAULT_HISTORY_MAX_ENTRIES = 25;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_FINGERPRINT_RE = /^sha256:[0-9a-f]{64}$/;

const VALID_ACTIVITY_STATUSES = new Set<Activity["status"]>([
  "active",
  "paused",
  "completed",
  "archived",
]);
const VALID_GENERATED_BY = new Set<WeeklySchedule["generatedBy"]>([
  "initial_plan",
  "recalculate",
  "week_rescue",
  "manual_edit",
  "undo",
  "redo",
]);
const VALID_RESCUE_TRIGGER_TYPES = new Set<WeekRescueEvent["triggerType"]>([
  "missed_session",
  "new_deadline",
  "deadline_moved_earlier",
  "unplanned_commitment",
  "reduced_availability",
  "workload_increased",
  "manual_rescue",
]);
const VALID_RESCUE_STATUSES = new Set<WeekRescueEvent["status"]>([
  "pending",
  "applied",
  "dismissed",
  "reverted",
]);
const VALID_HISTORY_ACTION_TYPES = new Set<ScheduleHistoryEntry["actionType"]>([
  "initial_plan",
  "recalculate",
  "apply_week_rescue",
  "manual_edit",
]);

export type RepositoryErrorCode =
  | "unauthenticated"
  | "auth_unavailable"
  | "validation_failed"
  | "not_found"
  | "version_conflict"
  | "conflict"
  | "database_error";

export interface RepositoryError {
  code: RepositoryErrorCode;
  message: string;
  field?: string;
  expectedVersion?: number | null;
  actualVersion?: number | null;
}

export type RepositoryResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: RepositoryError };

export interface WeekWorkspaceRecord {
  weekStartDate: IsoDate;
  cutoff: SchedulingCutoff | null;
  preRescueCutoff: SchedulingCutoff | null;
  temporaryBlockedIntervals: TemporaryBlockedInterval[];
  needsRecalculation: boolean;
  updatedAt: IsoTimestamp;
}

export interface UpsertWeekWorkspaceInput {
  weekStartDate: IsoDate;
  cutoff?: SchedulingCutoff | null;
  preRescueCutoff?: SchedulingCutoff | null;
  temporaryBlockedIntervals?: TemporaryBlockedInterval[];
  needsRecalculation: boolean;
}

export interface CommitScheduleTransitionInput {
  weekStartDate: IsoDate;
  /**
   * Optimistic concurrency check:
   * - `null` when inserting the initial `version === 1` schedule for this week.
   * - Positive integer matching the current persisted `weekly_schedules.version`
   *   when advancing to `expectedVersion + 1`.
   */
  expectedVersion: number | null;
  schedule: WeeklySchedule;
  history: ScheduleHistoryState;
  /** Optional rescue events to upsert atomically inside the same transaction. */
  rescueEvents?: WeekRescueEvent[];
  /** Optional activity progress records to upsert atomically inside the same transaction. */
  progress?: ActivityProgress[];
  /** Optional workspace state to upsert atomically inside the same transaction. */
  workspace?: Omit<UpsertWeekWorkspaceInput, "weekStartDate">;
}

export interface AuthenticatedWeekSnapshot {
  weekStartDate: IsoDate;
  availability: AvailabilitySettings | null;
  fixedCommitments: FixedCommitment[];
  activities: Activity[];
  progress: ActivityProgress[];
  priorProgressTotals: PriorProgressTotals[];
  workspace: WeekWorkspaceRecord | null;
  schedule: WeeklySchedule | null;
  rescueEvents: WeekRescueEvent[];
  history: ScheduleHistoryState | null;
}

export interface ImportOrReplaceWeekInput {
  mode: "import_if_empty" | "replace_existing";
  confirmReplace?: boolean;
  /**
   * Required when `mode === "replace_existing"`. Must match the current
   * persisted `weekly_schedules.version` for `weekStartDate` (or `null` when
   * cloud has inputs without a generated schedule).
   */
  expectedCloudVersion?: number | null;
  weekStartDate: IsoDate;
  availability: AvailabilitySettings;
  fixedCommitments: FixedCommitment[];
  activities: Activity[];
  progress: ActivityProgress[];
  priorProgressTotals: PriorProgressTotals[];
  workspace: Omit<UpsertWeekWorkspaceInput, "weekStartDate">;
  schedule: WeeklySchedule | null;
  rescueEvents: WeekRescueEvent[];
  history: ScheduleHistoryState | null;
}

export interface PlannerRepositoryDeps {
  resolveAuth: () => Promise<ServerAuthState>;
  getPool: () => Promise<Pool>;
  /**
   * Optional test-only hook invoked inside `commitScheduleTransition` right
   * before history writes so atomicity/rollback tests can inject a failure
   * after earlier tables have been mutated inside the transaction.
   */
  __internalBeforeHistoryWriteForTest?: () => Promise<void> | void;
  /**
   * Optional test-only hook invoked inside `importOrReplaceWeekTransaction`
   * right before history writes so rollback tests prove all 9 tables revert.
   */
  __internalBeforeImportCommitForTest?: () => Promise<void> | void;
}

// ---------------------------------------------------------------------------
// Internal Error Wrapper & Helpers
// ---------------------------------------------------------------------------

class RepoFailure extends Error {
  readonly repoError: RepositoryError;

  constructor(repoError: RepositoryError) {
    super(repoError.message);
    this.name = "RepoFailure";
    this.repoError = repoError;
  }
}

function fail(
  code: RepositoryErrorCode,
  message: string,
  extra?: Omit<RepositoryError, "code" | "message">
): RepoFailure {
  return new RepoFailure({ code, message, ...extra });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function isValidFingerprint(value: unknown): value is ConstraintsFingerprint {
  return typeof value === "string" && SHA256_FINGERPRINT_RE.test(value);
}

function isMondayIsoDate(value: unknown): value is IsoDate {
  return isValidIsoDate(value) && getDayOfWeek(value) === 0;
}

function assertUuid(value: unknown, field: string): string {
  if (!isValidUuid(value)) {
    throw fail("validation_failed", `${field} must be a valid UUID.`, { field });
  }
  return value;
}

function assertMondayDate(value: unknown, field = "weekStartDate"): IsoDate {
  if (!isMondayIsoDate(value)) {
    throw fail(
      "validation_failed",
      `${field} must be a valid Monday YYYY-MM-DD date.`,
      { field }
    );
  }
  return value;
}

function assertFiniteNonNegativeNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw fail(
      "validation_failed",
      `${field} must be a finite non-negative number.`,
      { field }
    );
  }
  return value;
}

function parseNumericColumn(value: unknown, field: string): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw fail("database_error", `Stored ${field} value is invalid.`, { field });
  }
  return num;
}

function mapPgError(error: unknown): RepositoryError {
  if (error instanceof RepoFailure) {
    return error.repoError;
  }

  if (isRecord(error) && typeof error.code === "string") {
    switch (error.code) {
      case "23505":
        return {
          code: "conflict",
          message: "A conflicting record already exists.",
        };
      case "23503":
        return {
          code: "conflict",
          message: "A referenced record does not exist or belongs to another user.",
        };
      case "22P02":
      case "23514":
      case "23502":
        return {
          code: "validation_failed",
          message: "One or more fields failed database constraint validation.",
        };
      case "55P03":
      case "40001":
      case "40P01":
        return {
          code: "version_conflict",
          message:
            "This schedule was modified concurrently. Reload and try again.",
        };
      default:
        break;
    }
  }

  return {
    code: "database_error",
    message: "Unable to complete the database operation right now.",
  };
}

function assertFirstValidationError(
  result: { valid: boolean; errors: { field: string; message: string }[] },
  fallbackField: string
): void {
  if (!result.valid) {
    const first = result.errors[0];
    throw fail(
      "validation_failed",
      first ? `${first.field}: ${first.message}` : "Invalid input.",
      { field: first?.field ?? fallbackField }
    );
  }
}

function validateHistoryStateForPersist(
  schedule: WeeklySchedule,
  history: ScheduleHistoryState,
  maxEntries: number
): { undoStack: ScheduleHistoryEntry[]; redoStack: ScheduleHistoryEntry[] } {
  if (!isRecord(history)) {
    throw fail("validation_failed", "history must be an object.", {
      field: "history",
    });
  }
  if (history.scheduleId !== schedule.id) {
    throw fail(
      "validation_failed",
      "history.scheduleId must match schedule.id.",
      { field: "history.scheduleId" }
    );
  }
  if (!Array.isArray(history.undoStack) || !Array.isArray(history.redoStack)) {
    throw fail(
      "validation_failed",
      "history stacks must be arrays.",
      { field: "history" }
    );
  }

  const seenVersionPairs = new Set<string>();
  const validateEntry = (entry: ScheduleHistoryEntry, label: string) => {
    if (!isRecord(entry)) {
      throw fail("validation_failed", `${label} entry must be an object.`, {
        field: label,
      });
    }
    assertUuid(entry.id, `${label}.id`);
    if (entry.scheduleId !== schedule.id) {
      throw fail(
        "validation_failed",
        `${label}.scheduleId must match schedule.id.`,
        { field: `${label}.scheduleId` }
      );
    }
    if (entry.weekStartDate !== schedule.weekStartDate) {
      throw fail(
        "validation_failed",
        `${label}.weekStartDate must match schedule.weekStartDate.`,
        { field: `${label}.weekStartDate` }
      );
    }
    if (!VALID_HISTORY_ACTION_TYPES.has(entry.actionType)) {
      throw fail("validation_failed", `${label}.actionType is invalid.`, {
        field: `${label}.actionType`,
      });
    }
    if (
      !Number.isInteger(entry.fromVersion) ||
      entry.fromVersion < 1 ||
      entry.toVersion !== entry.fromVersion + 1
    ) {
      throw fail(
        "validation_failed",
        `${label} must satisfy toVersion === fromVersion + 1 (>= 1).`,
        { field: `${label}.toVersion` }
      );
    }
    if (typeof entry.summary !== "string" || entry.summary.trim().length === 0) {
      throw fail("validation_failed", `${label}.summary must not be empty.`, {
        field: `${label}.summary`,
      });
    }
    if (entry.rescueEventId !== undefined) {
      assertUuid(entry.rescueEventId, `${label}.rescueEventId`);
    }
    if (!isValidFingerprint(entry.constraintsFingerprint)) {
      throw fail(
        "validation_failed",
        `${label}.constraintsFingerprint must be a valid sha256 fingerprint.`,
        { field: `${label}.constraintsFingerprint` }
      );
    }
    if (!isRecord(entry.beforeSnapshot) || !isRecord(entry.afterSnapshot)) {
      throw fail(
        "validation_failed",
        `${label} snapshots must be objects.`,
        { field: label }
      );
    }
    if (!isRecord(entry.diff)) {
      throw fail("validation_failed", `${label}.diff must be an object.`, {
        field: `${label}.diff`,
      });
    }
    const pairKey = `${entry.fromVersion}:${entry.toVersion}`;
    if (seenVersionPairs.has(pairKey)) {
      throw fail(
        "validation_failed",
        `Duplicate history version transition ${pairKey}.`,
        { field: label }
      );
    }
    seenVersionPairs.add(pairKey);
  };

  history.undoStack.forEach((entry, idx) =>
    validateEntry(entry, `history.undoStack[${idx}]`)
  );
  history.redoStack.forEach((entry, idx) =>
    validateEntry(entry, `history.redoStack[${idx}]`)
  );

  const cap =
    Number.isInteger(maxEntries) && maxEntries >= 1
      ? maxEntries
      : DEFAULT_HISTORY_MAX_ENTRIES;

  return {
    undoStack: history.undoStack.slice(-cap),
    redoStack: history.redoStack.slice(-cap),
  };
}

function validateScheduleForPersist(
  schedule: WeeklySchedule,
  weekStartDate: IsoDate,
  expectedVersion: number | null
): void {
  if (!isRecord(schedule)) {
    throw fail("validation_failed", "schedule must be an object.", {
      field: "schedule",
    });
  }
  assertUuid(schedule.id, "schedule.id");
  if (schedule.weekStartDate !== weekStartDate) {
    throw fail(
      "validation_failed",
      "schedule.weekStartDate must match the requested weekStartDate.",
      { field: "schedule.weekStartDate" }
    );
  }
  if (typeof schedule.timezone !== "string" || schedule.timezone.trim() === "") {
    throw fail("validation_failed", "schedule.timezone is required.", {
      field: "schedule.timezone",
    });
  }
  if (!Number.isInteger(schedule.version) || schedule.version < 1) {
    throw fail(
      "validation_failed",
      "schedule.version must be a positive integer.",
      { field: "schedule.version" }
    );
  }
  const requiredNextVersion = expectedVersion === null ? 1 : expectedVersion + 1;
  if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
    throw fail(
      "validation_failed",
      "expectedVersion must be null or a positive integer.",
      { field: "expectedVersion" }
    );
  }
  if (schedule.version !== requiredNextVersion) {
    throw fail(
      "version_conflict",
      `Expected next schedule version ${requiredNextVersion}, received ${schedule.version}.`,
      {
        field: "schedule.version",
        expectedVersion,
        actualVersion: schedule.version,
      }
    );
  }
  if (!isValidFingerprint(schedule.constraintsFingerprint)) {
    throw fail(
      "validation_failed",
      "schedule.constraintsFingerprint must be a valid sha256 fingerprint (empty placeholders are rejected).",
      { field: "schedule.constraintsFingerprint" }
    );
  }
  if (!VALID_GENERATED_BY.has(schedule.generatedBy)) {
    throw fail("validation_failed", "schedule.generatedBy is invalid.", {
      field: "schedule.generatedBy",
    });
  }
  if (
    schedule.restoredFromVersion !== undefined &&
    (!Number.isInteger(schedule.restoredFromVersion) ||
      schedule.restoredFromVersion < 1)
  ) {
    throw fail(
      "validation_failed",
      "schedule.restoredFromVersion must be a positive integer.",
      { field: "schedule.restoredFromVersion" }
    );
  }
  if (
    !Array.isArray(schedule.sessions) ||
    !Array.isArray(schedule.freeSlots) ||
    !Array.isArray(schedule.activitySummaries) ||
    !Array.isArray(schedule.shortfalls) ||
    !isRecord(schedule.summary)
  ) {
    throw fail(
      "validation_failed",
      "schedule collections and summary must be valid.",
      { field: "schedule" }
    );
  }
}

function validateRescueEventForPersist(
  event: WeekRescueEvent,
  weekStartDate?: IsoDate
): void {
  if (!isRecord(event)) {
    throw fail("validation_failed", "rescueEvent must be an object.", {
      field: "rescueEvent",
    });
  }
  assertUuid(event.id, "rescueEvent.id");
  assertMondayDate(event.weekStartDate, "rescueEvent.weekStartDate");
  if (weekStartDate && event.weekStartDate !== weekStartDate) {
    throw fail(
      "validation_failed",
      "rescueEvent.weekStartDate must match the requested weekStartDate.",
      { field: "rescueEvent.weekStartDate" }
    );
  }
  if (!VALID_RESCUE_TRIGGER_TYPES.has(event.triggerType)) {
    throw fail("validation_failed", "rescueEvent.triggerType is invalid.", {
      field: "rescueEvent.triggerType",
    });
  }
  if (
    typeof event.triggerSummary !== "string" ||
    event.triggerSummary.trim().length === 0
  ) {
    throw fail(
      "validation_failed",
      "rescueEvent.triggerSummary must not be empty.",
      { field: "rescueEvent.triggerSummary" }
    );
  }
  if (!isValidIsoDate(event.effectiveDate)) {
    throw fail(
      "validation_failed",
      "rescueEvent.effectiveDate must be a valid YYYY-MM-DD date.",
      { field: "rescueEvent.effectiveDate" }
    );
  }
  if (
    !Number.isInteger(event.effectiveMinute) ||
    event.effectiveMinute < 0 ||
    event.effectiveMinute > 1440
  ) {
    throw fail(
      "validation_failed",
      "rescueEvent.effectiveMinute must be an integer between 0 and 1440.",
      { field: "rescueEvent.effectiveMinute" }
    );
  }
  if (!Array.isArray(event.affectedActivityIds) || !Array.isArray(event.options)) {
    throw fail(
      "validation_failed",
      "rescueEvent.affectedActivityIds and options must be arrays.",
      { field: "rescueEvent" }
    );
  }
  if (
    !Number.isInteger(event.sourceScheduleVersion) ||
    event.sourceScheduleVersion < 1
  ) {
    throw fail(
      "validation_failed",
      "rescueEvent.sourceScheduleVersion must be a positive integer.",
      { field: "rescueEvent.sourceScheduleVersion" }
    );
  }
  if (!VALID_RESCUE_STATUSES.has(event.status)) {
    throw fail("validation_failed", "rescueEvent.status is invalid.", {
      field: "rescueEvent.status",
    });
  }
  if (event.blockedWindow !== undefined) {
    assertFirstValidationError(
      validateTemporaryBlockedInterval(
        {
          date: event.blockedWindow.date,
          timeRange: event.blockedWindow.timeRange,
          active: true,
          reason: event.blockedWindow.reason,
        },
        "rescueEvent.blockedWindow"
      ),
      "rescueEvent.blockedWindow"
    );
  }
}

function validateWorkspaceFields(input: {
  cutoff?: SchedulingCutoff | null;
  preRescueCutoff?: SchedulingCutoff | null;
  temporaryBlockedIntervals?: TemporaryBlockedInterval[];
  needsRecalculation: boolean;
}): void {
  if (input.cutoff !== undefined && input.cutoff !== null) {
    assertFirstValidationError(
      validateSchedulingCutoff(input.cutoff, "cutoff"),
      "cutoff"
    );
  }
  if (input.preRescueCutoff !== undefined && input.preRescueCutoff !== null) {
    assertFirstValidationError(
      validateSchedulingCutoff(input.preRescueCutoff, "preRescueCutoff"),
      "preRescueCutoff"
    );
  }
  if (input.temporaryBlockedIntervals !== undefined) {
    if (!Array.isArray(input.temporaryBlockedIntervals)) {
      throw fail(
        "validation_failed",
        "temporaryBlockedIntervals must be an array.",
        { field: "temporaryBlockedIntervals" }
      );
    }
    input.temporaryBlockedIntervals.forEach((interval, idx) => {
      assertFirstValidationError(
        validateTemporaryBlockedInterval(
          interval,
          `temporaryBlockedIntervals[${idx}]`
        ),
        `temporaryBlockedIntervals[${idx}]`
      );
    });
  }
  if (typeof input.needsRecalculation !== "boolean") {
    throw fail("validation_failed", "needsRecalculation must be a boolean.", {
      field: "needsRecalculation",
    });
  }
}

// ---------------------------------------------------------------------------
// Row Mappers (SQL -> Approved Domain Types)
// ---------------------------------------------------------------------------

type DbRow = Record<string, unknown>;

function mapAvailabilityRow(row: DbRow): AvailabilitySettings {
  return {
    timezone: String(row.timezone),
    dailyWindows: row.daily_windows as DailyAvailabilityWindow[],
    defaultBreakMinutes: Number(row.default_break_minutes),
    maxWeeklyActivityMinutes: Number(row.max_weekly_activity_minutes),
    lateEveningStartMinute: Number(row.late_evening_start_minute),
    protectedBreaks: row.protected_breaks as ProtectedBreak[],
    updatedAt: String(row.updated_at),
  };
}

function mapFixedCommitmentRow(row: DbRow): FixedCommitment {
  const result: FixedCommitment = {
    id: String(row.id),
    title: String(row.title),
    type: row.type as FixedCommitment["type"],
    recurrence: row.recurrence as RecurrenceRule,
    timeRange: {
      startMinute: Number(row.start_minute),
      endMinute: Number(row.end_minute),
    },
    bufferBeforeMinutes: Number(row.buffer_before_minutes),
    bufferAfterMinutes: Number(row.buffer_after_minutes),
    source: row.source as FixedCommitment["source"],
    confirmed: Boolean(row.confirmed),
    isLocked: true,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };

  if (row.location !== null && row.location !== undefined) {
    result.location = String(row.location);
  }
  if (row.linked_occurrence_id && row.overnight_segment) {
    result.overnightLink = {
      linkedOccurrenceId: String(row.linked_occurrence_id),
      segment: Number(row.overnight_segment) as 1 | 2,
    };
  }
  return result;
}

function mapActivityRow(row: DbRow): Activity {
  const result: Activity = {
    id: String(row.id),
    title: String(row.title),
    category: row.category as Activity["category"],
    priority: Number(row.priority) as Activity["priority"],
    isDeadlineBased: Boolean(row.is_deadline_based),
    startDate: String(row.start_date),
    target: row.target as Activity["target"],
    preferences: row.preferences as Activity["preferences"],
    status: row.status as Activity["status"],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };

  if (row.description !== null && row.description !== undefined) {
    result.description = String(row.description);
  }
  if (row.due_date !== null && row.due_date !== undefined) {
    result.dueDate = String(row.due_date);
  }
  if (row.due_minute !== null && row.due_minute !== undefined) {
    result.dueMinute = Number(row.due_minute);
  }
  return result;
}

function mapActivityProgressRow(row: DbRow): ActivityProgress {
  return {
    id: String(row.id),
    activityId: String(row.activity_id),
    weekStartDate: String(row.week_start_date),
    completedByDate: row.completed_by_date as Record<IsoDate, DailyProgressEntry>,
    completedMinutes: Number(row.completed_minutes),
    completedUnits: parseNumericColumn(row.completed_units, "completed_units"),
    missedMinutes: Number(row.missed_minutes),
    updatedAt: String(row.updated_at),
  };
}

function mapPriorProgressRow(row: DbRow): PriorProgressTotals {
  return {
    activityId: String(row.activity_id),
    priorCompletedMinutes: Number(row.prior_completed_minutes),
    priorCompletedUnits: parseNumericColumn(
      row.prior_completed_units,
      "prior_completed_units"
    ),
  };
}

function mapWorkspaceRow(row: DbRow): WeekWorkspaceRecord {
  return {
    weekStartDate: String(row.week_start_date),
    cutoff: (row.cutoff as SchedulingCutoff | null) ?? null,
    preRescueCutoff: (row.pre_rescue_cutoff as SchedulingCutoff | null) ?? null,
    temporaryBlockedIntervals:
      (row.temporary_blocked_intervals as TemporaryBlockedInterval[]) ?? [],
    needsRecalculation: Boolean(row.needs_recalculation),
    updatedAt: String(row.updated_at),
  };
}

function mapWeeklyScheduleRow(row: DbRow): WeeklySchedule {
  const schedule: WeeklySchedule = {
    id: String(row.id),
    weekStartDate: String(row.week_start_date),
    timezone: String(row.timezone),
    version: Number(row.version),
    constraintsFingerprint: String(row.constraints_fingerprint),
    sessions: row.sessions as ScheduledSession[],
    freeSlots: row.free_slots as FreeSlot[],
    activitySummaries: row.activity_summaries as ActivityWeeklySummary[],
    shortfalls: row.shortfalls as ShortfallItem[],
    summary: row.summary as WeeklyScheduleSummary,
    generatedAt: String(row.generated_at),
    generatedBy: row.generated_by as WeeklySchedule["generatedBy"],
  };

  if (
    row.restored_from_version !== null &&
    row.restored_from_version !== undefined
  ) {
    schedule.restoredFromVersion = Number(row.restored_from_version);
  }
  return schedule;
}

function mapRescueEventRow(row: DbRow): WeekRescueEvent {
  const event: WeekRescueEvent = {
    id: String(row.id),
    weekStartDate: String(row.week_start_date),
    triggerType: row.trigger_type as WeekRescueEvent["triggerType"],
    triggerSummary: String(row.trigger_summary),
    effectiveDate: String(row.effective_date),
    effectiveMinute: Number(row.effective_minute),
    affectedActivityIds: row.affected_activity_ids as EntityId[],
    sourceScheduleVersion: Number(row.source_schedule_version),
    options: row.options as WeekRescueEvent["options"],
    status: row.status as WeekRescueEvent["status"],
    createdAt: String(row.created_at),
  };

  if (row.blocked_window !== null && row.blocked_window !== undefined) {
    event.blockedWindow = row.blocked_window as WeekRescueEvent["blockedWindow"];
  }
  if (row.applied_option_id !== null && row.applied_option_id !== undefined) {
    event.appliedOptionId = String(row.applied_option_id);
  }
  if (row.resolved_at !== null && row.resolved_at !== undefined) {
    event.resolvedAt = String(row.resolved_at);
  }
  return event;
}

function mapHistoryEntryRow(row: DbRow): ScheduleHistoryEntry {
  const entry: ScheduleHistoryEntry = {
    id: String(row.id),
    scheduleId: String(row.schedule_id),
    weekStartDate: String(row.week_start_date),
    actionType: row.action_type as ScheduleHistoryEntry["actionType"],
    fromVersion: Number(row.from_version),
    toVersion: Number(row.to_version),
    summary: String(row.summary),
    constraintsFingerprint: String(row.constraints_fingerprint),
    beforeSnapshot: row.before_snapshot as WeeklySchedule,
    afterSnapshot: row.after_snapshot as WeeklySchedule,
    diff: row.diff as ScheduleDiff,
    createdAt: String(row.created_at),
  };

  if (row.rescue_event_id !== null && row.rescue_event_id !== undefined) {
    entry.rescueEventId = String(row.rescue_event_id);
  }
  if (row.applied_option_id !== null && row.applied_option_id !== undefined) {
    entry.appliedOptionId = String(row.applied_option_id);
  }
  return entry;
}

// ---------------------------------------------------------------------------
// SQL Helper Routines (ALL explicitly require verified `userId`)
// ---------------------------------------------------------------------------

const AVAILABILITY_SELECT_SQL = `
  select
    timezone,
    daily_windows,
    default_break_minutes,
    max_weekly_activity_minutes,
    late_evening_start_minute,
    protected_breaks,
    to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at
  from public.availability_settings
  where user_id = $1
`;

const FIXED_COMMITMENT_SELECT_COLS = `
  id,
  title,
  type,
  location,
  recurrence,
  start_minute,
  end_minute,
  buffer_before_minutes,
  buffer_after_minutes,
  linked_occurrence_id,
  overnight_segment,
  source,
  confirmed,
  is_locked,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
  to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at
`;

const ACTIVITY_SELECT_COLS = `
  id,
  title,
  category,
  description,
  priority,
  is_deadline_based,
  to_char(start_date, 'YYYY-MM-DD') as start_date,
  case when due_date is not null then to_char(due_date, 'YYYY-MM-DD') else null end as due_date,
  due_minute,
  target,
  preferences,
  status,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
  to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at
`;

const PROGRESS_SELECT_COLS = `
  id,
  activity_id,
  to_char(week_start_date, 'YYYY-MM-DD') as week_start_date,
  completed_by_date,
  completed_minutes,
  completed_units,
  missed_minutes,
  to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at
`;

const PRIOR_PROGRESS_SELECT_COLS = `
  activity_id,
  prior_completed_minutes,
  prior_completed_units
`;

const WORKSPACE_SELECT_COLS = `
  to_char(week_start_date, 'YYYY-MM-DD') as week_start_date,
  cutoff,
  pre_rescue_cutoff,
  temporary_blocked_intervals,
  needs_recalculation,
  to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at
`;

const SCHEDULE_SELECT_COLS = `
  id,
  to_char(week_start_date, 'YYYY-MM-DD') as week_start_date,
  timezone,
  version,
  constraints_fingerprint,
  sessions,
  free_slots,
  activity_summaries,
  shortfalls,
  summary,
  to_char(generated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as generated_at,
  generated_by,
  restored_from_version
`;

const RESCUE_EVENT_SELECT_COLS = `
  id,
  to_char(week_start_date, 'YYYY-MM-DD') as week_start_date,
  trigger_type,
  trigger_summary,
  to_char(effective_date, 'YYYY-MM-DD') as effective_date,
  effective_minute,
  affected_activity_ids,
  blocked_window,
  source_schedule_version,
  options,
  status,
  applied_option_id,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at,
  case when resolved_at is not null
    then to_char(resolved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    else null
  end as resolved_at
`;

const HISTORY_SELECT_COLS = `
  id,
  schedule_id,
  to_char(week_start_date, 'YYYY-MM-DD') as week_start_date,
  stack,
  position,
  action_type,
  from_version,
  to_version,
  summary,
  rescue_event_id,
  applied_option_id,
  constraints_fingerprint,
  before_snapshot,
  after_snapshot,
  diff,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at
`;

async function upsertOneFixedCommitment(
  client: PoolClient,
  userId: string,
  commitment: FixedCommitment
): Promise<FixedCommitment> {
  const { rows } = await client.query(
    `
    insert into public.fixed_commitments (
      id, user_id, title, type, location, recurrence,
      start_minute, end_minute, buffer_before_minutes, buffer_after_minutes,
      linked_occurrence_id, overnight_segment, source, confirmed, is_locked,
      created_at, updated_at
    ) values (
      $1, $2, $3, $4, $5, $6::jsonb,
      $7, $8, $9, $10,
      $11, $12, $13, $14, true,
      coalesce($15::timestamptz, now()), now()
    )
    on conflict (id) do update set
      title = excluded.title,
      type = excluded.type,
      location = excluded.location,
      recurrence = excluded.recurrence,
      start_minute = excluded.start_minute,
      end_minute = excluded.end_minute,
      buffer_before_minutes = excluded.buffer_before_minutes,
      buffer_after_minutes = excluded.buffer_after_minutes,
      linked_occurrence_id = excluded.linked_occurrence_id,
      overnight_segment = excluded.overnight_segment,
      source = excluded.source,
      confirmed = excluded.confirmed,
      is_locked = true,
      updated_at = now()
    where public.fixed_commitments.user_id = $2
    returning ${FIXED_COMMITMENT_SELECT_COLS}
    `,
    [
      commitment.id,
      userId,
      commitment.title.trim(),
      commitment.type,
      commitment.location ?? null,
      JSON.stringify(commitment.recurrence),
      commitment.timeRange.startMinute,
      commitment.timeRange.endMinute,
      commitment.bufferBeforeMinutes ?? 0,
      commitment.bufferAfterMinutes ?? 0,
      commitment.overnightLink?.linkedOccurrenceId ?? null,
      commitment.overnightLink?.segment ?? null,
      commitment.source,
      commitment.confirmed,
      commitment.createdAt || null,
    ]
  );

  if (rows.length === 0) {
    throw fail("conflict", "Fixed commitment ID is already in use.", {
      field: "id",
    });
  }
  return mapFixedCommitmentRow(rows[0]);
}

async function upsertOneRescueEvent(
  client: PoolClient,
  userId: string,
  event: WeekRescueEvent
): Promise<WeekRescueEvent> {
  const { rows } = await client.query(
    `
    insert into public.week_rescue_events (
      id, user_id, week_start_date, trigger_type, trigger_summary,
      effective_date, effective_minute, affected_activity_ids, blocked_window,
      source_schedule_version, options, status, applied_option_id,
      created_at, resolved_at
    ) values (
      $1, $2, $3::date, $4, $5,
      $6::date, $7, $8::jsonb, $9::jsonb,
      $10, $11::jsonb, $12, $13,
      coalesce($14::timestamptz, now()), $15::timestamptz
    )
    on conflict (id) do update set
      trigger_type = excluded.trigger_type,
      trigger_summary = excluded.trigger_summary,
      effective_date = excluded.effective_date,
      effective_minute = excluded.effective_minute,
      affected_activity_ids = excluded.affected_activity_ids,
      blocked_window = excluded.blocked_window,
      source_schedule_version = excluded.source_schedule_version,
      options = excluded.options,
      status = excluded.status,
      applied_option_id = excluded.applied_option_id,
      resolved_at = excluded.resolved_at
    where public.week_rescue_events.user_id = $2
    returning ${RESCUE_EVENT_SELECT_COLS}
    `,
    [
      event.id,
      userId,
      event.weekStartDate,
      event.triggerType,
      event.triggerSummary.trim(),
      event.effectiveDate,
      event.effectiveMinute,
      JSON.stringify(event.affectedActivityIds),
      event.blockedWindow ? JSON.stringify(event.blockedWindow) : null,
      event.sourceScheduleVersion,
      JSON.stringify(event.options),
      event.status,
      event.appliedOptionId ?? null,
      event.createdAt || null,
      event.resolvedAt ?? null,
    ]
  );

  if (rows.length === 0) {
    throw fail("conflict", "Week Rescue event ID is already in use.", {
      field: "id",
    });
  }
  return mapRescueEventRow(rows[0]);
}

async function upsertWorkspaceRow(
  client: PoolClient,
  userId: string,
  input: UpsertWeekWorkspaceInput
): Promise<WeekWorkspaceRecord> {
  const { rows } = await client.query(
    `
    insert into public.week_workspaces (
      user_id, week_start_date, cutoff, pre_rescue_cutoff,
      temporary_blocked_intervals, needs_recalculation, updated_at
    ) values (
      $1, $2::date, $3::jsonb, $4::jsonb,
      $5::jsonb, $6, now()
    )
    on conflict (user_id, week_start_date) do update set
      cutoff = excluded.cutoff,
      pre_rescue_cutoff = excluded.pre_rescue_cutoff,
      temporary_blocked_intervals = excluded.temporary_blocked_intervals,
      needs_recalculation = excluded.needs_recalculation,
      updated_at = now()
    returning ${WORKSPACE_SELECT_COLS}
    `,
    [
      userId,
      input.weekStartDate,
      input.cutoff ? JSON.stringify(input.cutoff) : null,
      input.preRescueCutoff ? JSON.stringify(input.preRescueCutoff) : null,
      JSON.stringify(input.temporaryBlockedIntervals ?? []),
      input.needsRecalculation,
    ]
  );

  return mapWorkspaceRow(rows[0]);
}

async function readHistoryForSchedule(
  client: PoolClient,
  userId: string,
  scheduleId: string,
  maxEntries: number
): Promise<ScheduleHistoryState> {
  const { rows } = await client.query(
    `
    select ${HISTORY_SELECT_COLS}
    from public.schedule_history_entries
    where user_id = $1 and schedule_id = $2
    order by stack asc, position asc
    `,
    [userId, scheduleId]
  );

  const undoStack: ScheduleHistoryEntry[] = [];
  const redoStack: ScheduleHistoryEntry[] = [];

  for (const row of rows) {
    const entry = mapHistoryEntryRow(row);
    if (row.stack === "undo") {
      undoStack.push(entry);
    } else if (row.stack === "redo") {
      redoStack.push(entry);
    }
  }

  return {
    scheduleId,
    undoStack,
    redoStack,
    maxEntries,
  };
}

// ---------------------------------------------------------------------------
// Repository Factory
// ---------------------------------------------------------------------------

/**
 * Builds the server-only planner repository bound to a verified auth resolver
 * and a PostgreSQL pool provider. No public method accepts a `userId`.
 */
export function createPlannerRepository(deps: PlannerRepositoryDeps) {
  async function requireVerifiedUserId(): Promise<string> {
    const state = await deps.resolveAuth();
    if (state.status === "unauthenticated") {
      throw fail(
        "unauthenticated",
        "Authentication is required to access your cloud planner data."
      );
    }
    if (state.status === "unavailable") {
      throw fail("auth_unavailable", state.message);
    }
    if (!state.user?.id || state.user.id.trim().length === 0) {
      throw fail(
        "unauthenticated",
        "Authentication is required to access your cloud planner data."
      );
    }
    return state.user.id;
  }

  async function run<T>(
    operation: (userId: string, pool: Pool) => Promise<T>
  ): Promise<RepositoryResult<T>> {
    try {
      // Security: verify identity BEFORE acquiring a pool or touching Postgres.
      const userId = await requireVerifiedUserId();
      const pool = await deps.getPool();
      const data = await operation(userId, pool);
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: mapPgError(error) };
    }
  }

  return {
    // 1. availability_settings
    getAvailabilitySettings(): Promise<RepositoryResult<AvailabilitySettings | null>> {
      return run(async (userId, pool) => {
        const { rows } = await pool.query(AVAILABILITY_SELECT_SQL, [userId]);
        return rows.length > 0 ? mapAvailabilityRow(rows[0]) : null;
      });
    },

    upsertAvailabilitySettings(
      settings: AvailabilitySettings
    ): Promise<RepositoryResult<AvailabilitySettings>> {
      return run(async (userId, pool) => {
        assertFirstValidationError(
          validateAvailabilitySettings(settings, "availability"),
          "availability"
        );

        const { rows } = await pool.query(
          `
          insert into public.availability_settings (
            user_id, timezone, daily_windows, default_break_minutes,
            max_weekly_activity_minutes, late_evening_start_minute,
            protected_breaks, updated_at
          ) values (
            $1, $2, $3::jsonb, $4,
            $5, $6,
            $7::jsonb, now()
          )
          on conflict (user_id) do update set
            timezone = excluded.timezone,
            daily_windows = excluded.daily_windows,
            default_break_minutes = excluded.default_break_minutes,
            max_weekly_activity_minutes = excluded.max_weekly_activity_minutes,
            late_evening_start_minute = excluded.late_evening_start_minute,
            protected_breaks = excluded.protected_breaks,
            updated_at = now()
          returning
            timezone,
            daily_windows,
            default_break_minutes,
            max_weekly_activity_minutes,
            late_evening_start_minute,
            protected_breaks,
            to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at
          `,
          [
            userId,
            settings.timezone,
            JSON.stringify(settings.dailyWindows),
            settings.defaultBreakMinutes,
            settings.maxWeeklyActivityMinutes,
            settings.lateEveningStartMinute,
            JSON.stringify(settings.protectedBreaks),
          ]
        );

        return mapAvailabilityRow(rows[0]);
      });
    },

    // 2. fixed_commitments
    listFixedCommitments(): Promise<RepositoryResult<FixedCommitment[]>> {
      return run(async (userId, pool) => {
        const { rows } = await pool.query(
          `
          select ${FIXED_COMMITMENT_SELECT_COLS}
          from public.fixed_commitments
          where user_id = $1
          order by start_minute asc, id asc
          `,
          [userId]
        );
        return rows.map(mapFixedCommitmentRow);
      });
    },

    upsertFixedCommitment(
      commitment: FixedCommitment
    ): Promise<RepositoryResult<FixedCommitment>> {
      return run(async (userId, pool) => {
        if (!isRecord(commitment)) {
          throw fail("validation_failed", "commitment must be an object.", {
            field: "commitment",
          });
        }
        assertUuid(commitment.id, "commitment.id");
        if (commitment.isLocked !== true) {
          throw fail(
            "validation_failed",
            "Fixed commitments must always have isLocked: true.",
            { field: "commitment.isLocked" }
          );
        }
        if (commitment.overnightLink) {
          throw fail(
            "validation_failed",
            "Use upsertFixedCommitmentPair() to persist linked overnight commitment segments atomically.",
            { field: "commitment.overnightLink" }
          );
        }
        assertFirstValidationError(
          validateFixedCommitments([commitment]),
          "fixedCommitments"
        );

        return withTransaction(
          (client) => upsertOneFixedCommitment(client, userId, commitment),
          { pool }
        );
      });
    },

    upsertFixedCommitmentPair(
      segment1: FixedCommitment,
      segment2: FixedCommitment
    ): Promise<RepositoryResult<[FixedCommitment, FixedCommitment]>> {
      return run(async (userId, pool) => {
        if (!isRecord(segment1) || !isRecord(segment2)) {
          throw fail(
            "validation_failed",
            "Both overnight commitment segments are required.",
            { field: "overnightPair" }
          );
        }
        assertUuid(segment1.id, "segment1.id");
        assertUuid(segment2.id, "segment2.id");
        if (segment1.id === segment2.id) {
          throw fail(
            "validation_failed",
            "Overnight segments must have distinct IDs.",
            { field: "overnightPair" }
          );
        }
        if (
          !segment1.overnightLink ||
          !segment2.overnightLink ||
          segment1.overnightLink.segment !== 1 ||
          segment2.overnightLink.segment !== 2
        ) {
          throw fail(
            "validation_failed",
            "Overnight pair requires segment 1 and segment 2 with matching overnightLink.",
            { field: "overnightLink" }
          );
        }
        assertUuid(
          segment1.overnightLink.linkedOccurrenceId,
          "segment1.overnightLink.linkedOccurrenceId"
        );
        assertUuid(
          segment2.overnightLink.linkedOccurrenceId,
          "segment2.overnightLink.linkedOccurrenceId"
        );
        assertFirstValidationError(
          validateFixedCommitments([segment1, segment2]),
          "fixedCommitments"
        );

        // Lock deterministically ordered by ID before writing both rows atomically.
        const ordered = [segment1, segment2].sort((a, b) =>
          a.id < b.id ? -1 : a.id > b.id ? 1 : 0
        );

        return withTransaction(
          async (client) => {
            await client.query(
              `
              select id
              from public.fixed_commitments
              where user_id = $1 and id = any($2::uuid[])
              order by id asc
              for update
              `,
              [userId, ordered.map((s) => s.id)]
            );
            const savedById = new Map<string, FixedCommitment>();
            for (const item of ordered) {
              savedById.set(
                item.id,
                await upsertOneFixedCommitment(client, userId, item)
              );
            }
            return [
              savedById.get(segment1.id)!,
              savedById.get(segment2.id)!,
            ] as [FixedCommitment, FixedCommitment];
          },
          { pool }
        );
      });
    },

    deleteFixedCommitment(id: EntityId): Promise<RepositoryResult<{ deleted: true }>> {
      return run(async (userId, pool) => {
        assertUuid(id, "id");
        const { rows } = await pool.query(
          `
          select id, linked_occurrence_id
          from public.fixed_commitments
          where user_id = $1 and id = $2
          `,
          [userId, id]
        );
        if (rows.length === 0) {
          throw fail("not_found", "Fixed commitment not found.", { field: "id" });
        }
        if (rows[0].linked_occurrence_id) {
          throw fail(
            "validation_failed",
            "Use deleteOvernightCommitmentPair() to delete both linked overnight segments together.",
            { field: "linkedOccurrenceId" }
          );
        }
        const del = await pool.query(
          `delete from public.fixed_commitments where user_id = $1 and id = $2`,
          [userId, id]
        );
        if (del.rowCount !== 1) {
          throw fail("not_found", "Fixed commitment not found.", { field: "id" });
        }
        return { deleted: true as const };
      });
    },

    deleteOvernightCommitmentPair(
      linkedOccurrenceId: EntityId
    ): Promise<RepositoryResult<{ deletedCount: number }>> {
      return run(async (userId, pool) => {
        assertUuid(linkedOccurrenceId, "linkedOccurrenceId");
        return withTransaction(
          async (client) => {
            const del = await client.query(
              `
              delete from public.fixed_commitments
              where user_id = $1 and linked_occurrence_id = $2
              `,
              [userId, linkedOccurrenceId]
            );
            if (!del.rowCount || del.rowCount === 0) {
              throw fail("not_found", "Overnight commitment pair not found.", {
                field: "linkedOccurrenceId",
              });
            }
            return { deletedCount: del.rowCount };
          },
          { pool }
        );
      });
    },

    // 3. activities
    listActivities(options?: {
      status?: Activity["status"];
    }): Promise<RepositoryResult<Activity[]>> {
      return run(async (userId, pool) => {
        if (options?.status !== undefined) {
          if (!VALID_ACTIVITY_STATUSES.has(options.status)) {
            throw fail("validation_failed", "Invalid activity status filter.", {
              field: "status",
            });
          }
          const { rows } = await pool.query(
            `
            select ${ACTIVITY_SELECT_COLS}
            from public.activities
            where user_id = $1 and status = $2
            order by priority asc, created_at asc, id asc
            `,
            [userId, options.status]
          );
          return rows.map(mapActivityRow);
        }

        const { rows } = await pool.query(
          `
          select ${ACTIVITY_SELECT_COLS}
          from public.activities
          where user_id = $1
          order by priority asc, created_at asc, id asc
          `,
          [userId]
        );
        return rows.map(mapActivityRow);
      });
    },

    upsertActivity(activity: Activity): Promise<RepositoryResult<Activity>> {
      return run(async (userId, pool) => {
        if (!isRecord(activity)) {
          throw fail("validation_failed", "activity must be an object.", {
            field: "activity",
          });
        }
        assertUuid(activity.id, "activity.id");
        assertFirstValidationError(
          validateActivity(activity, "activity"),
          "activity"
        );

        const { rows } = await pool.query(
          `
          insert into public.activities (
            id, user_id, title, category, description, priority,
            is_deadline_based, start_date, due_date, due_minute,
            target, preferences, status, created_at, updated_at
          ) values (
            $1, $2, $3, $4, $5, $6,
            $7, $8::date, $9::date, $10,
            $11::jsonb, $12::jsonb, $13, coalesce($14::timestamptz, now()), now()
          )
          on conflict (id) do update set
            title = excluded.title,
            category = excluded.category,
            description = excluded.description,
            priority = excluded.priority,
            is_deadline_based = excluded.is_deadline_based,
            start_date = excluded.start_date,
            due_date = excluded.due_date,
            due_minute = excluded.due_minute,
            target = excluded.target,
            preferences = excluded.preferences,
            status = excluded.status,
            updated_at = now()
          where public.activities.user_id = $2
          returning ${ACTIVITY_SELECT_COLS}
          `,
          [
            activity.id,
            userId,
            activity.title.trim(),
            activity.category,
            activity.description ?? null,
            activity.priority,
            activity.isDeadlineBased,
            activity.startDate,
            activity.dueDate ?? null,
            activity.dueMinute ?? null,
            JSON.stringify(activity.target),
            JSON.stringify(activity.preferences),
            activity.status,
            activity.createdAt || null,
          ]
        );

        if (rows.length === 0) {
          throw fail("conflict", "Activity ID is already in use.", {
            field: "id",
          });
        }
        return mapActivityRow(rows[0]);
      });
    },

    deleteActivity(id: EntityId): Promise<RepositoryResult<{ deleted: true }>> {
      return run(async (userId, pool) => {
        assertUuid(id, "id");
        const del = await pool.query(
          `delete from public.activities where user_id = $1 and id = $2`,
          [userId, id]
        );
        if (del.rowCount !== 1) {
          throw fail("not_found", "Activity not found.", { field: "id" });
        }
        return { deleted: true as const };
      });
    },

    // 4. activity_progress
    listActivityProgressForWeek(
      weekStartDate: IsoDate
    ): Promise<RepositoryResult<ActivityProgress[]>> {
      return run(async (userId, pool) => {
        assertMondayDate(weekStartDate);
        const { rows } = await pool.query(
          `
          select ${PROGRESS_SELECT_COLS}
          from public.activity_progress
          where user_id = $1 and week_start_date = $2::date
          order by activity_id asc
          `,
          [userId, weekStartDate]
        );
        return rows.map(mapActivityProgressRow);
      });
    },

    upsertActivityProgress(
      progress: ActivityProgress
    ): Promise<RepositoryResult<ActivityProgress>> {
      return run(async (userId, pool) => {
        if (!isRecord(progress)) {
          throw fail("validation_failed", "progress must be an object.", {
            field: "progress",
          });
        }
        assertUuid(progress.id, "progress.id");
        assertUuid(progress.activityId, "progress.activityId");
        assertMondayDate(progress.weekStartDate, "progress.weekStartDate");
        assertFiniteNonNegativeNumber(
          progress.completedUnits,
          "progress.completedUnits"
        );

        return withTransaction(
          async (client) => {
            // Confirm activity exists AND belongs to the authenticated user.
            const actResult = await client.query(
              `
              select ${ACTIVITY_SELECT_COLS}
              from public.activities
              where user_id = $1 and id = $2
              for share
              `,
              [userId, progress.activityId]
            );
            if (actResult.rows.length === 0) {
              throw fail("not_found", "Activity not found.", {
                field: "progress.activityId",
              });
            }
            const activity = mapActivityRow(actResult.rows[0]);
            const activitiesById = new Map([[activity.id, activity]]);
            assertFirstValidationError(
              validateActivityProgress(progress, activitiesById, "progress"),
              "progress"
            );

            const { rows } = await client.query(
              `
              insert into public.activity_progress (
                id, user_id, activity_id, week_start_date,
                completed_by_date, completed_minutes, completed_units,
                missed_minutes, updated_at
              ) values (
                $1, $2, $3, $4::date,
                $5::jsonb, $6, $7::numeric,
                $8, now()
              )
              on conflict (user_id, activity_id, week_start_date) do update set
                completed_by_date = excluded.completed_by_date,
                completed_minutes = excluded.completed_minutes,
                completed_units = excluded.completed_units,
                missed_minutes = excluded.missed_minutes,
                updated_at = now()
              returning ${PROGRESS_SELECT_COLS}
              `,
              [
                progress.id,
                userId,
                progress.activityId,
                progress.weekStartDate,
                JSON.stringify(progress.completedByDate),
                progress.completedMinutes,
                progress.completedUnits,
                progress.missedMinutes,
              ]
            );

            return mapActivityProgressRow(rows[0]);
          },
          { pool }
        );
      });
    },

    // 5. prior_progress_totals
    listPriorProgressTotalsForWeek(
      weekStartDate: IsoDate
    ): Promise<RepositoryResult<PriorProgressTotals[]>> {
      return run(async (userId, pool) => {
        assertMondayDate(weekStartDate);
        const { rows } = await pool.query(
          `
          select ${PRIOR_PROGRESS_SELECT_COLS}
          from public.prior_progress_totals
          where user_id = $1 and week_start_date = $2::date
          order by activity_id asc
          `,
          [userId, weekStartDate]
        );
        return rows.map(mapPriorProgressRow);
      });
    },

    upsertPriorProgressTotals(
      weekStartDate: IsoDate,
      totals: PriorProgressTotals
    ): Promise<RepositoryResult<PriorProgressTotals>> {
      return run(async (userId, pool) => {
        assertMondayDate(weekStartDate);
        if (!isRecord(totals)) {
          throw fail("validation_failed", "priorProgressTotals must be an object.", {
            field: "priorProgressTotals",
          });
        }
        assertUuid(totals.activityId, "priorProgressTotals.activityId");

        return withTransaction(
          async (client) => {
            const actResult = await client.query(
              `
              select ${ACTIVITY_SELECT_COLS}
              from public.activities
              where user_id = $1 and id = $2
              for share
              `,
              [userId, totals.activityId]
            );
            if (actResult.rows.length === 0) {
              throw fail("not_found", "Activity not found.", {
                field: "priorProgressTotals.activityId",
              });
            }
            const activity = mapActivityRow(actResult.rows[0]);
            const activitiesById = new Map([[activity.id, activity]]);
            assertFirstValidationError(
              validatePriorProgressTotals(
                totals,
                activitiesById,
                "priorProgressTotals"
              ),
              "priorProgressTotals"
            );

            const { rows } = await client.query(
              `
              insert into public.prior_progress_totals (
                user_id, activity_id, week_start_date,
                prior_completed_minutes, prior_completed_units, updated_at
              ) values (
                $1, $2, $3::date,
                $4, $5::numeric, now()
              )
              on conflict (user_id, activity_id, week_start_date) do update set
                prior_completed_minutes = excluded.prior_completed_minutes,
                prior_completed_units = excluded.prior_completed_units,
                updated_at = now()
              returning ${PRIOR_PROGRESS_SELECT_COLS}
              `,
              [
                userId,
                totals.activityId,
                weekStartDate,
                totals.priorCompletedMinutes,
                totals.priorCompletedUnits,
              ]
            );

            return mapPriorProgressRow(rows[0]);
          },
          { pool }
        );
      });
    },

    // 6. week_workspaces
    getWeekWorkspace(
      weekStartDate: IsoDate
    ): Promise<RepositoryResult<WeekWorkspaceRecord | null>> {
      return run(async (userId, pool) => {
        assertMondayDate(weekStartDate);
        const { rows } = await pool.query(
          `
          select ${WORKSPACE_SELECT_COLS}
          from public.week_workspaces
          where user_id = $1 and week_start_date = $2::date
          `,
          [userId, weekStartDate]
        );
        return rows.length > 0 ? mapWorkspaceRow(rows[0]) : null;
      });
    },

    upsertWeekWorkspace(
      input: UpsertWeekWorkspaceInput
    ): Promise<RepositoryResult<WeekWorkspaceRecord>> {
      return run(async (userId, pool) => {
        assertMondayDate(input.weekStartDate);
        validateWorkspaceFields(input);
        return withTransaction(
          (client) => upsertWorkspaceRow(client, userId, input),
          { pool }
        );
      });
    },

    // 7. weekly_schedules (read-only directly; writes go through commitScheduleTransition)
    getWeeklySchedule(
      weekStartDate: IsoDate
    ): Promise<RepositoryResult<WeeklySchedule | null>> {
      return run(async (userId, pool) => {
        assertMondayDate(weekStartDate);
        const { rows } = await pool.query(
          `
          select ${SCHEDULE_SELECT_COLS}
          from public.weekly_schedules
          where user_id = $1 and week_start_date = $2::date
          `,
          [userId, weekStartDate]
        );
        return rows.length > 0 ? mapWeeklyScheduleRow(rows[0]) : null;
      });
    },

    // 8. week_rescue_events
    listWeekRescueEvents(
      weekStartDate: IsoDate
    ): Promise<RepositoryResult<WeekRescueEvent[]>> {
      return run(async (userId, pool) => {
        assertMondayDate(weekStartDate);
        const { rows } = await pool.query(
          `
          select ${RESCUE_EVENT_SELECT_COLS}
          from public.week_rescue_events
          where user_id = $1 and week_start_date = $2::date
          order by created_at asc, id asc
          `,
          [userId, weekStartDate]
        );
        return rows.map(mapRescueEventRow);
      });
    },

    upsertWeekRescueEvent(
      event: WeekRescueEvent
    ): Promise<RepositoryResult<WeekRescueEvent>> {
      return run(async (userId, pool) => {
        validateRescueEventForPersist(event);
        return withTransaction(
          (client) => upsertOneRescueEvent(client, userId, event),
          { pool }
        );
      });
    },

    // 9. schedule_history_entries
    getScheduleHistory(
      weekStartDate: IsoDate,
      options?: { maxEntries?: number }
    ): Promise<RepositoryResult<ScheduleHistoryState | null>> {
      return run(async (userId, pool) => {
        assertMondayDate(weekStartDate);
        const maxEntries =
          options?.maxEntries && Number.isInteger(options.maxEntries) && options.maxEntries >= 1
            ? options.maxEntries
            : DEFAULT_HISTORY_MAX_ENTRIES;

        return withTransaction(
          async (client) => {
            const schedRes = await client.query(
              `
              select id
              from public.weekly_schedules
              where user_id = $1 and week_start_date = $2::date
              `,
              [userId, weekStartDate]
            );
            if (schedRes.rows.length === 0) return null;
            return readHistoryForSchedule(
              client,
              userId,
              String(schedRes.rows[0].id),
              maxEntries
            );
          },
          { pool, isolationLevel: "REPEATABLE READ", readOnly: true }
        );
      });
    },

    // -----------------------------------------------------------------------
    // Consistent Multi-Table Week Snapshot Load (All 9 Tables)
    // -----------------------------------------------------------------------
    loadAuthenticatedWeekSnapshot(
      weekStartDate: IsoDate,
      options?: { maxHistoryEntries?: number }
    ): Promise<RepositoryResult<AuthenticatedWeekSnapshot>> {
      return run(async (userId, pool) => {
        assertMondayDate(weekStartDate);
        const maxEntries =
          options?.maxHistoryEntries &&
          Number.isInteger(options.maxHistoryEntries) &&
          options.maxHistoryEntries >= 1
            ? options.maxHistoryEntries
            : DEFAULT_HISTORY_MAX_ENTRIES;

        return withTransaction(
          async (client) => {
            const availRes = await client.query(AVAILABILITY_SELECT_SQL, [userId]);
            const fixRes = await client.query(
              `
              select ${FIXED_COMMITMENT_SELECT_COLS}
              from public.fixed_commitments
              where user_id = $1
              order by start_minute asc, id asc
              `,
              [userId]
            );
            const actRes = await client.query(
              `
              select ${ACTIVITY_SELECT_COLS}
              from public.activities
              where user_id = $1
              order by priority asc, created_at asc, id asc
              `,
              [userId]
            );
            const progRes = await client.query(
              `
              select ${PROGRESS_SELECT_COLS}
              from public.activity_progress
              where user_id = $1 and week_start_date = $2::date
              order by activity_id asc
              `,
              [userId, weekStartDate]
            );
            const priorRes = await client.query(
              `
              select ${PRIOR_PROGRESS_SELECT_COLS}
              from public.prior_progress_totals
              where user_id = $1 and week_start_date = $2::date
              order by activity_id asc
              `,
              [userId, weekStartDate]
            );
            const wsRes = await client.query(
              `
              select ${WORKSPACE_SELECT_COLS}
              from public.week_workspaces
              where user_id = $1 and week_start_date = $2::date
              `,
              [userId, weekStartDate]
            );
            const schedRes = await client.query(
              `
              select ${SCHEDULE_SELECT_COLS}
              from public.weekly_schedules
              where user_id = $1 and week_start_date = $2::date
              `,
              [userId, weekStartDate]
            );
            const rescueRes = await client.query(
              `
              select ${RESCUE_EVENT_SELECT_COLS}
              from public.week_rescue_events
              where user_id = $1 and week_start_date = $2::date
              order by created_at asc, id asc
              `,
              [userId, weekStartDate]
            );

            const schedule =
              schedRes.rows.length > 0
                ? mapWeeklyScheduleRow(schedRes.rows[0])
                : null;
            const history = schedule
              ? await readHistoryForSchedule(client, userId, schedule.id, maxEntries)
              : null;

            return {
              weekStartDate,
              availability:
                availRes.rows.length > 0 ? mapAvailabilityRow(availRes.rows[0]) : null,
              fixedCommitments: fixRes.rows.map(mapFixedCommitmentRow),
              activities: actRes.rows.map(mapActivityRow),
              progress: progRes.rows.map(mapActivityProgressRow),
              priorProgressTotals: priorRes.rows.map(mapPriorProgressRow),
              workspace: wsRes.rows.length > 0 ? mapWorkspaceRow(wsRes.rows[0]) : null,
              schedule,
              rescueEvents: rescueRes.rows.map(mapRescueEventRow),
              history,
            };
          },
          { pool, isolationLevel: "REPEATABLE READ", readOnly: true }
        );
      });
    },

    // -----------------------------------------------------------------------
    // Atomic Multi-Table Schedule Transition (Workspace + Schedule + Rescue + History)
    // -----------------------------------------------------------------------
    commitScheduleTransition(
      input: CommitScheduleTransitionInput
    ): Promise<
      RepositoryResult<{
        schedule: WeeklySchedule;
        history: ScheduleHistoryState;
        rescueEvents: WeekRescueEvent[];
        workspace: WeekWorkspaceRecord | null;
      }>
    > {
      return run(async (userId, pool) => {
        const weekStartDate = assertMondayDate(input.weekStartDate);
        validateScheduleForPersist(
          input.schedule,
          weekStartDate,
          input.expectedVersion
        );
        const maxEntries =
          Number.isInteger(input.history?.maxEntries) &&
          input.history.maxEntries >= 1
            ? input.history.maxEntries
            : DEFAULT_HISTORY_MAX_ENTRIES;
        const normalizedHistory = validateHistoryStateForPersist(
          input.schedule,
          input.history,
          maxEntries
        );

        const rescueEventsInput = input.rescueEvents ?? [];
        if (!Array.isArray(rescueEventsInput)) {
          throw fail("validation_failed", "rescueEvents must be an array.", {
            field: "rescueEvents",
          });
        }
        for (const evt of rescueEventsInput) {
          validateRescueEventForPersist(evt, weekStartDate);
        }

        if (input.workspace !== undefined) {
          validateWorkspaceFields(input.workspace);
        }

        const progressInput = input.progress;
        if (progressInput !== undefined) {
          if (!Array.isArray(progressInput)) {
            throw fail("validation_failed", "progress must be an array.", {
              field: "progress",
            });
          }
          for (const p of progressInput) {
            assertUuid(p.id, "progress.id");
            assertUuid(p.activityId, "progress.activityId");
            assertMondayDate(p.weekStartDate, "progress.weekStartDate");
            if (p.weekStartDate !== weekStartDate) {
              throw fail(
                "validation_failed",
                "progress.weekStartDate must match schedule weekStartDate.",
                { field: "progress.weekStartDate" }
              );
            }
          }
        }

        // Deterministic lock order:
        //   1. week_workspaces
        //   2. weekly_schedules
        //   3. week_rescue_events (id ASC)
        //   4. schedule_history_entries
        const orderedRescueEvents = [...rescueEventsInput].sort((a, b) =>
          a.id < b.id ? -1 : a.id > b.id ? 1 : 0
        );

        return withTransaction(
          async (client) => {
            // 1. Lock / upsert week_workspaces row first
            let savedWorkspace: WeekWorkspaceRecord | null = null;
            if (input.workspace !== undefined) {
              savedWorkspace = await upsertWorkspaceRow(client, userId, {
                weekStartDate,
                ...input.workspace,
              });
            } else {
              await client.query(
                `
                select id
                from public.week_workspaces
                where user_id = $1 and week_start_date = $2::date
                for update
                `,
                [userId, weekStartDate]
              );
            }

            // 2. Lock weekly_schedules and verify optimistic concurrency version
            const existingSched = await client.query(
              `
              select id, version
              from public.weekly_schedules
              where user_id = $1 and week_start_date = $2::date
              for update
              `,
              [userId, weekStartDate]
            );

            let savedSchedule: WeeklySchedule;

            if (existingSched.rows.length === 0) {
              if (input.expectedVersion !== null) {
                throw fail(
                  "not_found",
                  `Cannot update schedule version ${input.expectedVersion} because no schedule exists for ${weekStartDate}.`,
                  {
                    field: "expectedVersion",
                    expectedVersion: input.expectedVersion,
                    actualVersion: null,
                  }
                );
              }

              const insRes = await client.query(
                `
                insert into public.weekly_schedules (
                  id, user_id, week_start_date, timezone, version,
                  constraints_fingerprint, sessions, free_slots,
                  activity_summaries, shortfalls, summary,
                  generated_at, generated_by, restored_from_version
                ) values (
                  $1, $2, $3::date, $4, $5,
                  $6, $7::jsonb, $8::jsonb,
                  $9::jsonb, $10::jsonb, $11::jsonb,
                  coalesce($12::timestamptz, now()), $13, $14
                )
                returning ${SCHEDULE_SELECT_COLS}
                `,
                [
                  input.schedule.id,
                  userId,
                  weekStartDate,
                  input.schedule.timezone,
                  input.schedule.version,
                  input.schedule.constraintsFingerprint,
                  JSON.stringify(input.schedule.sessions),
                  JSON.stringify(input.schedule.freeSlots),
                  JSON.stringify(input.schedule.activitySummaries),
                  JSON.stringify(input.schedule.shortfalls),
                  JSON.stringify(input.schedule.summary),
                  input.schedule.generatedAt || null,
                  input.schedule.generatedBy,
                  input.schedule.restoredFromVersion ?? null,
                ]
              );
              savedSchedule = mapWeeklyScheduleRow(insRes.rows[0]);
            } else {
              const currentId = String(existingSched.rows[0].id);
              const currentVersion = Number(existingSched.rows[0].version);

              if (input.expectedVersion === null) {
                throw fail(
                  "version_conflict",
                  `A schedule (v${currentVersion}) already exists for ${weekStartDate}. Provide expectedVersion to update.`,
                  {
                    field: "expectedVersion",
                    expectedVersion: null,
                    actualVersion: currentVersion,
                  }
                );
              }

              if (currentVersion !== input.expectedVersion) {
                throw fail(
                  "version_conflict",
                  `Schedule version conflict: expected v${input.expectedVersion}, found v${currentVersion}.`,
                  {
                    field: "expectedVersion",
                    expectedVersion: input.expectedVersion,
                    actualVersion: currentVersion,
                  }
                );
              }

              if (currentId !== input.schedule.id) {
                throw fail(
                  "validation_failed",
                  "schedule.id cannot change for an existing week schedule.",
                  { field: "schedule.id" }
                );
              }

              const updRes = await client.query(
                `
                update public.weekly_schedules
                set
                  timezone = $3,
                  version = $4,
                  constraints_fingerprint = $5,
                  sessions = $6::jsonb,
                  free_slots = $7::jsonb,
                  activity_summaries = $8::jsonb,
                  shortfalls = $9::jsonb,
                  summary = $10::jsonb,
                  generated_at = coalesce($11::timestamptz, now()),
                  generated_by = $12,
                  restored_from_version = $13
                where user_id = $1
                  and week_start_date = $2::date
                  and id = $14
                  and version = $15
                returning ${SCHEDULE_SELECT_COLS}
                `,
                [
                  userId,
                  weekStartDate,
                  input.schedule.timezone,
                  input.schedule.version,
                  input.schedule.constraintsFingerprint,
                  JSON.stringify(input.schedule.sessions),
                  JSON.stringify(input.schedule.freeSlots),
                  JSON.stringify(input.schedule.activitySummaries),
                  JSON.stringify(input.schedule.shortfalls),
                  JSON.stringify(input.schedule.summary),
                  input.schedule.generatedAt || null,
                  input.schedule.generatedBy,
                  input.schedule.restoredFromVersion ?? null,
                  currentId,
                  input.expectedVersion,
                ]
              );

              if (updRes.rowCount !== 1) {
                throw fail(
                  "version_conflict",
                  "Schedule was updated concurrently before commit.",
                  {
                    field: "expectedVersion",
                    expectedVersion: input.expectedVersion,
                    actualVersion: null,
                  }
                );
              }

              savedSchedule = mapWeeklyScheduleRow(updRes.rows[0]);
            }

            // 3. Lock & upsert rescue events in deterministic id ASC order
            //    (must run BEFORE history inserts because history holds FK to rescue_event_id).
            const savedRescueEvents: WeekRescueEvent[] = [];
            if (orderedRescueEvents.length > 0) {
              await client.query(
                `
                select id
                from public.week_rescue_events
                where user_id = $1 and id = any($2::uuid[])
                order by id asc
                for update
                `,
                [userId, orderedRescueEvents.map((e) => e.id)]
              );
              for (const evt of orderedRescueEvents) {
                savedRescueEvents.push(
                  await upsertOneRescueEvent(client, userId, evt)
                );
              }
            }

            if (deps.__internalBeforeHistoryWriteForTest) {
              await deps.__internalBeforeHistoryWriteForTest();
            }

            // 3b. Upsert updated activity_progress rows atomically when supplied
            if (progressInput && progressInput.length > 0) {
              const orderedProgress = [...progressInput].sort((a, b) =>
                a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0
              );
              for (const p of orderedProgress) {
                await client.query(
                  `
                  insert into public.activity_progress (
                    id, user_id, activity_id, week_start_date,
                    completed_by_date, completed_minutes, completed_units,
                    missed_minutes, updated_at
                  ) values (
                    $1, $2, $3, $4::date,
                    $5::jsonb, $6, $7::numeric,
                    $8, coalesce($9::timestamptz, now())
                  )
                  on conflict (user_id, activity_id, week_start_date) do update set
                    completed_by_date = excluded.completed_by_date,
                    completed_minutes = excluded.completed_minutes,
                    completed_units = excluded.completed_units,
                    missed_minutes = excluded.missed_minutes,
                    updated_at = coalesce(excluded.updated_at, now())
                  `,
                  [
                    p.id,
                    userId,
                    p.activityId,
                    p.weekStartDate,
                    JSON.stringify(p.completedByDate),
                    p.completedMinutes,
                    p.completedUnits,
                    p.missedMinutes,
                    p.updatedAt || null,
                  ]
                );
              }
            }

            // 4. Replace undo/redo stacks atomically (avoids transient unique pos conflicts).
            await client.query(
              `
              delete from public.schedule_history_entries
              where user_id = $1 and schedule_id = $2
              `,
              [userId, savedSchedule.id]
            );

            const insertHistoryEntry = async (
              stack: "undo" | "redo",
              position: number,
              entry: ScheduleHistoryEntry
            ) => {
              await client.query(
                `
                insert into public.schedule_history_entries (
                  id, user_id, schedule_id, week_start_date, stack, position,
                  action_type, from_version, to_version, summary,
                  rescue_event_id, applied_option_id, constraints_fingerprint,
                  before_snapshot, after_snapshot, diff, created_at
                ) values (
                  $1, $2, $3, $4::date, $5, $6,
                  $7, $8, $9, $10,
                  $11, $12, $13,
                  $14::jsonb, $15::jsonb, $16::jsonb, coalesce($17::timestamptz, now())
                )
                `,
                [
                  entry.id,
                  userId,
                  savedSchedule.id,
                  weekStartDate,
                  stack,
                  position,
                  entry.actionType,
                  entry.fromVersion,
                  entry.toVersion,
                  entry.summary.trim(),
                  entry.rescueEventId ?? null,
                  entry.appliedOptionId ?? null,
                  entry.constraintsFingerprint,
                  JSON.stringify(entry.beforeSnapshot),
                  JSON.stringify(entry.afterSnapshot),
                  JSON.stringify(entry.diff),
                  entry.createdAt || null,
                ]
              );
            };

            for (let i = 0; i < normalizedHistory.undoStack.length; i++) {
              await insertHistoryEntry("undo", i, normalizedHistory.undoStack[i]);
            }
            for (let i = 0; i < normalizedHistory.redoStack.length; i++) {
              await insertHistoryEntry("redo", i, normalizedHistory.redoStack[i]);
            }

            const savedHistory = await readHistoryForSchedule(
              client,
              userId,
              savedSchedule.id,
              maxEntries
            );

            return {
              schedule: savedSchedule,
              history: savedHistory,
              rescueEvents: savedRescueEvents,
              workspace: savedWorkspace,
            };
          },
          { pool }
        );
      });
    },

    // -----------------------------------------------------------------------
    // Atomic Authenticated CRUD + Week Invalidation Helpers
    // -----------------------------------------------------------------------
    saveAvailabilityAndInvalidateWeek(
      weekStartDate: IsoDate,
      settings: AvailabilitySettings
    ): Promise<RepositoryResult<AvailabilitySettings>> {
      return run(async (userId, pool) => {
        assertMondayDate(weekStartDate);
        assertFirstValidationError(
          validateAvailabilitySettings(settings, "availability"),
          "availability"
        );

        return withTransaction(
          async (client) => {
            const { rows } = await client.query(
              `
              insert into public.availability_settings (
                user_id, timezone, daily_windows, default_break_minutes,
                max_weekly_activity_minutes, late_evening_start_minute,
                protected_breaks, updated_at
              ) values (
                $1, $2, $3::jsonb, $4,
                $5, $6,
                $7::jsonb, now()
              )
              on conflict (user_id) do update set
                timezone = excluded.timezone,
                daily_windows = excluded.daily_windows,
                default_break_minutes = excluded.default_break_minutes,
                max_weekly_activity_minutes = excluded.max_weekly_activity_minutes,
                late_evening_start_minute = excluded.late_evening_start_minute,
                protected_breaks = excluded.protected_breaks,
                updated_at = now()
              returning
                timezone,
                daily_windows,
                default_break_minutes,
                max_weekly_activity_minutes,
                late_evening_start_minute,
                protected_breaks,
                to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at
              `,
              [
                userId,
                settings.timezone,
                JSON.stringify(settings.dailyWindows),
                settings.defaultBreakMinutes,
                settings.maxWeeklyActivityMinutes,
                settings.lateEveningStartMinute,
                JSON.stringify(settings.protectedBreaks),
              ]
            );

            await client.query(
              `
              insert into public.week_workspaces (
                user_id, week_start_date, temporary_blocked_intervals, needs_recalculation, updated_at
              ) values ($1, $2::date, '[]'::jsonb, true, now())
              on conflict (user_id, week_start_date) do update set
                needs_recalculation = true,
                updated_at = now()
              `,
              [userId, weekStartDate]
            );

            return mapAvailabilityRow(rows[0]);
          },
          { pool }
        );
      });
    },

    saveFixedCommitmentsAndInvalidateWeek(
      weekStartDate: IsoDate,
      commitments: FixedCommitment[]
    ): Promise<RepositoryResult<FixedCommitment[]>> {
      return run(async (userId, pool) => {
        assertMondayDate(weekStartDate);
        if (!Array.isArray(commitments)) {
          throw fail("validation_failed", "commitments must be an array.", {
            field: "fixedCommitments",
          });
        }
        for (const c of commitments) {
          assertUuid(c?.id, "fixedCommitment.id");
          if (c.isLocked !== true) {
            throw fail(
              "validation_failed",
              "Fixed commitments must always have isLocked: true.",
              { field: "fixedCommitments.isLocked" }
            );
          }
          if (c.overnightLink) {
            assertUuid(
              c.overnightLink.linkedOccurrenceId,
              "fixedCommitment.overnightLink.linkedOccurrenceId"
            );
          }
        }
        assertFirstValidationError(
          validateFixedCommitments(commitments, weekStartDate),
          "fixedCommitments"
        );

        const ordered = [...commitments].sort((a, b) =>
          a.id < b.id ? -1 : a.id > b.id ? 1 : 0
        );
        const keepIds = ordered.map((c) => c.id);

        return withTransaction(
          async (client) => {
            await client.query(
              `select pg_advisory_xact_lock(hashtext('trueweek-fix:' || $1))`,
              [userId]
            );
            await client.query(
              `
              select id
              from public.fixed_commitments
              where user_id = $1
              order by id asc
              for update
              `,
              [userId]
            );

            if (keepIds.length === 0) {
              await client.query(
                `delete from public.fixed_commitments where user_id = $1`,
                [userId]
              );
            } else {
              await client.query(
                `
                delete from public.fixed_commitments
                where user_id = $1 and not (id = any($2::uuid[]))
                `,
                [userId, keepIds]
              );
            }

            const saved: FixedCommitment[] = [];
            for (const c of ordered) {
              saved.push(await upsertOneFixedCommitment(client, userId, c));
            }

            await client.query(
              `
              insert into public.week_workspaces (
                user_id, week_start_date, temporary_blocked_intervals, needs_recalculation, updated_at
              ) values ($1, $2::date, '[]'::jsonb, true, now())
              on conflict (user_id, week_start_date) do update set
                needs_recalculation = true,
                updated_at = now()
              `,
              [userId, weekStartDate]
            );

            return saved.sort((a, b) =>
              a.timeRange.startMinute !== b.timeRange.startMinute
                ? a.timeRange.startMinute - b.timeRange.startMinute
                : a.id < b.id
                  ? -1
                  : a.id > b.id
                    ? 1
                    : 0
            );
          },
          { pool }
        );
      });
    },

    saveActivitiesProgressAndInvalidateWeek(
      weekStartDate: IsoDate,
      activities: Activity[],
      progress: ActivityProgress[],
      priorProgressTotals: PriorProgressTotals[]
    ): Promise<
      RepositoryResult<{
        activities: Activity[];
        progress: ActivityProgress[];
        priorProgressTotals: PriorProgressTotals[];
      }>
    > {
      return run(async (userId, pool) => {
        assertMondayDate(weekStartDate);
        if (
          !Array.isArray(activities) ||
          !Array.isArray(progress) ||
          !Array.isArray(priorProgressTotals)
        ) {
          throw fail(
            "validation_failed",
            "activities, progress, and priorProgressTotals must be arrays.",
            { field: "activities" }
          );
        }

        const activitiesById = new Map<string, Activity>();
        activities.forEach((act, idx) => {
          assertUuid(act?.id, `activities[${idx}].id`);
          assertFirstValidationError(
            validateActivity(act, `activities[${idx}]`),
            `activities[${idx}]`
          );
          if (activitiesById.has(act.id)) {
            throw fail(
              "validation_failed",
              `Duplicate activity ID "${act.id}".`,
              { field: `activities[${idx}].id` }
            );
          }
          activitiesById.set(act.id, act);
        });

        progress.forEach((entry, idx) => {
          assertUuid(entry?.id, `progress[${idx}].id`);
          assertUuid(entry?.activityId, `progress[${idx}].activityId`);
          assertMondayDate(entry?.weekStartDate, `progress[${idx}].weekStartDate`);
          assertFiniteNonNegativeNumber(
            entry?.completedUnits,
            `progress[${idx}].completedUnits`
          );
          assertFirstValidationError(
            validateActivityProgress(entry, activitiesById, `progress[${idx}]`),
            `progress[${idx}]`
          );
        });

        priorProgressTotals.forEach((entry, idx) => {
          assertUuid(entry?.activityId, `priorProgressTotals[${idx}].activityId`);
          assertFirstValidationError(
            validatePriorProgressTotals(
              entry,
              activitiesById,
              `priorProgressTotals[${idx}]`
            ),
            `priorProgressTotals[${idx}]`
          );
        });

        const orderedActs = [...activities].sort((a, b) =>
          a.id < b.id ? -1 : a.id > b.id ? 1 : 0
        );
        const keepActIds = orderedActs.map((a) => a.id);
        const keepProgActIds = progress.map((p) => p.activityId);
        const keepPriorActIds = priorProgressTotals.map((p) => p.activityId);

        return withTransaction(
          async (client) => {
            await client.query(
              `select pg_advisory_xact_lock(hashtext('trueweek-act:' || $1))`,
              [userId]
            );
            await client.query(
              `
              select id
              from public.activities
              where user_id = $1
              order by id asc
              for update
              `,
              [userId]
            );

            if (keepActIds.length === 0) {
              await client.query(
                `delete from public.activities where user_id = $1`,
                [userId]
              );
            } else {
              await client.query(
                `
                delete from public.activities
                where user_id = $1 and not (id = any($2::uuid[]))
                `,
                [userId, keepActIds]
              );
            }

            const savedActivities: Activity[] = [];
            for (const act of orderedActs) {
              const { rows } = await client.query(
                `
                insert into public.activities (
                  id, user_id, title, category, description, priority,
                  is_deadline_based, start_date, due_date, due_minute,
                  target, preferences, status, created_at, updated_at
                ) values (
                  $1, $2, $3, $4, $5, $6,
                  $7, $8::date, $9::date, $10,
                  $11::jsonb, $12::jsonb, $13, coalesce($14::timestamptz, now()), now()
                )
                on conflict (id) do update set
                  title = excluded.title,
                  category = excluded.category,
                  description = excluded.description,
                  priority = excluded.priority,
                  is_deadline_based = excluded.is_deadline_based,
                  start_date = excluded.start_date,
                  due_date = excluded.due_date,
                  due_minute = excluded.due_minute,
                  target = excluded.target,
                  preferences = excluded.preferences,
                  status = excluded.status,
                  updated_at = now()
                where public.activities.user_id = $2
                returning ${ACTIVITY_SELECT_COLS}
                `,
                [
                  act.id,
                  userId,
                  act.title.trim(),
                  act.category,
                  act.description ?? null,
                  act.priority,
                  act.isDeadlineBased,
                  act.startDate,
                  act.dueDate ?? null,
                  act.dueMinute ?? null,
                  JSON.stringify(act.target),
                  JSON.stringify(act.preferences),
                  act.status,
                  act.createdAt || null,
                ]
              );
              if (rows.length === 0) {
                throw fail("conflict", "Activity ID is already in use.", {
                  field: "activities.id",
                });
              }
              savedActivities.push(mapActivityRow(rows[0]));
            }

            // Sync progress for this week
            if (keepProgActIds.length === 0) {
              await client.query(
                `
                delete from public.activity_progress
                where user_id = $1 and week_start_date = $2::date
                `,
                [userId, weekStartDate]
              );
            } else {
              await client.query(
                `
                delete from public.activity_progress
                where user_id = $1
                  and week_start_date = $2::date
                  and not (activity_id = any($3::uuid[]))
                `,
                [userId, weekStartDate, keepProgActIds]
              );
            }

            const savedProgress: ActivityProgress[] = [];
            for (const p of progress) {
              const { rows } = await client.query(
                `
                insert into public.activity_progress (
                  id, user_id, activity_id, week_start_date,
                  completed_by_date, completed_minutes, completed_units,
                  missed_minutes, updated_at
                ) values (
                  $1, $2, $3, $4::date,
                  $5::jsonb, $6, $7::numeric,
                  $8, now()
                )
                on conflict (user_id, activity_id, week_start_date) do update set
                  completed_by_date = excluded.completed_by_date,
                  completed_minutes = excluded.completed_minutes,
                  completed_units = excluded.completed_units,
                  missed_minutes = excluded.missed_minutes,
                  updated_at = now()
                returning ${PROGRESS_SELECT_COLS}
                `,
                [
                  p.id,
                  userId,
                  p.activityId,
                  p.weekStartDate,
                  JSON.stringify(p.completedByDate),
                  p.completedMinutes,
                  p.completedUnits,
                  p.missedMinutes,
                ]
              );
              savedProgress.push(mapActivityProgressRow(rows[0]));
            }

            // Sync prior progress totals for this week
            if (keepPriorActIds.length === 0) {
              await client.query(
                `
                delete from public.prior_progress_totals
                where user_id = $1 and week_start_date = $2::date
                `,
                [userId, weekStartDate]
              );
            } else {
              await client.query(
                `
                delete from public.prior_progress_totals
                where user_id = $1
                  and week_start_date = $2::date
                  and not (activity_id = any($3::uuid[]))
                `,
                [userId, weekStartDate, keepPriorActIds]
              );
            }

            const savedPrior: PriorProgressTotals[] = [];
            for (const p of priorProgressTotals) {
              const { rows } = await client.query(
                `
                insert into public.prior_progress_totals (
                  user_id, activity_id, week_start_date,
                  prior_completed_minutes, prior_completed_units, updated_at
                ) values (
                  $1, $2, $3::date,
                  $4, $5::numeric, now()
                )
                on conflict (user_id, activity_id, week_start_date) do update set
                  prior_completed_minutes = excluded.prior_completed_minutes,
                  prior_completed_units = excluded.prior_completed_units,
                  updated_at = now()
                returning ${PRIOR_PROGRESS_SELECT_COLS}
                `,
                [
                  userId,
                  p.activityId,
                  weekStartDate,
                  p.priorCompletedMinutes,
                  p.priorCompletedUnits,
                ]
              );
              savedPrior.push(mapPriorProgressRow(rows[0]));
            }

            await client.query(
              `
              insert into public.week_workspaces (
                user_id, week_start_date, temporary_blocked_intervals, needs_recalculation, updated_at
              ) values ($1, $2::date, '[]'::jsonb, true, now())
              on conflict (user_id, week_start_date) do update set
                needs_recalculation = true,
                updated_at = now()
              `,
              [userId, weekStartDate]
            );

            return {
              activities: savedActivities,
              progress: savedProgress,
              priorProgressTotals: savedPrior,
            };
          },
          { pool }
        );
      });
    },

    // -----------------------------------------------------------------------
    // Atomic Guest-to-Cloud Import & Explicit Cloud Replacement (All 9 Tables)
    // -----------------------------------------------------------------------
    importOrReplaceWeekTransaction(
      input: ImportOrReplaceWeekInput
    ): Promise<RepositoryResult<AuthenticatedWeekSnapshot>> {
      return run(async (userId, pool) => {
        const weekStartDate = assertMondayDate(input.weekStartDate);
        if (
          input.mode !== "import_if_empty" &&
          input.mode !== "replace_existing"
        ) {
          throw fail("validation_failed", "Invalid import mode.", {
            field: "mode",
          });
        }
        if (input.mode === "replace_existing" && input.confirmReplace !== true) {
          throw fail(
            "validation_failed",
            "Explicit confirmation is required before replacing an existing cloud plan.",
            { field: "confirmReplace" }
          );
        }

        // Validate all incoming entities BEFORE opening any DB transaction
        assertFirstValidationError(
          validateAvailabilitySettings(input.availability, "availability"),
          "availability"
        );
        for (const c of input.fixedCommitments) {
          assertUuid(c?.id, "fixedCommitments.id");
          if (c.isLocked !== true) {
            throw fail(
              "validation_failed",
              "Fixed commitments must always have isLocked: true.",
              { field: "fixedCommitments.isLocked" }
            );
          }
          if (c.overnightLink) {
            assertUuid(
              c.overnightLink.linkedOccurrenceId,
              "fixedCommitments.overnightLink.linkedOccurrenceId"
            );
          }
        }
        assertFirstValidationError(
          validateFixedCommitments(input.fixedCommitments, weekStartDate),
          "fixedCommitments"
        );

        const activitiesById = new Map<string, Activity>();
        input.activities.forEach((act, idx) => {
          assertUuid(act?.id, `activities[${idx}].id`);
          assertFirstValidationError(
            validateActivity(act, `activities[${idx}]`),
            `activities[${idx}]`
          );
          if (activitiesById.has(act.id)) {
            throw fail(
              "validation_failed",
              `Duplicate activity ID "${act.id}".`,
              { field: `activities[${idx}].id` }
            );
          }
          activitiesById.set(act.id, act);
        });

        input.progress.forEach((p, idx) => {
          assertUuid(p?.id, `progress[${idx}].id`);
          assertUuid(p?.activityId, `progress[${idx}].activityId`);
          assertMondayDate(p?.weekStartDate, `progress[${idx}].weekStartDate`);
          assertFirstValidationError(
            validateActivityProgress(p, activitiesById, `progress[${idx}]`),
            `progress[${idx}]`
          );
        });

        input.priorProgressTotals.forEach((p, idx) => {
          assertUuid(p?.activityId, `priorProgressTotals[${idx}].activityId`);
          assertFirstValidationError(
            validatePriorProgressTotals(
              p,
              activitiesById,
              `priorProgressTotals[${idx}]`
            ),
            `priorProgressTotals[${idx}]`
          );
        });

        validateWorkspaceFields(input.workspace);

        input.rescueEvents.forEach((evt) =>
          validateRescueEventForPersist(evt, weekStartDate)
        );

        if (input.schedule !== null) {
          assertUuid(input.schedule.id, "schedule.id");
          if (input.schedule.weekStartDate !== weekStartDate) {
            throw fail(
              "validation_failed",
              "schedule.weekStartDate must match weekStartDate.",
              { field: "schedule.weekStartDate" }
            );
          }
          if (!Number.isInteger(input.schedule.version) || input.schedule.version < 1) {
            throw fail(
              "validation_failed",
              "schedule.version must be a positive integer.",
              { field: "schedule.version" }
            );
          }
          if (!isValidFingerprint(input.schedule.constraintsFingerprint)) {
            throw fail(
              "validation_failed",
              "schedule.constraintsFingerprint must be a valid sha256 fingerprint.",
              { field: "schedule.constraintsFingerprint" }
            );
          }
        }

        const normalizedHistory =
          input.schedule && input.history
            ? validateHistoryStateForPersist(
                input.schedule,
                input.history,
                input.history.maxEntries ?? DEFAULT_HISTORY_MAX_ENTRIES
              )
            : null;

        return withTransaction(
          async (client) => {
            // Serialize ALL concurrent imports/replacements for this user cleanly
            await client.query(
              `select pg_advisory_xact_lock(hashtext('trueweek-import:' || $1))`,
              [userId]
            );

            // Inspect existing cloud state for this user sequentially on this client
            const existenceRes = await client.query(
              `
              select
                exists(select 1 from public.availability_settings where user_id = $1) as has_avail,
                exists(select 1 from public.fixed_commitments where user_id = $1) as has_fix,
                exists(select 1 from public.activities where user_id = $1) as has_act,
                exists(select 1 from public.week_workspaces where user_id = $1) as has_ws,
                exists(select 1 from public.week_rescue_events where user_id = $1) as has_rescue
              `,
              [userId]
            );
            const schedChk = await client.query(
              `select id, version from public.weekly_schedules where user_id = $1 and week_start_date = $2::date for update`,
              [userId, weekStartDate]
            );

            const flags = existenceRes.rows[0];
            const hasAnyCloudData =
              Boolean(flags.has_avail) ||
              Boolean(flags.has_fix) ||
              Boolean(flags.has_act) ||
              Boolean(flags.has_ws) ||
              Boolean(flags.has_rescue) ||
              schedChk.rows.length > 0;

            const currentCloudVersion =
              schedChk.rows.length > 0 ? Number(schedChk.rows[0].version) : null;

            if (input.mode === "import_if_empty" && hasAnyCloudData) {
              throw fail(
                "conflict",
                "A cloud planner already exists for this account. Review both plans and explicitly choose Keep cloud or Replace cloud.",
                { actualVersion: currentCloudVersion }
              );
            }

            if (input.mode === "replace_existing") {
              const expected =
                input.expectedCloudVersion === undefined
                  ? null
                  : input.expectedCloudVersion;
              if (currentCloudVersion !== expected) {
                throw fail(
                  "version_conflict",
                  `Cloud schedule changed before replacement (expected v${expected ?? "none"}, found v${currentCloudVersion ?? "none"}). Reload and review again.`,
                  {
                    expectedVersion: expected,
                    actualVersion: currentCloudVersion,
                  }
                );
              }
              if (
                input.schedule !== null &&
                currentCloudVersion !== null &&
                input.schedule.version <= currentCloudVersion
              ) {
                throw fail(
                  "version_conflict",
                  `Replacement schedule version (${input.schedule.version}) must exceed current cloud version (${currentCloudVersion}).`,
                  {
                    expectedVersion: currentCloudVersion,
                    actualVersion: input.schedule.version,
                  }
                );
              }

              // Remove existing rows for THIS authenticated user only (FK-safe order)
              await client.query(
                `delete from public.schedule_history_entries where user_id = $1`,
                [userId]
              );
              await client.query(
                `delete from public.week_rescue_events where user_id = $1`,
                [userId]
              );
              await client.query(
                `delete from public.weekly_schedules where user_id = $1`,
                [userId]
              );
              await client.query(
                `delete from public.week_workspaces where user_id = $1`,
                [userId]
              );
              await client.query(
                `delete from public.prior_progress_totals where user_id = $1`,
                [userId]
              );
              await client.query(
                `delete from public.activity_progress where user_id = $1`,
                [userId]
              );
              await client.query(
                `delete from public.activities where user_id = $1`,
                [userId]
              );
              await client.query(
                `delete from public.fixed_commitments where user_id = $1`,
                [userId]
              );
              await client.query(
                `delete from public.availability_settings where user_id = $1`,
                [userId]
              );
            }

            // 1. availability_settings
            const availRes = await client.query(
              `
              insert into public.availability_settings (
                user_id, timezone, daily_windows, default_break_minutes,
                max_weekly_activity_minutes, late_evening_start_minute,
                protected_breaks, updated_at
              ) values ($1, $2, $3::jsonb, $4, $5, $6, $7::jsonb, now())
              returning
                timezone,
                daily_windows,
                default_break_minutes,
                max_weekly_activity_minutes,
                late_evening_start_minute,
                protected_breaks,
                to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at
              `,
              [
                userId,
                input.availability.timezone,
                JSON.stringify(input.availability.dailyWindows),
                input.availability.defaultBreakMinutes,
                input.availability.maxWeeklyActivityMinutes,
                input.availability.lateEveningStartMinute,
                JSON.stringify(input.availability.protectedBreaks),
              ]
            );

            // 2. fixed_commitments
            const orderedFix = [...input.fixedCommitments].sort((a, b) =>
              a.id < b.id ? -1 : a.id > b.id ? 1 : 0
            );
            const savedFix: FixedCommitment[] = [];
            for (const c of orderedFix) {
              savedFix.push(await upsertOneFixedCommitment(client, userId, c));
            }

            // 3. activities
            const orderedActs = [...input.activities].sort((a, b) =>
              a.id < b.id ? -1 : a.id > b.id ? 1 : 0
            );
            const savedActs: Activity[] = [];
            for (const act of orderedActs) {
              const { rows } = await client.query(
                `
                insert into public.activities (
                  id, user_id, title, category, description, priority,
                  is_deadline_based, start_date, due_date, due_minute,
                  target, preferences, status, created_at, updated_at
                ) values (
                  $1, $2, $3, $4, $5, $6,
                  $7, $8::date, $9::date, $10,
                  $11::jsonb, $12::jsonb, $13, coalesce($14::timestamptz, now()), now()
                )
                returning ${ACTIVITY_SELECT_COLS}
                `,
                [
                  act.id,
                  userId,
                  act.title.trim(),
                  act.category,
                  act.description ?? null,
                  act.priority,
                  act.isDeadlineBased,
                  act.startDate,
                  act.dueDate ?? null,
                  act.dueMinute ?? null,
                  JSON.stringify(act.target),
                  JSON.stringify(act.preferences),
                  act.status,
                  act.createdAt || null,
                ]
              );
              savedActs.push(mapActivityRow(rows[0]));
            }

            // 4. activity_progress
            const savedProg: ActivityProgress[] = [];
            for (const p of input.progress) {
              const { rows } = await client.query(
                `
                insert into public.activity_progress (
                  id, user_id, activity_id, week_start_date,
                  completed_by_date, completed_minutes, completed_units,
                  missed_minutes, updated_at
                ) values (
                  $1, $2, $3, $4::date,
                  $5::jsonb, $6, $7::numeric,
                  $8, now()
                )
                returning ${PROGRESS_SELECT_COLS}
                `,
                [
                  p.id,
                  userId,
                  p.activityId,
                  p.weekStartDate,
                  JSON.stringify(p.completedByDate),
                  p.completedMinutes,
                  p.completedUnits,
                  p.missedMinutes,
                ]
              );
              savedProg.push(mapActivityProgressRow(rows[0]));
            }

            // 5. prior_progress_totals
            const savedPrior: PriorProgressTotals[] = [];
            for (const p of input.priorProgressTotals) {
              const { rows } = await client.query(
                `
                insert into public.prior_progress_totals (
                  user_id, activity_id, week_start_date,
                  prior_completed_minutes, prior_completed_units, updated_at
                ) values ($1, $2, $3::date, $4, $5::numeric, now())
                returning ${PRIOR_PROGRESS_SELECT_COLS}
                `,
                [
                  userId,
                  p.activityId,
                  weekStartDate,
                  p.priorCompletedMinutes,
                  p.priorCompletedUnits,
                ]
              );
              savedPrior.push(mapPriorProgressRow(rows[0]));
            }

            // 6. week_workspaces
            const savedWorkspace = await upsertWorkspaceRow(client, userId, {
              weekStartDate,
              ...input.workspace,
            });

            // 7. weekly_schedules
            let savedSchedule: WeeklySchedule | null = null;
            if (input.schedule !== null) {
              const schedRes = await client.query(
                `
                insert into public.weekly_schedules (
                  id, user_id, week_start_date, timezone, version,
                  constraints_fingerprint, sessions, free_slots,
                  activity_summaries, shortfalls, summary,
                  generated_at, generated_by, restored_from_version
                ) values (
                  $1, $2, $3::date, $4, $5,
                  $6, $7::jsonb, $8::jsonb,
                  $9::jsonb, $10::jsonb, $11::jsonb,
                  coalesce($12::timestamptz, now()), $13, $14
                )
                returning ${SCHEDULE_SELECT_COLS}
                `,
                [
                  input.schedule.id,
                  userId,
                  weekStartDate,
                  input.schedule.timezone,
                  input.schedule.version,
                  input.schedule.constraintsFingerprint,
                  JSON.stringify(input.schedule.sessions),
                  JSON.stringify(input.schedule.freeSlots),
                  JSON.stringify(input.schedule.activitySummaries),
                  JSON.stringify(input.schedule.shortfalls),
                  JSON.stringify(input.schedule.summary),
                  input.schedule.generatedAt || null,
                  input.schedule.generatedBy,
                  input.schedule.restoredFromVersion ?? null,
                ]
              );
              savedSchedule = mapWeeklyScheduleRow(schedRes.rows[0]);
            }

            // 8. week_rescue_events
            const orderedRescue = [...input.rescueEvents].sort((a, b) =>
              a.id < b.id ? -1 : a.id > b.id ? 1 : 0
            );
            const savedRescue: WeekRescueEvent[] = [];
            for (const evt of orderedRescue) {
              savedRescue.push(await upsertOneRescueEvent(client, userId, evt));
            }

            if (deps.__internalBeforeImportCommitForTest) {
              await deps.__internalBeforeImportCommitForTest();
            }

            // 9. schedule_history_entries
            let savedHistory: ScheduleHistoryState | null = null;
            if (savedSchedule && normalizedHistory) {
              const insertEntry = async (
                stack: "undo" | "redo",
                position: number,
                entry: ScheduleHistoryEntry
              ) => {
                await client.query(
                  `
                  insert into public.schedule_history_entries (
                    id, user_id, schedule_id, week_start_date, stack, position,
                    action_type, from_version, to_version, summary,
                    rescue_event_id, applied_option_id, constraints_fingerprint,
                    before_snapshot, after_snapshot, diff, created_at
                  ) values (
                    $1, $2, $3, $4::date, $5, $6,
                    $7, $8, $9, $10,
                    $11, $12, $13,
                    $14::jsonb, $15::jsonb, $16::jsonb, coalesce($17::timestamptz, now())
                  )
                  `,
                  [
                    entry.id,
                    userId,
                    savedSchedule!.id,
                    weekStartDate,
                    stack,
                    position,
                    entry.actionType,
                    entry.fromVersion,
                    entry.toVersion,
                    entry.summary.trim(),
                    entry.rescueEventId ?? null,
                    entry.appliedOptionId ?? null,
                    entry.constraintsFingerprint,
                    JSON.stringify(entry.beforeSnapshot),
                    JSON.stringify(entry.afterSnapshot),
                    JSON.stringify(entry.diff),
                    entry.createdAt || null,
                  ]
                );
              };

              for (let i = 0; i < normalizedHistory.undoStack.length; i++) {
                await insertEntry("undo", i, normalizedHistory.undoStack[i]);
              }
              for (let i = 0; i < normalizedHistory.redoStack.length; i++) {
                await insertEntry("redo", i, normalizedHistory.redoStack[i]);
              }

              savedHistory = await readHistoryForSchedule(
                client,
                userId,
                savedSchedule.id,
                input.history?.maxEntries ?? DEFAULT_HISTORY_MAX_ENTRIES
              );
            }

            return {
              weekStartDate,
              availability: mapAvailabilityRow(availRes.rows[0]),
              fixedCommitments: savedFix,
              activities: savedActs,
              progress: savedProg,
              priorProgressTotals: savedPrior,
              workspace: savedWorkspace,
              schedule: savedSchedule,
              rescueEvents: savedRescue,
              history: savedHistory,
            };
          },
          { pool }
        );
      });
    },
  };
}

export type PlannerRepository = ReturnType<typeof createPlannerRepository>;
