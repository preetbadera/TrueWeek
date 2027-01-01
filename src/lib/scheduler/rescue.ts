/**
 * TrueWeek Scheduling Engine — Week Rescue Recovery-Option Generation
 *
 * Pure, deterministic, non-mutating implementation of Step 4 from
 * `docs/architecture/data-model.md` §3.7.
 *
 * Responsibilities:
 * - Validate rescue event lifecycle (pending/applied/dismissed/reverted) and
 *   blockedWindow structure without using presentation-only `reason` text in
 *   scheduling math.
 * - Convert active temporary blocked intervals, applied existing rescue events,
 *   and the current pending event's blockedWindow into unavailable time.
 * - Generate genuinely distinct recovery options strictly via `scheduleWeek()`:
 *     1. `shift_within_week`  — keep all targets, shift into remaining free slots
 *     2. `balanced`           — protect fixed & minimums, ease flexible targets by 50%
 *     3. `defer_to_next_week` — protect deadlines & minimums, defer non-deadline flexible work
 *     4. `reduce_to_minimum`  — hold fixed & minimum floors, trim stretch & flexible work
 *     5. `accept_shortfall`   — fallback honest baseline when recovery cannot fully fit
 * - Compute exact deterministic RecoveryCost (`RECOVERY_COST_WEIGHTS`), severity,
 *   ScheduleDiff, GoalAdjustment[], and structured deadline-risk insights.
 * - Rank options deterministically by (costScore asc, strategy asc, id asc).
 *
 * Out of scope for Step 4:
 * - Undo / Re-apply history restoration
 * - ConstraintsFingerprint hashing
 * - Natural-language AI / Bedrock integration
 * - UI, database, or AWS resources
 */

import type {
  Activity,
  ActivityProgress,
  ActivityScheduledSession,
  ActivityTarget,
  EntityId,
  FreeSlot,
  GoalAdjustment,
  IsoDate,
  IsoTimestamp,
  LockedCommitmentSession,
  RecoveryCost,
  RecoveryOption,
  RecoveryStrategy,
  ScheduleDiff,
  SchedulerInput,
  TemporaryBlockedInterval,
  TimeRange,
  ValidationIssue,
  ValidationResult,
  WeeklySchedule,
  WeekRescueEvent,
} from "./types";
import { RECOVERY_COST_WEIGHTS } from "./types";
import {
  getDailyCompletedValue,
  scheduleWeek,
  selectPreservedSessions,
  toTargetMinutes,
} from "./engine";
import { classifyMissedSessions } from "./missed-recovery";
import {
  addDaysToIsoDate,
  getDayOfWeek,
  isValidIsoDate,
  validateSchedulerInput,
  validateSchedulingCutoff,
  validateTimeRange,
} from "./validate";

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export interface DeadlineRisk {
  optionId: EntityId;
  activityId: EntityId;
  activityTitle: string;
  dueDate: IsoDate;
  shortfallMinutes: number;
  targetMode: ActivityTarget["mode"];
}

export interface GenerateRescueOptionsInput {
  /** Pre-rescue WeeklySchedule (never mutated). */
  currentSchedule: WeeklySchedule;
  /** Current week's scheduling inputs (never mutated). */
  schedulerInput: SchedulerInput;
  /** Pending Week Rescue event describing what broke and effective cutoff. */
  event: WeekRescueEvent;
  /**
   * Other existing Week Rescue events. Only events with `status === "applied"`
   * contribute their blockedWindow; dismissed, reverted, and unrelated pending
   * events are strictly ignored.
   */
  existingRescueEvents?: WeekRescueEvent[];
  /**
   * Optional IDs of `status === "scheduled"` activity sessions explicitly
   * marked missed by the student for this rescue event. Never mutates
   * `currentSchedule`; candidate options treat only these sessions as
   * `status: "missed"` so `engine.ts` reschedules their work cleanly.
   */
  missedSessionIds?: EntityId[];
  /** Optional deterministic audit timestamp (defaults to `event.createdAt`). */
  generatedAt?: IsoTimestamp;
}

export type GenerateRescueOptionsResult =
  | {
      ok: true;
      /** Updated copy of the event with deduplicated, sorted `options`. */
      event: WeekRescueEvent;
      /** ID of the recommended option (lowest deterministic costScore), or null if none. */
      recommendedOptionId: EntityId | null;
      /** Plain-English explanation of why the top option is recommended. */
      recommendationReason: string;
      /** Structured list of deadlines left short under each returned option. */
      deadlinesAtRisk: DeadlineRisk[];
      /** True when the recommended option satisfies all targets with zero shortfalls. */
      hasFullyFeasibleOption: boolean;
      warnings: ValidationIssue[];
    }
  | {
      ok: false;
      validation: ValidationResult;
    };

// ---------------------------------------------------------------------------
// Exact Documented Cost Score & Severity Helpers (`data-model.md` §3.7)
// ---------------------------------------------------------------------------

export function calculateCostScore(
  cost: Omit<RecoveryCost, "costScore" | "severity">
): number {
  const otherShortfallMinutes = Math.max(
    0,
    cost.unresolvedShortfallMinutes -
      cost.minimumTargetShortfallMinutes -
      cost.fixedTargetShortfallMinutes
  );

  return (
    cost.freeTimeReducedMinutes * RECOVERY_COST_WEIGHTS.freeTimeReducedMinutes +
    cost.lateEveningMinutesAdded * RECOVERY_COST_WEIGHTS.lateEveningMinutesAdded +
    cost.restDayMinutesAdded * RECOVERY_COST_WEIGHTS.restDayMinutesAdded +
    cost.flexibleMinutesTrimmed * RECOVERY_COST_WEIGHTS.flexibleMinutesTrimmed +
    cost.minimumTargetShortfallMinutes * RECOVERY_COST_WEIGHTS.minimumTargetShortfallMinutes +
    cost.fixedTargetShortfallMinutes * RECOVERY_COST_WEIGHTS.fixedTargetShortfallMinutes +
    otherShortfallMinutes * RECOVERY_COST_WEIGHTS.otherShortfallMinutes
  );
}

export function classifySeverity(
  cost: Omit<RecoveryCost, "costScore" | "severity">
): RecoveryCost["severity"] {
  if (
    cost.fixedTargetShortfallMinutes > 0 ||
    cost.minimumTargetShortfallMinutes > 0 ||
    cost.unresolvedShortfallMinutes > 120 ||
    cost.lateEveningMinutesAdded > 120 ||
    cost.restDayMinutesAdded > 120
  ) {
    return "high";
  }

  if (
    cost.unresolvedShortfallMinutes > 0 ||
    cost.lateEveningMinutesAdded > 60 ||
    cost.restDayMinutesAdded > 0 ||
    cost.flexibleMinutesTrimmed > 120
  ) {
    return "moderate";
  }

  return "low";
}

// ---------------------------------------------------------------------------
// Validation Helpers
// ---------------------------------------------------------------------------

const VALID_RESCUE_STATUSES = new Set(["pending", "applied", "dismissed", "reverted"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateRescueEventForGeneration(
  event: WeekRescueEvent,
  currentSchedule: WeeklySchedule,
  schedulerInput: SchedulerInput,
  existingRescueEvents?: WeekRescueEvent[]
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!isRecord(currentSchedule) || !Array.isArray(currentSchedule.sessions)) {
    errors.push({
      severity: "error",
      code: "INVALID_CURRENT_SCHEDULE",
      field: "currentSchedule",
      message: "currentSchedule must be a valid WeeklySchedule object.",
    });
  }

  const inputRes = validateSchedulerInput(schedulerInput);
  errors.push(...inputRes.errors);
  warnings.push(...inputRes.warnings);

  if (!isRecord(event)) {
    errors.push({
      severity: "error",
      code: "INVALID_RESCUE_EVENT",
      field: "event",
      message: "WeekRescueEvent must be an object.",
    });
    return { valid: false, errors, warnings };
  }

  if (typeof event.id !== "string" || event.id.trim().length === 0) {
    errors.push({
      severity: "error",
      code: "INVALID_ID",
      field: "event.id",
      message: "WeekRescueEvent id must be a non-empty string.",
    });
  }

  if (!isValidIsoDate(event.weekStartDate)) {
    errors.push({
      severity: "error",
      code: "INVALID_DATE",
      field: "event.weekStartDate",
      message: `Invalid event weekStartDate "${String(event.weekStartDate)}".`,
    });
  } else if (
    isRecord(currentSchedule) &&
    event.weekStartDate !== currentSchedule.weekStartDate
  ) {
    errors.push({
      severity: "error",
      code: "WEEK_MISMATCH",
      field: "event.weekStartDate",
      message: "WeekRescueEvent weekStartDate must match currentSchedule.weekStartDate.",
    });
  }

  if (typeof event.status !== "string" || !VALID_RESCUE_STATUSES.has(event.status)) {
    errors.push({
      severity: "error",
      code: "INVALID_RESCUE_STATUS",
      field: "event.status",
      message: 'event.status must be "pending", "applied", "dismissed", or "reverted".',
    });
  } else if (event.status === "applied") {
    errors.push({
      severity: "error",
      code: "RESCUE_EVENT_ALREADY_APPLIED",
      field: "event.status",
      message: "Cannot generate new options for a Week Rescue event that is already applied.",
    });
  } else if (event.status === "dismissed" || event.status === "reverted") {
    errors.push({
      severity: "error",
      code: "RESCUE_EVENT_NOT_ACTIVE",
      field: "event.status",
      message: `Cannot generate options for a "${event.status}" Week Rescue event.`,
    });
  }

  const cutoffRes = validateSchedulingCutoff(
    { effectiveDate: event.effectiveDate, effectiveMinute: event.effectiveMinute },
    "event"
  );
  errors.push(...cutoffRes.errors);
  warnings.push(...cutoffRes.warnings);

  if (event.blockedWindow !== undefined) {
    if (!isRecord(event.blockedWindow)) {
      errors.push({
        severity: "error",
        code: "INVALID_BLOCKED_WINDOW",
        field: "event.blockedWindow",
        message: "blockedWindow must be an object with date, timeRange, and reason.",
      });
    } else {
      if (!isValidIsoDate(event.blockedWindow.date)) {
        errors.push({
          severity: "error",
          code: "INVALID_DATE",
          field: "event.blockedWindow.date",
          message: `Invalid blockedWindow date "${String(event.blockedWindow.date)}".`,
        });
      }
      if (typeof event.blockedWindow.reason !== "string") {
        errors.push({
          severity: "error",
          code: "INVALID_BLOCKED_WINDOW_REASON",
          field: "event.blockedWindow.reason",
          message: "blockedWindow.reason must be a string.",
        });
      }
      const trRes = validateTimeRange(
        event.blockedWindow.timeRange as TimeRange,
        "event.blockedWindow.timeRange"
      );
      errors.push(...trRes.errors);
      warnings.push(...trRes.warnings);
    }
  }

  if (existingRescueEvents !== undefined) {
    if (!Array.isArray(existingRescueEvents)) {
      errors.push({
        severity: "error",
        code: "INVALID_RESCUE_EVENTS",
        field: "existingRescueEvents",
        message: "existingRescueEvents must be an array.",
      });
    } else {
      existingRescueEvents.forEach((evt, idx) => {
        const f = `existingRescueEvents[${idx}]`;
        if (!isRecord(evt)) {
          errors.push({
            severity: "error",
            code: "INVALID_RESCUE_EVENT",
            field: f,
            message: "WeekRescueEvent must be an object.",
          });
          return;
        }
        if (typeof evt.status !== "string" || !VALID_RESCUE_STATUSES.has(evt.status)) {
          errors.push({
            severity: "error",
            code: "INVALID_RESCUE_STATUS",
            field: `${f}.status`,
            message: 'status must be "pending", "applied", "dismissed", or "reverted".',
          });
        }
        if (evt.blockedWindow !== undefined) {
          if (!isRecord(evt.blockedWindow)) {
            errors.push({
              severity: "error",
              code: "INVALID_BLOCKED_WINDOW",
              field: `${f}.blockedWindow`,
              message: "blockedWindow must be an object with date, timeRange, and reason.",
            });
            return;
          }
          if (!isValidIsoDate(evt.blockedWindow.date)) {
            errors.push({
              severity: "error",
              code: "INVALID_DATE",
              field: `${f}.blockedWindow.date`,
              message: `Invalid blockedWindow date "${String(evt.blockedWindow.date)}".`,
            });
          }
          if (typeof evt.blockedWindow.reason !== "string") {
            errors.push({
              severity: "error",
              code: "INVALID_BLOCKED_WINDOW_REASON",
              field: `${f}.blockedWindow.reason`,
              message: "blockedWindow.reason must be a string.",
            });
          }
          const bwRes = validateTimeRange(
            evt.blockedWindow.timeRange as TimeRange,
            `${f}.blockedWindow.timeRange`
          );
          errors.push(...bwRes.errors);
          warnings.push(...bwRes.warnings);
        }
      });
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

// ---------------------------------------------------------------------------
// Internal Math & Diff Helpers
// ---------------------------------------------------------------------------

function getActivitySessions(schedule: WeeklySchedule): ActivityScheduledSession[] {
  return schedule.sessions.filter(
    (s): s is ActivityScheduledSession =>
      s.sourceType === "activity" && s.status !== "cancelled_by_student"
  );
}

function getLockedCommitmentKey(s: LockedCommitmentSession): string {
  return `${s.sourceId}|${s.date}|${s.timeRange.startMinute}|${s.timeRange.endMinute}|${s.linkedOccurrenceId ?? ""}`;
}

/** Verifies hard invariant: fixed commitments are never moved, shortened, or dropped. */
function countFixedCommitmentsTouched(
  before: WeeklySchedule,
  after: WeeklySchedule
): number {
  const beforeKeys = new Set(
    before.sessions
      .filter((s): s is LockedCommitmentSession => s.sourceType === "fixed_commitment")
      .map(getLockedCommitmentKey)
  );
  const afterKeys = new Set(
    after.sessions
      .filter((s): s is LockedCommitmentSession => s.sourceType === "fixed_commitment")
      .map(getLockedCommitmentKey)
  );

  let touched = 0;
  for (const k of beforeKeys) {
    if (!afterKeys.has(k)) touched++;
  }
  for (const k of afterKeys) {
    if (!beforeKeys.has(k)) touched++;
  }
  return touched;
}

export function measureLateEveningMinutes(
  sessions: ActivityScheduledSession[],
  lateEveningStartMinute: number
): number {
  let total = 0;
  for (const s of sessions) {
    const start = Math.max(s.timeRange.startMinute, lateEveningStartMinute);
    if (s.timeRange.endMinute > start) {
      total += s.timeRange.endMinute - start;
    }
  }
  return total;
}

export function measureRestDayMinutes(
  sessions: ActivityScheduledSession[],
  restDays: ReadonlySet<number>
): number {
  let total = 0;
  for (const s of sessions) {
    if (restDays.has(s.dayOfWeek)) {
      total += s.durationMinutes;
    }
  }
  return total;
}

function measureRemainingActivityMinutes(
  sessions: ActivityScheduledSession[],
  effectiveDate: IsoDate,
  effectiveMinute: number
): number {
  let total = 0;
  for (const s of sessions) {
    if (s.date > effectiveDate) {
      total += s.durationMinutes;
    } else if (s.date === effectiveDate && s.timeRange.endMinute > effectiveMinute) {
      const start = Math.max(s.timeRange.startMinute, effectiveMinute);
      total += s.timeRange.endMinute - start;
    }
  }
  return total;
}

export function measureRemainingFreeMinutesFromCutoff(
  freeSlots: readonly FreeSlot[],
  effectiveDate: IsoDate,
  effectiveMinute: number
): number {
  let total = 0;
  for (const slot of freeSlots) {
    if (slot.date > effectiveDate) {
      total += slot.durationMinutes;
    } else if (slot.date === effectiveDate && slot.timeRange.endMinute > effectiveMinute) {
      const start = Math.max(slot.timeRange.startMinute, effectiveMinute);
      total += slot.timeRange.endMinute - start;
    }
  }
  return total;
}

function measureDailyScheduledFromEffectiveDate(
  sessions: readonly ActivityScheduledSession[],
  activityId: EntityId,
  effectiveDate: IsoDate
): number {
  let total = 0;
  for (const s of sessions) {
    if (s.sourceId === activityId && s.status === "scheduled" && s.date >= effectiveDate) {
      total += s.durationMinutes;
    }
  }
  return total;
}

function measureExtraCompletedFromEffectiveDate(
  sessions: readonly ActivityScheduledSession[],
  activity: Activity,
  progress: ActivityProgress | undefined,
  effectiveDate: IsoDate
): number {
  const byDate = new Map<IsoDate, number>();
  for (const s of sessions) {
    if (s.sourceId === activity.id && s.status === "completed" && s.date >= effectiveDate) {
      byDate.set(s.date, (byDate.get(s.date) ?? 0) + s.durationMinutes);
    }
  }
  let extra = 0;
  for (const [date, compSessMins] of byDate.entries()) {
    const doneRaw = getDailyCompletedValue(progress?.completedByDate[date], activity.target);
    const doneMins = toTargetMinutes(doneRaw, activity.target);
    extra += Math.max(0, compSessMins - doneMins);
  }
  return extra;
}

export function computeScheduleDiff(
  before: WeeklySchedule,
  after: WeeklySchedule
): ScheduleDiff {
  const beforeActs = getActivitySessions(before);
  const afterActs = getActivitySessions(after);

  const exactKey = (s: ActivityScheduledSession) =>
    `${s.sourceId}|${s.date}|${s.timeRange.startMinute}|${s.timeRange.endMinute}`;

  // Match exact unchanged sessions first
  const remainingAfter = [...afterActs];
  const unmatchedBefore: ActivityScheduledSession[] = [];

  for (const b of beforeActs) {
    const matchIdx = remainingAfter.findIndex((a) => exactKey(a) === exactKey(b));
    if (matchIdx >= 0) {
      remainingAfter.splice(matchIdx, 1);
    } else {
      unmatchedBefore.push(b);
    }
  }

  // Match shortened sessions (same activity, same date, same startMinute, shorter duration)
  const shortenedSessions: ScheduleDiff["shortenedSessions"] = [];
  const stillUnmatchedBefore: ActivityScheduledSession[] = [];

  for (const b of unmatchedBefore) {
    const shortIdx = remainingAfter.findIndex(
      (a) =>
        a.sourceId === b.sourceId &&
        a.date === b.date &&
        a.timeRange.startMinute === b.timeRange.startMinute &&
        a.durationMinutes < b.durationMinutes
    );
    if (shortIdx >= 0) {
      const a = remainingAfter.splice(shortIdx, 1)[0];
      shortenedSessions.push({
        sessionId: b.id,
        title: b.title,
        beforeMinutes: b.durationMinutes,
        afterMinutes: a.durationMinutes,
      });
    } else {
      stillUnmatchedBefore.push(b);
    }
  }

  // Match moved sessions (same activity, same duration, different slot)
  const movedSessions: ScheduleDiff["movedSessions"] = [];
  const removedSessionIds: EntityId[] = [];

  for (const b of stillUnmatchedBefore) {
    const moveIdx = remainingAfter.findIndex(
      (a) => a.sourceId === b.sourceId && a.durationMinutes === b.durationMinutes
    );
    if (moveIdx >= 0) {
      const a = remainingAfter.splice(moveIdx, 1)[0];
      movedSessions.push({
        sessionId: b.id,
        title: b.title,
        fromDate: b.date,
        fromRange: { ...b.timeRange },
        toDate: a.date,
        toRange: { ...a.timeRange },
      });
    } else {
      removedSessionIds.push(b.id);
    }
  }

  return {
    addedSessions: remainingAfter.map((s) => ({
      ...s,
      timeRange: { ...s.timeRange },
    })),
    removedSessionIds: removedSessionIds.sort(),
    movedSessions: movedSessions.sort((a, b) =>
      a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0
    ),
    shortenedSessions: shortenedSessions.sort((a, b) =>
      a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0
    ),
  };
}

function getRemainingDemandInfo(params: {
  activity: Activity;
  weekStartDate: IsoDate;
  weekDates: IsoDate[];
  effectiveDate: IsoDate;
  progressByActivityId: ReadonlyMap<EntityId, ActivityProgress>;
  priorMinutesByActivityId: ReadonlyMap<EntityId, { minutes: number; units: number }>;
}): { remainingTargetMinutes: number; remainingMinimumMinutes: number } {
  const {
    activity,
    weekStartDate,
    weekDates,
    effectiveDate,
    progressByActivityId,
    priorMinutesByActivityId,
  } = params;
  const target = activity.target;
  const progress = progressByActivityId.get(activity.id);
  const weekEndDate = weekDates[6];

  if (target.period === "daily") {
    const activeDaySet = new Set<number>(target.activeDays ?? [0, 1, 2, 3, 4, 5, 6]);
    let remainingTarget = 0;
    let remainingMin = 0;
    for (const d of weekDates) {
      if (!activeDaySet.has(getDayOfWeek(d))) continue;
      if (d < activity.startDate || d < effectiveDate) continue;
      if (activity.dueDate !== undefined && d > activity.dueDate) continue;
      const done = getDailyCompletedValue(progress?.completedByDate[d], target);
      remainingTarget += toTargetMinutes(Math.max(0, target.targetValue - done), target);
      if (target.mode === "minimum") {
        remainingMin += toTargetMinutes(Math.max(0, target.minimumValue - done), target);
      }
    }
    return {
      remainingTargetMinutes: remainingTarget,
      remainingMinimumMinutes:
        target.mode === "fixed" ? remainingTarget : remainingMin,
    };
  }

  if (target.period === "weekly") {
    const done = progress
      ? target.unit === "minutes"
        ? progress.completedMinutes
        : progress.completedUnits
      : 0;
    const remTarget = toTargetMinutes(Math.max(0, target.targetValue - done), target);
    const remMin =
      target.mode === "minimum"
        ? toTargetMinutes(Math.max(0, target.minimumValue - done), target)
        : 0;
    return {
      remainingTargetMinutes: remTarget,
      remainingMinimumMinutes: target.mode === "fixed" ? remTarget : remMin,
    };
  }

  // period === "total"
  const prior = priorMinutesByActivityId.get(activity.id);
  const priorRaw = prior ? (target.unit === "minutes" ? prior.minutes : prior.units) : 0;
  const weekRaw = progress
    ? target.unit === "minutes"
      ? progress.completedMinutes
      : progress.completedUnits
    : 0;
  const totalDone = priorRaw + weekRaw;

  const remTotal = toTargetMinutes(Math.max(0, target.targetValue - totalDone), target);
  const remTotalMin =
    target.mode === "minimum"
      ? toTargetMinutes(Math.max(0, target.minimumValue - totalDone), target)
      : 0;

  let weeklyShare = remTotal;
  let weeklyMinShare = remTotalMin;
  if (
    activity.dueDate !== undefined &&
    activity.dueDate >= effectiveDate &&
    activity.dueDate > weekEndDate
  ) {
    const anchor = effectiveDate > weekStartDate ? effectiveDate : weekStartDate;
    const [y1, m1, d1] = anchor.split("-").map(Number);
    const [y2, m2, d2] = activity.dueDate.split("-").map(Number);
    const dt1 = new Date(0);
    dt1.setUTCFullYear(y1, m1 - 1, d1);
    dt1.setUTCHours(0, 0, 0, 0);
    const dt2 = new Date(0);
    dt2.setUTCFullYear(y2, m2 - 1, d2);
    dt2.setUTCHours(0, 0, 0, 0);
    const days = Math.floor((dt2.getTime() - dt1.getTime()) / 86_400_000) + 1;
    const weeksRemaining = Math.max(1, Math.ceil(days / 7));
    weeklyShare = Math.ceil(remTotal / weeksRemaining);
    weeklyMinShare = Math.ceil(remTotalMin / weeksRemaining);
  }

  return {
    remainingTargetMinutes: weeklyShare,
    remainingMinimumMinutes: target.mode === "fixed" ? weeklyShare : weeklyMinShare,
  };
}

// ---------------------------------------------------------------------------
// Activity Adjustment Variants (Never Mutate Original Activities)
// ---------------------------------------------------------------------------

function buildTrimmedActivityForBalanced(activity: Activity): Activity | null {
  if (activity.status !== "active" || activity.target.mode !== "flexible") {
    return { ...activity };
  }

  const t = activity.target;
  if (t.unit === "minutes") {
    const trimmed = Math.floor(t.targetValue * 0.5);
    if (trimmed <= 0 || trimmed < activity.preferences.minSessionMinutes) {
      return { ...activity, status: "paused" };
    }
    return { ...activity, target: { ...t, targetValue: trimmed } };
  }

  // unit === "count"
  const trimmedUnits = Number((t.targetValue * 0.5).toFixed(2));
  const trimmedMinutes = Math.ceil(trimmedUnits * t.estimatedMinutesPerUnit);
  if (trimmedUnits <= 0 || trimmedMinutes < activity.preferences.minSessionMinutes) {
    return { ...activity, status: "paused" };
  }
  return { ...activity, target: { ...t, targetValue: trimmedUnits } };
}

function buildActivityForReduceToMinimum(activity: Activity): Activity {
  if (activity.status !== "active") return { ...activity };
  if (activity.target.mode === "flexible") {
    return { ...activity, status: "paused" };
  }
  if (activity.target.mode === "minimum") {
    return {
      ...activity,
      target: {
        ...activity.target,
        targetValue: activity.target.minimumValue,
      },
    };
  }
  return { ...activity };
}

function buildActivityForDeferNonDeadline(activity: Activity): Activity {
  if (activity.status !== "active") return { ...activity };
  if (activity.target.mode === "flexible" && !activity.isDeadlineBased) {
    return { ...activity, status: "paused" };
  }
  return { ...activity };
}

// ---------------------------------------------------------------------------
// Candidate Signature (Deduplicates Identical Resulting Plans)
// ---------------------------------------------------------------------------

function buildOptionSignature(
  schedule: WeeklySchedule,
  adjustments: GoalAdjustment[]
): string {
  const sessionKey = getActivitySessions(schedule)
    .map((s) => `${s.sourceId}:${s.date}:${s.timeRange.startMinute}-${s.timeRange.endMinute}`)
    .join(";");
  const adjKey = adjustments
    .map((a) => `${a.activityId}:${a.afterMinutes}:${a.deferredToNextWeekMinutes}`)
    .sort()
    .join(";");
  return `${sessionKey}||${adjKey}`;
}

const STRATEGY_PRIORITY: Record<RecoveryStrategy, number> = {
  shift_within_week: 0,
  balanced: 1,
  defer_to_next_week: 2,
  reduce_to_minimum: 3,
  trim_flexible: 4,
  accept_shortfall: 5,
};

// ---------------------------------------------------------------------------
// Main Entry Point
// ---------------------------------------------------------------------------

/**
 * Generates ranked, explainable, deterministic Week Rescue recovery options
 * for a pending `WeekRescueEvent`. Never mutates caller objects.
 */
export function generateRescueOptions(
  input: GenerateRescueOptionsInput
): GenerateRescueOptionsResult {
  if (!isRecord(input)) {
    return {
      ok: false,
      validation: {
        valid: false,
        errors: [
          {
            severity: "error",
            code: "INVALID_INPUT",
            field: "input",
            message: "GenerateRescueOptionsInput must be an object.",
          },
        ],
        warnings: [],
      },
    };
  }

  const validation = validateRescueEventForGeneration(
    input.event,
    input.currentSchedule,
    input.schedulerInput,
    input.existingRescueEvents
  );
  if (!validation.valid) {
    return { ok: false, validation };
  }

  const { currentSchedule, schedulerInput, event } = input;
  const weekStartDate = schedulerInput.weekStartDate;

  // Identify already-recovered missed sessions via the single shared classifier
  // so they cannot be offered or recovered twice (including shift-only options).
  const recoveredMap = classifyMissedSessions(
    currentSchedule,
    input.existingRescueEvents,
    event.id
  );
  const alreadyRecoveredMissedIds = new Set<EntityId>();
  for (const [id, state] of recoveredMap.entries()) {
    if (state !== "unresolved") {
      alreadyRecoveredMissedIds.add(id);
    }
  }

  // Validate optional explicit missedSessionIds (never allow fixed commitments,
  // breaks, completed/cancelled, already-recovered missed, or unknown IDs).
  // Already-missed UNRECOVERED sessions are explicitly allowed so direct
  // calendar misses can be recovered via Week Rescue without double-counting.
  const missedIdSet = new Set<EntityId>();
  if (input.missedSessionIds !== undefined) {
    if (!Array.isArray(input.missedSessionIds)) {
      return {
        ok: false,
        validation: {
          valid: false,
          errors: [
            {
              severity: "error",
              code: "INVALID_MISSED_SESSION_IDS",
              field: "missedSessionIds",
              message: "missedSessionIds must be an array of session IDs.",
            },
          ],
          warnings: validation.warnings,
        },
      };
    }
    const sessionsById = new Map(currentSchedule.sessions.map((s) => [s.id, s]));
    for (const sid of input.missedSessionIds) {
      const target = sessionsById.get(sid);
      if (!target) {
        return {
          ok: false,
          validation: {
            valid: false,
            errors: [
              {
                severity: "error",
                code: "MISSED_SESSION_NOT_FOUND",
                field: "missedSessionIds",
                message: `Session "${String(sid)}" was not found in the current schedule.`,
              },
            ],
            warnings: validation.warnings,
          },
        };
      }
      if (target.sourceType !== "activity" || target.isLocked) {
        return {
          ok: false,
          validation: {
            valid: false,
            errors: [
              {
                severity: "error",
                code: "FIXED_SESSION_CANNOT_BE_MISSED",
                field: "missedSessionIds",
                message: "Fixed commitments and protected breaks cannot be marked missed.",
              },
            ],
            warnings: validation.warnings,
          },
        };
      }
      if (target.status === "missed") {
        if (alreadyRecoveredMissedIds.has(target.id)) {
          return {
            ok: false,
            validation: {
              valid: false,
              errors: [
                {
                  severity: "error",
                  code: "MISSED_SESSION_ALREADY_RECOVERED",
                  field: "missedSessionIds",
                  message: `Session "${target.title}" has already been rescheduled and does not need recovery again.`,
                },
              ],
              warnings: validation.warnings,
            },
          };
        }
        // Unrecovered direct miss: already `status: "missed"`, keep it so rescue reschedules its demand
        continue;
      }
      if (target.status !== "scheduled") {
        return {
          ok: false,
          validation: {
            valid: false,
            errors: [
              {
                severity: "error",
                code: "SESSION_NOT_SCHEDULED",
                field: "missedSessionIds",
                message: `Session "${target.title}" is already "${target.status}" and cannot be marked missed again.`,
              },
            ],
            warnings: validation.warnings,
          },
        };
      }
      missedIdSet.add(sid);
    }
  }

  // Clone currentSchedule internally with ONLY explicitly selected sessions
  // flipped to `status: "missed"` — caller's `currentSchedule` is never mutated.
  const effectiveSourceSchedule: WeeklySchedule =
    missedIdSet.size > 0
      ? {
          ...currentSchedule,
          sessions: currentSchedule.sessions.map((s) =>
            s.sourceType === "activity" && missedIdSet.has(s.id)
              ? { ...s, timeRange: { ...s.timeRange }, status: "missed" as const }
              : s
          ),
        }
      : currentSchedule;

  const weekDates = Array.from({ length: 7 }, (_, i) => addDaysToIsoDate(weekStartDate, i));
  const weekEndDate = weekDates[6];
  const restDays = new Set<number>(
    schedulerInput.availability.dailyWindows
      .filter((w) => w.isPreferredRestDay)
      .map((w) => w.dayOfWeek)
  );
  const lateStart = schedulerInput.availability.lateEveningStartMinute;
  const generatedAt = input.generatedAt ?? event.createdAt;

  // Build active temporary blocked intervals (excluding presentation-only `reason` text!)
  const activeBlocked: TemporaryBlockedInterval[] = [
    ...(schedulerInput.temporaryBlockedIntervals ?? []).filter((b) => b.active).map((b) => ({
      date: b.date,
      timeRange: { ...b.timeRange },
      active: true,
    })),
  ];

  // Include ONLY already-applied existing rescue events (ignore dismissed/reverted/unrelated pending)
  for (const existing of input.existingRescueEvents ?? []) {
    if (existing.id === event.id) continue;
    if (existing.status === "applied" && existing.blockedWindow) {
      activeBlocked.push({
        date: existing.blockedWindow.date,
        timeRange: { ...existing.blockedWindow.timeRange },
        active: true,
      });
    }
  }

  // Pending event's blockedWindow becomes active strictly during candidate option generation
  if (event.blockedWindow) {
    activeBlocked.push({
      date: event.blockedWindow.date,
      timeRange: { ...event.blockedWindow.timeRange },
      active: true,
    });
  }

  const progressByActivityId = new Map<EntityId, ActivityProgress>();
  for (const p of schedulerInput.progress ?? []) {
    if (p.weekStartDate === weekStartDate) progressByActivityId.set(p.activityId, p);
  }
  const priorByActivityId = new Map<EntityId, { minutes: number; units: number }>();
  for (const prior of schedulerInput.priorProgressTotals ?? []) {
    priorByActivityId.set(prior.activityId, {
      minutes: prior.priorCompletedMinutes,
      units: prior.priorCompletedUnits,
    });
  }

  const currentActivitySessions = getActivitySessions(currentSchedule);
  const currentLateMinutes = measureLateEveningMinutes(currentActivitySessions, lateStart);
  const currentRestMinutes = measureRestDayMinutes(currentActivitySessions, restDays);
  const currentRemainingMinutes = measureRemainingActivityMinutes(
    currentActivitySessions,
    event.effectiveDate,
    event.effectiveMinute
  );
  const currentPostCutoffFreeMinutes = measureRemainingFreeMinutesFromCutoff(
    currentSchedule.freeSlots,
    event.effectiveDate,
    event.effectiveMinute
  );

  // Build strategy candidates (each uses pure copies and calls scheduleWeek())
  const strategySpecs: {
    strategy: RecoveryStrategy;
    id: string;
    label: string;
    summary: string;
    deferNonDeadlineFlex: boolean;
    activities: Activity[];
  }[] = [
    {
      strategy: "shift_within_week",
      id: `${event.id}:opt-shift`,
      label: "Keep all targets and shift into open slots",
      summary:
        "Keeps every fixed, minimum, and flexible goal intact and places remaining work into open slots after the cutoff.",
      deferNonDeadlineFlex: false,
      activities: schedulerInput.activities.map((a) => ({ ...a })),
    },
    {
      strategy: "balanced",
      id: `${event.id}:opt-balanced`,
      label: "Protect fixed & minimums, ease flexible goals by half",
      summary:
        "Keeps fixed commitments and minimum floors protected while halving flexible targets to leave more breathing room.",
      deferNonDeadlineFlex: true,
      activities: schedulerInput.activities
        .map(buildTrimmedActivityForBalanced)
        .filter((a): a is Activity => a !== null),
    },
    {
      strategy: "defer_to_next_week",
      id: `${event.id}:opt-defer`,
      label: "Protect deadlines & minimums, defer flexible goals",
      summary:
        "Keeps deadlines, fixed targets, and minimum floors protected while deferring ongoing flexible goals to next week.",
      deferNonDeadlineFlex: true,
      activities: schedulerInput.activities.map(buildActivityForDeferNonDeadline),
    },
    {
      strategy: "reduce_to_minimum",
      id: `${event.id}:opt-minimum`,
      label: "Hold minimum floors and reclaim extra stretch time",
      summary:
        "Protects fixed targets and minimum floors only, freeing up stretch and flexible time to recover from a tight week.",
      deferNonDeadlineFlex: true,
      activities: schedulerInput.activities.map(buildActivityForReduceToMinimum),
    },
  ];

  const candidateOptions: RecoveryOption[] = [];
  const signatureMap = new Map<string, RecoveryOption>();
  const collectedWarnings = [...validation.warnings];

  for (const spec of strategySpecs) {
    const candidateCutoff = {
      effectiveDate: event.effectiveDate,
      effectiveMinute: event.effectiveMinute,
    };
    const candidateProgress = schedulerInput.progress?.filter((p) =>
      spec.activities.some((a) => a.id === p.activityId)
    );
    const candidatePrior = schedulerInput.priorProgressTotals?.filter((p) =>
      spec.activities.some((a) => a.id === p.activityId)
    );
    const preservedSessions = selectPreservedSessions({
      previousSchedule: effectiveSourceSchedule,
      weekStartDate,
      availability: schedulerInput.availability,
      fixedCommitments: schedulerInput.fixedCommitments,
      activities: spec.activities,
      progress: candidateProgress,
      priorProgressTotals: candidatePrior,
      cutoff: candidateCutoff,
      temporaryBlockedIntervals: activeBlocked,
      preserveUnaffectedFuture: true,
    });

    const res = scheduleWeek({
      weekStartDate,
      availability: schedulerInput.availability,
      fixedCommitments: schedulerInput.fixedCommitments,
      activities: spec.activities,
      progress: candidateProgress,
      priorProgressTotals: candidatePrior,
      cutoff: candidateCutoff,
      temporaryBlockedIntervals: activeBlocked,
      preservedSessions,
      scheduleId: currentSchedule.id,
      version: currentSchedule.version + 1,
      generatedAt,
      generatedBy: "week_rescue",
    });

    if (!res.ok) continue;
    collectedWarnings.push(...res.warnings);

    const candidateSchedule = res.schedule;

    // Hard safety check: fixed commitments must NEVER move
    if (countFixedCommitmentsTouched(currentSchedule, candidateSchedule) !== 0) {
      continue;
    }

    const candidateActivitySessions = getActivitySessions(candidateSchedule);
    const candidateLateMinutes = measureLateEveningMinutes(candidateActivitySessions, lateStart);
    const candidateRestMinutes = measureRestDayMinutes(candidateActivitySessions, restDays);
    const candidateRemainingMinutes = measureRemainingActivityMinutes(
      candidateActivitySessions,
      event.effectiveDate,
      event.effectiveMinute
    );

    const currentSumById = new Map(
      currentSchedule.activitySummaries.map((s) => [s.activityId, s])
    );
    const candidateSumById = new Map(
      candidateSchedule.activitySummaries.map((s) => [s.activityId, s])
    );
    const candidateShortfallById = new Map(
      candidateSchedule.shortfalls.map((s) => [s.activityId, s])
    );

    const goalAdjustments: GoalAdjustment[] = [];
    let flexibleMinutesTrimmed = 0;
    let minimumTargetShortfallMinutes = 0;
    let fixedTargetShortfallMinutes = 0;

    for (const origActivity of schedulerInput.activities) {
      if (origActivity.status !== "active") continue;

      const demand = getRemainingDemandInfo({
        activity: origActivity,
        weekStartDate,
        weekDates,
        effectiveDate: event.effectiveDate,
        progressByActivityId,
        priorMinutesByActivityId: priorByActivityId,
      });

      const beforeMins = currentSumById.get(origActivity.id)?.scheduledMinutes ?? 0;
      const candSum = candidateSumById.get(origActivity.id);
      const afterMins = candSum?.scheduledMinutes ?? 0;
      const progressForAct = progressByActivityId.get(origActivity.id);
      const priorForAct = priorByActivityId.get(origActivity.id);
      const baseCompletedFromProgress =
        (origActivity.target.period === "total" ? priorForAct?.minutes ?? 0 : 0) +
        (progressForAct?.completedMinutes ?? 0);
      const extraCompletedMins =
        origActivity.target.period === "daily"
          ? measureExtraCompletedFromEffectiveDate(
              candidateActivitySessions,
              origActivity,
              progressForAct,
              event.effectiveDate
            )
          : Math.max(0, (candSum?.completedMinutes ?? 0) - baseCompletedFromProgress);
      const effectiveTargetDemand = Math.max(
        0,
        demand.remainingTargetMinutes - extraCompletedMins
      );
      const effectiveMinDemand = Math.max(
        0,
        demand.remainingMinimumMinutes - extraCompletedMins
      );
      const afterForDemand =
        origActivity.target.period === "daily"
          ? measureDailyScheduledFromEffectiveDate(
              candidateActivitySessions,
              origActivity.id,
              event.effectiveDate
            )
          : afterMins;
      const candShortfall = candidateShortfallById.get(origActivity.id)?.shortfallMinutes ?? 0;
      const deltaMinutes = afterMins - beforeMins;

      const candidateActivity = spec.activities.find((a) => a.id === origActivity.id);
      const wasPaused = candidateActivity?.status === "paused";

      // Honest shortfalls & trims measured against the ORIGINAL activity targets
      const totalGapFromOriginal = Math.max(0, effectiveTargetDemand - afterForDemand);

      if (origActivity.target.mode === "fixed") {
        fixedTargetShortfallMinutes += Math.max(candShortfall, totalGapFromOriginal);
      } else if (origActivity.target.mode === "minimum") {
        const belowMin = Math.max(0, effectiveMinDemand - afterForDemand);
        minimumTargetShortfallMinutes += belowMin;
        const aboveMinTrim = Math.max(
          0,
          Math.min(
            effectiveTargetDemand - effectiveMinDemand,
            totalGapFromOriginal - belowMin
          )
        );
        flexibleMinutesTrimmed += aboveMinTrim;
      } else {
        // flexible
        flexibleMinutesTrimmed += Math.max(0, totalGapFromOriginal);
      }

      const deferredToNextWeekMinutes =
        spec.deferNonDeadlineFlex &&
        origActivity.target.mode !== "fixed" &&
        totalGapFromOriginal > 0
          ? Math.max(
              0,
              origActivity.target.mode === "minimum"
                ? Math.max(
                    0,
                    totalGapFromOriginal - Math.max(0, effectiveMinDemand - afterForDemand)
                  )
                : totalGapFromOriginal
            )
          : 0;

      const hitMinimum =
        origActivity.target.mode === "minimum"
          ? afterForDemand >= effectiveMinDemand
          : afterForDemand >= effectiveTargetDemand;

      if (deltaMinutes !== 0 || totalGapFromOriginal > 0) {
        const beforeUnits =
          origActivity.target.unit === "count"
            ? Number((beforeMins / origActivity.target.estimatedMinutesPerUnit).toFixed(2))
            : undefined;
        const afterUnits =
          origActivity.target.unit === "count"
            ? Number((afterMins / origActivity.target.estimatedMinutesPerUnit).toFixed(2))
            : undefined;

        let explanation: string;
        if (origActivity.target.mode === "fixed" && totalGapFromOriginal > 0) {
          explanation = `Fixed target is short by ${totalGapFromOriginal}m — not enough usable time remains.`;
        } else if (origActivity.target.mode === "minimum" && !hitMinimum) {
          const shortMin = Math.max(0, effectiveMinDemand - afterForDemand);
          explanation = `Minimum floor is short by ${shortMin}m — remaining capacity could not cover it.`;
        } else if (wasPaused && origActivity.target.mode === "flexible") {
          explanation = `Paused for this week (${totalGapFromOriginal}m ${deferredToNextWeekMinutes > 0 ? "deferred to next week" : "trimmed"}).`;
        } else if (deltaMinutes < 0) {
          explanation = `Reduced by ${Math.abs(deltaMinutes)}m to free room for higher-priority targets.`;
        } else if (deltaMinutes > 0) {
          explanation = `Adjusted by +${deltaMinutes}m after recalculating around the change.`;
        } else {
          explanation =
            totalGapFromOriginal > 0
              ? `${totalGapFromOriginal}m left unscheduled after this rescue.`
              : "Unchanged.";
        }

        goalAdjustments.push({
          activityId: origActivity.id,
          activityTitle: origActivity.title,
          targetMode: origActivity.target.mode,
          beforeMinutes: beforeMins,
          afterMinutes: afterMins,
          deltaMinutes,
          ...(beforeUnits !== undefined ? { beforeUnits } : {}),
          ...(afterUnits !== undefined ? { afterUnits } : {}),
          deferredToNextWeekMinutes,
          hitMinimum,
          explanation,
        });
      }
    }

    goalAdjustments.sort((a, b) =>
      a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0
    );

    // Unresolved shortfall reflects unscheduled scheduler shortfalls; never hide fixed/min shortfalls
    const unresolvedShortfallMinutes = Math.max(
      candidateSchedule.summary.totalShortfallMinutes,
      fixedTargetShortfallMinutes + minimumTargetShortfallMinutes
    );

    const candidatePostCutoffFreeMinutes = measureRemainingFreeMinutesFromCutoff(
      candidateSchedule.freeSlots,
      event.effectiveDate,
      event.effectiveMinute
    );

    const partialCost = {
      minutesAddedToRemainingWeek: Math.max(0, candidateRemainingMinutes - currentRemainingMinutes),
      freeTimeReducedMinutes: Math.max(
        0,
        currentPostCutoffFreeMinutes - candidatePostCutoffFreeMinutes
      ),
      restDayMinutesAdded: Math.max(0, candidateRestMinutes - currentRestMinutes),
      lateEveningMinutesAdded: Math.max(0, candidateLateMinutes - currentLateMinutes),
      flexibleMinutesTrimmed,
      minimumTargetShortfallMinutes,
      fixedTargetShortfallMinutes,
      unresolvedShortfallMinutes,
      goalAdjustments,
      fixedCommitmentsTouched: 0 as const,
    };

    const costScore = calculateCostScore(partialCost);
    const severity = classifySeverity(partialCost);

    // Matches data-model.md §3.7: feasible when no unresolved shortfall or protected-target miss remains.
    // Trimmed/deferred flexible goals remain transparently listed in flexibleMinutesTrimmed & goalAdjustments.
    const isFullyFeasible =
      unresolvedShortfallMinutes === 0 &&
      fixedTargetShortfallMinutes === 0 &&
      minimumTargetShortfallMinutes === 0;

    const option: RecoveryOption = {
      id: spec.id,
      label: spec.label,
      summary: isFullyFeasible
        ? `${spec.summary} Fits fully with zero shortfalls.`
        : `${spec.summary} ${
            fixedTargetShortfallMinutes > 0 || minimumTargetShortfallMinutes > 0
              ? "Partial recovery — protected targets still have shortfalls."
              : flexibleMinutesTrimmed > 0
              ? `Adjusts ${flexibleMinutesTrimmed}m of flexible work to stay within your real availability.`
              : `Leaves ${unresolvedShortfallMinutes}m unscheduled.`
          }`,
      strategy: spec.strategy,
      isFullyFeasible,
      recoveryCost: {
        ...partialCost,
        costScore,
        severity,
      },
      diff: computeScheduleDiff(currentSchedule, candidateSchedule),
      resultingSchedule: candidateSchedule,
    };

    const sig = buildOptionSignature(candidateSchedule, goalAdjustments);
    const existing = signatureMap.get(sig);
    if (!existing) {
      signatureMap.set(sig, option);
      candidateOptions.push(option);
    } else if (STRATEGY_PRIORITY[option.strategy] < STRATEGY_PRIORITY[existing.strategy]) {
      signatureMap.set(sig, option);
      const idx = candidateOptions.findIndex((o) => o.id === existing.id);
      if (idx >= 0) candidateOptions[idx] = option;
    }
  }

  // Deterministic ranking: (costScore asc, strategy asc, id asc)
  candidateOptions.sort((a, b) => {
    if (a.recoveryCost.costScore !== b.recoveryCost.costScore) {
      return a.recoveryCost.costScore - b.recoveryCost.costScore;
    }
    if (a.strategy !== b.strategy) {
      return a.strategy < b.strategy ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  // Ensure an explicit accept_shortfall option exists if every option still has unresolved shortfalls
  const hasFullyFeasibleOption = candidateOptions.some((o) => o.isFullyFeasible);
  if (candidateOptions.length > 0 && !hasFullyFeasibleOption) {
    const base =
      candidateOptions.find((o) => o.strategy === "shift_within_week") ?? candidateOptions[0];
    if (
      base.strategy !== "accept_shortfall" &&
      base.recoveryCost.unresolvedShortfallMinutes > 0 &&
      !candidateOptions.some((o) => o.strategy === "accept_shortfall")
    ) {
      const acceptOption: RecoveryOption = {
        ...base,
        id: `${event.id}:opt-accept-shortfall`,
        strategy: "accept_shortfall",
        label: "Accept shortfall without dropping goals silently",
        summary: `Even with adjustments, ${base.recoveryCost.unresolvedShortfallMinutes}m cannot fit before the week ends. Keep visible shortfalls and decide what to move to next week.`,
        recoveryCost: {
          ...base.recoveryCost,
          goalAdjustments: base.recoveryCost.goalAdjustments.map((g) => ({ ...g })),
        },
        diff: {
          addedSessions: base.diff.addedSessions.map((s) => ({
            ...s,
            timeRange: { ...s.timeRange },
          })),
          removedSessionIds: [...base.diff.removedSessionIds],
          movedSessions: base.diff.movedSessions.map((m) => ({
            ...m,
            fromRange: { ...m.fromRange },
            toRange: { ...m.toRange },
          })),
          shortenedSessions: base.diff.shortenedSessions.map((s) => ({ ...s })),
        },
      };
      candidateOptions.push(acceptOption);
    }
  }

  // Re-sort strictly by (costScore asc, strategy asc, id asc)
  candidateOptions.sort((a, b) => {
    if (a.recoveryCost.costScore !== b.recoveryCost.costScore) {
      return a.recoveryCost.costScore - b.recoveryCost.costScore;
    }
    if (a.strategy !== b.strategy) {
      return a.strategy < b.strategy ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  // Collect structured deadlines at risk against ORIGINAL targets (catches trimmed/paused flexible deadlines too)
  const deadlinesAtRisk: DeadlineRisk[] = [];
  for (const option of candidateOptions) {
    const candSumById = new Map(
      option.resultingSchedule.activitySummaries.map((s) => [s.activityId, s])
    );
    const candActs = getActivitySessions(option.resultingSchedule);
    for (const act of schedulerInput.activities) {
      if (act.status !== "active" || !act.isDeadlineBased || !act.dueDate) continue;
      if (act.dueDate > weekEndDate) continue;
      const demand = getRemainingDemandInfo({
        activity: act,
        weekStartDate,
        weekDates,
        effectiveDate: event.effectiveDate,
        progressByActivityId,
        priorMinutesByActivityId: priorByActivityId,
      });
      const scheduledMins =
        act.target.period === "daily"
          ? measureDailyScheduledFromEffectiveDate(candActs, act.id, event.effectiveDate)
          : candSumById.get(act.id)?.scheduledMinutes ?? 0;
      const progressForAct = progressByActivityId.get(act.id);
      const priorForAct = priorByActivityId.get(act.id);
      const baseCompletedFromProgress =
        (act.target.period === "total" ? priorForAct?.minutes ?? 0 : 0) +
        (progressForAct?.completedMinutes ?? 0);
      const extraCompletedMins =
        act.target.period === "daily"
          ? measureExtraCompletedFromEffectiveDate(
              candActs,
              act,
              progressForAct,
              event.effectiveDate
            )
          : Math.max(0, (candSumById.get(act.id)?.completedMinutes ?? 0) - baseCompletedFromProgress);
      const gap = Math.max(0, demand.remainingTargetMinutes - extraCompletedMins - scheduledMins);
      if (gap > 0) {
        deadlinesAtRisk.push({
          optionId: option.id,
          activityId: act.id,
          activityTitle: act.title,
          dueDate: act.dueDate,
          shortfallMinutes: gap,
          targetMode: act.target.mode,
        });
      }
    }
  }

  deadlinesAtRisk.sort((a, b) => {
    if (a.optionId !== b.optionId) return a.optionId < b.optionId ? -1 : 1;
    if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
    return a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0;
  });

  const recommended = candidateOptions[0] ?? null;
  const recommendationReason = recommended
    ? recommended.isFullyFeasible
      ? `Recommended "${recommended.label}" because it fits every remaining goal with the lowest recovery cost (${recommended.recoveryCost.costScore}).`
      : `Recommended "${recommended.label}" as the gentlest partial recovery (cost ${recommended.recoveryCost.costScore}, ${recommended.recoveryCost.severity} impact): it protects fixed commitments and minimizes shortfall (${recommended.recoveryCost.unresolvedShortfallMinutes}m unresolved, ${recommended.recoveryCost.flexibleMinutesTrimmed}m flexible trimmed).`
    : "No valid recovery options could be generated for the current week constraints.";

  // Deduplicate warnings cleanly
  const seenWarn = new Set<string>();
  const warnings: ValidationIssue[] = [];
  for (const w of collectedWarnings) {
    const k = `${w.code}::${w.field}::${w.message}`;
    if (!seenWarn.has(k)) {
      seenWarn.add(k);
      warnings.push(w);
    }
  }

  const updatedEvent: WeekRescueEvent = {
    ...event,
    options: candidateOptions,
  };

  return {
    ok: true,
    event: updatedEvent,
    recommendedOptionId: recommended ? recommended.id : null,
    recommendationReason,
    deadlinesAtRisk,
    hasFullyFeasibleOption,
    warnings,
  };
}
