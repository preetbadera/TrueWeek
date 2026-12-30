/**
 * TrueWeek Scheduling Engine — Core Balanced Weekly Activity Scheduler
 *
 * Pure, deterministic, non-mutating implementation of Step 3 from
 * `docs/architecture/data-model.md`.
 *
 * Algorithm (3-pass balanced allocation):
 * - Pass 1: Locked foundation (`FixedCommitment` + clamped buffers + `ProtectedBreak`)
 *   via `computeWeekAvailability()`. Never moved or modified.
 * - Pass 2: Protected floors (`fixed` full remaining target + `minimum` floors)
 *   placed in round-robin session chunks using the documented balanced score.
 * - Pass 3: Stretch & flexible targets (`minimum` above floor + `flexible`)
 *   placed in round-robin session chunks with soft time-of-day & rest-day preferences.
 *
 * Out of scope for Step 3:
 * - Week Rescue recovery options & recovery cost scoring
 * - Undo / Re-apply history restoration
 * - ConstraintsFingerprint hashing (left as "" placeholder for a later step)
 */

import type {
  Activity,
  ActivityCategory,
  ActivityProgress,
  ActivityScheduledSession,
  ActivityTarget,
  ActivityWeeklySummary,
  DailyProgressEntry,
  DayOfWeek,
  EntityId,
  FreeSlot,
  IsoDate,
  IsoTimestamp,
  LockedCommitmentSession,
  MinuteOfDay,
  PriorProgressTotals,
  ScheduledSession,
  SchedulerInput,
  SchedulingCutoff,
  ShortfallItem,
  ShortfallReason,
  TargetMode,
  TemporaryBlockedInterval,
  TimeOfDayPreference,
  TimeRange,
  ValidationIssue,
  ValidationResult,
  WeeklySchedule,
} from "./types";
import {
  computeWeekAvailability,
  getRequiredGapAfterCommitment,
  getRequiredGapBeforeCommitment,
  subtractTimeRanges,
  type DayAvailability,
} from "./availability";
import {
  getDayOfWeek,
  validateSchedulerInput,
} from "./validate";

// ---------------------------------------------------------------------------
// Public Input & Output Types
// ---------------------------------------------------------------------------

export interface ScheduleWeekInput extends SchedulerInput {
  /** Optional schedule identifier (defaults to `sched:${weekStartDate}`). */
  scheduleId?: EntityId;
  /** Optional schedule version number (defaults to 1). */
  version?: number;
  /** Optional UTC ISO audit timestamp (defaults to `availability.updatedAt` for determinism). */
  generatedAt?: IsoTimestamp;
  /** Origin action for this generated schedule (defaults to "initial_plan"). */
  generatedBy?: WeeklySchedule["generatedBy"];
  /**
   * Optional existing activity sessions to preserve across Week Rescue or
   * post-rescue recalculation. Preserved sessions are cloned into the result,
   * block their time ranges from new placements, and are reconciled against
   * `ActivityProgress.completedByDate` so completed work is never double-counted.
   */
  preservedSessions?: ActivityScheduledSession[];
}

export type ScheduleWeekResult =
  | {
      ok: true;
      schedule: WeeklySchedule;
      warnings: ValidationIssue[];
    }
  | {
      ok: false;
      validation: ValidationResult;
    };

export interface PlacementScoreBreakdown {
  deadlinePressure: number;
  priorityWeight: number;
  fairnessBoost: number;
  modeBonus: number;
  progressRatio: number;
  placementScore: number;
}

// ---------------------------------------------------------------------------
// Pure Helpers (Exported for Reuse in Future Steps)
// ---------------------------------------------------------------------------

/** Reads the relevant completed value from a DailyProgressEntry object. */
export function getDailyCompletedValue(
  entry: DailyProgressEntry | undefined,
  target: ActivityTarget
): number {
  if (!entry) return 0;
  return target.unit === "minutes" ? entry.completedMinutes : entry.completedUnits;
}

/**
 * Converts a target value or remaining count/minutes into whole minutes (>= 0).
 * Guards against binary floating-point overshoot (e.g. (0.7 - 0.1) * 10 = 6.000000000000001 -> 6)
 * while still rounding true fractional minutes up (e.g. 2.5 * 45 = 112.5 -> 113).
 */
export function toTargetMinutes(value: number, target: ActivityTarget): number {
  if (value <= 0) return 0;
  if (target.unit === "minutes") return Math.ceil(value);
  const raw = value * target.estimatedMinutesPerUnit;
  const nearestInt = Math.round(raw);
  if (Math.abs(raw - nearestInt) < 1e-9) return nearestInt;
  return Math.ceil(raw);
}

/** Exact UTC calendar day difference (inclusive when b >= a). */
function daysBetweenInclusive(startDate: IsoDate, endDate: IsoDate): number {
  if (endDate < startDate) return 0;
  const [y1, m1, d1] = startDate.split("-").map(Number);
  const [y2, m2, d2] = endDate.split("-").map(Number);
  const dt1 = new Date(0);
  dt1.setUTCFullYear(y1, m1 - 1, d1);
  dt1.setUTCHours(0, 0, 0, 0);
  const dt2 = new Date(0);
  dt2.setUTCFullYear(y2, m2 - 1, d2);
  dt2.setUTCHours(0, 0, 0, 0);
  return Math.floor((dt2.getTime() - dt1.getTime()) / 86_400_000) + 1;
}

/**
 * Computes the documented balanced placement score (`data-model.md` §3.6).
 * Higher score places the next chunk earlier inside a round-robin pass.
 */
export function calculatePlacementScore(params: {
  activity: Activity;
  effectiveDate: IsoDate;
  weekEndDate: IsoDate;
  remainingMinutes: number;
  targetMinutes: number;
  completedMinutes: number;
  alreadyPlacedMinutes: number;
}): PlacementScoreBreakdown {
  const {
    activity,
    effectiveDate,
    weekEndDate,
    remainingMinutes,
    targetMinutes,
    completedMinutes,
    alreadyPlacedMinutes,
  } = params;

  const dueDateOrWeekEnd = activity.dueDate ?? weekEndDate;
  const remainingDays = Math.max(1, daysBetweenInclusive(effectiveDate, dueDateOrWeekEnd));

  const deadlinePressure = Math.min(
    100,
    Math.round(remainingMinutes / remainingDays / 1.2)
  );
  const priorityWeight = (6 - activity.priority) * 8;
  const progressRatio =
    targetMinutes > 0
      ? Math.min(1, (completedMinutes + alreadyPlacedMinutes) / targetMinutes)
      : 1;
  const fairnessBoost = Math.round((1 - progressRatio) * 30);
  const modeBonus =
    activity.target.mode === "fixed"
      ? 20
      : activity.target.mode === "minimum"
      ? 10
      : 0;

  return {
    deadlinePressure,
    priorityWeight,
    fairnessBoost,
    modeBonus,
    progressRatio,
    placementScore: deadlinePressure + priorityWeight + fairnessBoost + modeBonus,
  };
}

// ---------------------------------------------------------------------------
// Internal Demand & Day State Models
// ---------------------------------------------------------------------------

interface DemandUnit {
  key: string;
  activity: Activity;
  /** Non-null for `period: "daily"` demands (locked to one calendar date). */
  onlyDate: IsoDate | null;
  /** Allowed local dates in the current week for placement. */
  allowedDates: IsoDate[];
  /** Total remaining minutes requested for this demand inside this week. */
  requestedMinutes: number;
  /** Remaining protected floor (`fixed` full remaining or `minimum` floor). */
  floorRemaining: number;
  /** Remaining stretch/flexible effort above the floor. */
  stretchRemaining: number;
  /** True if this demand is already past its deadline relative to effectiveDate. */
  isOverdue: boolean;
  /** Full target in minutes (used for progressRatio fairness). */
  targetMinutes: number;
  /** Full minimum in minutes (if mode === "minimum"). */
  minimumMinutes?: number;
  /** Completed minutes already credited against this target. */
  completedMinutes: number;
  /** Minutes placed by this scheduler run for this demand. */
  placedMinutes: number;
}

interface DayState {
  day: DayAvailability;
  initialFreeSlots: TimeRange[];
  commitments: LockedCommitmentSession[];
  placedSessions: ActivityScheduledSession[];
  usedActivityMinutes: number;
  maxActivityMinutes?: number;
}

interface CandidatePlacement {
  date: IsoDate;
  dayOfWeek: DayOfWeek;
  timeRange: TimeRange;
  durationMinutes: number;
  restDayPenalty: number;
  timePrefPenalty: number;
  sameActivityCountOnDay: number;
  dayUsedMinutes: number;
}

const MODE_RANK: Record<TargetMode, number> = {
  fixed: 0,
  minimum: 1,
  flexible: 2,
};

const ALL_DAYS: DayOfWeek[] = [0, 1, 2, 3, 4, 5, 6];

function getTimeOfDayPenalty(startMinute: MinuteOfDay, pref: TimeOfDayPreference): number {
  if (pref === "any") return 0;
  if (pref === "morning") {
    if (startMinute < 720) return 0;
    return startMinute < 1020 ? 1 : 2;
  }
  if (pref === "afternoon") {
    if (startMinute >= 720 && startMinute < 1020) return 0;
    return 1;
  }
  // evening
  if (startMinute >= 1020) return 0;
  return startMinute >= 720 ? 1 : 2;
}

function compareScheduledSessions(a: ScheduledSession, b: ScheduledSession): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.timeRange.startMinute !== b.timeRange.startMinute) {
    return a.timeRange.startMinute - b.timeRange.startMinute;
  }
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

function deduplicateWarnings(warnings: ValidationIssue[]): ValidationIssue[] {
  const seen = new Set<string>();
  const result: ValidationIssue[] = [];
  for (const w of warnings) {
    const key = `${w.code}::${w.field}::${w.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(w);
    }
  }
  return result;
}

/**
 * Computes candidate non-overlapping intervals inside a day's freeSlots after
 * enforcing:
 * - defaultBreakMinutes between consecutive activity sessions
 * - non-stacking gap before/after confirmed fixed commitments
 *   (`max(buffer, defaultBreakMinutes)`, never summed)
 * - optional activity dueMinute on dueDate
 */
function getPlaceableIntervalsOnDay(
  state: DayState,
  activity: Activity,
  defaultBreakMinutes: number
): TimeRange[] {
  const safeBreak = Math.max(0, defaultBreakMinutes);
  const blockers: TimeRange[] = [];

  // Existing placed activity sessions + defaultBreakMinutes gap on both sides
  for (const s of state.placedSessions) {
    blockers.push({
      startMinute: Math.max(0, s.timeRange.startMinute - safeBreak),
      endMinute: Math.min(1440, s.timeRange.endMinute + safeBreak),
    });
  }

  // Non-stacking rule against confirmed fixed commitments:
  // If defaultBreakMinutes > commitment.buffer, carve out the extra margin only.
  for (const c of state.commitments) {
    const gapBefore = getRequiredGapBeforeCommitment(c.bufferBeforeMinutes, safeBreak);
    const gapAfter = getRequiredGapAfterCommitment(c.bufferAfterMinutes, safeBreak);
    blockers.push({
      startMinute: Math.max(0, c.timeRange.startMinute - gapBefore),
      endMinute: Math.min(1440, c.timeRange.endMinute + gapAfter),
    });
  }

  let open = subtractTimeRanges(state.initialFreeSlots, blockers);

  // Respect same-day deadline minute (never schedule past dueMinute)
  if (activity.dueDate === state.day.date && activity.dueMinute !== undefined) {
    const cutoff = activity.dueMinute;
    open = open
      .map((r) => ({ startMinute: r.startMinute, endMinute: Math.min(r.endMinute, cutoff) }))
      .filter((r) => r.endMinute > r.startMinute);
  }

  return open;
}

const ACTIVITY_START_ALIGNMENT_MINUTES = 15;

function roundUpToAlignment(minute: MinuteOfDay): MinuteOfDay {
  return (
    Math.ceil(minute / ACTIVITY_START_ALIGNMENT_MINUTES) *
    ACTIVITY_START_ALIGNMENT_MINUTES
  );
}

function findBestPlacementForDemand(params: {
  demand: DemandUnit;
  maxChunkMinutes: number;
  dayStatesByDate: ReadonlyMap<IsoDate, DayState>;
  defaultBreakMinutes: number;
  remainingWeeklyCap: number;
}): CandidatePlacement | null {
  const {
    demand,
    maxChunkMinutes,
    dayStatesByDate,
    defaultBreakMinutes,
    remainingWeeklyCap,
  } = params;

  if (maxChunkMinutes <= 0 || remainingWeeklyCap <= 0) return null;

  const { activity } = demand;
  const { minSessionMinutes, maxSessionMinutes, canSplit, preferredTimeOfDay, avoidRestDays } =
    activity.preferences;

  // Never split an unsplittable activity across multiple sessions (including across passes)
  if (!canSplit && demand.placedMinutes > 0) return null;

  const candidates: CandidatePlacement[] = [];

  for (const date of demand.allowedDates) {
    const state = dayStatesByDate.get(date);
    if (!state) continue;

    const remainingDayCap =
      state.maxActivityMinutes !== undefined
        ? Math.max(0, state.maxActivityMinutes - state.usedActivityMinutes)
        : Number.POSITIVE_INFINITY;
    const capLimit = Math.min(remainingDayCap, remainingWeeklyCap);
    if (capLimit <= 0) continue;

    const openIntervals = getPlaceableIntervalsOnDay(state, activity, defaultBreakMinutes);
    const sameActivityCountOnDay = state.placedSessions.filter(
      (s) => s.sourceId === activity.id
    ).length;

    for (const slot of openIntervals) {
      // Always align newly generated flexible activity starts forward to 15-minute
      // boundaries without ever pushing past slot.endMinute or violating constraints.
      const alignedSlotStart = roundUpToAlignment(slot.startMinute);
      if (alignedSlotStart >= slot.endMinute) continue;
      const slotLength = slot.endMinute - alignedSlotStart;
      let duration: number;

      if (!canSplit) {
        // Must fit the entire demand chunk intact inside one session
        const requiredIntact = maxChunkMinutes;
        if (requiredIntact > slotLength || requiredIntact > capLimit) continue;
        if (requiredIntact > maxSessionMinutes) continue;
        duration = requiredIntact;
      } else {
        duration = Math.min(slotLength, maxChunkMinutes, maxSessionMinutes, capLimit);
        // Refuse useless fragments shorter than minSessionMinutes unless finishing a smaller tail
        const isFinalTail = maxChunkMinutes < minSessionMinutes;
        if (duration < minSessionMinutes && !(isFinalTail && duration === maxChunkMinutes)) {
          continue;
        }
      }

      if (duration <= 0) continue;

      // Prefer placing within the student's preferred time-of-day window inside a long slot
      let startMinute = alignedSlotStart;
      if (preferredTimeOfDay === "afternoon" && alignedSlotStart < 720 && slot.endMinute >= 720 + duration) {
        startMinute = 720;
      } else if (preferredTimeOfDay === "evening" && alignedSlotStart < 1020 && slot.endMinute >= 1020 + duration) {
        startMinute = 1020;
      }

      candidates.push({
        date,
        dayOfWeek: state.day.dayOfWeek,
        timeRange: { startMinute, endMinute: startMinute + duration },
        durationMinutes: duration,
        restDayPenalty: avoidRestDays && state.day.isRestDay ? 1 : 0,
        timePrefPenalty: getTimeOfDayPenalty(startMinute, preferredTimeOfDay),
        sameActivityCountOnDay,
        dayUsedMinutes: state.usedActivityMinutes,
      });
    }
  }

  if (candidates.length === 0) return null;

  // Deterministic placement order:
  // 1. Respect avoidRestDays (fallback to rest day only when needed)
  // 2. Spread multi-day goals evenly instead of stacking on one day
  // 3. Soft preferredTimeOfDay match
  // 4. Lighter days first, then earliest date & minute
  candidates.sort((a, b) => {
    if (a.restDayPenalty !== b.restDayPenalty) return a.restDayPenalty - b.restDayPenalty;
    if (demand.onlyDate === null && a.sameActivityCountOnDay !== b.sameActivityCountOnDay) {
      return a.sameActivityCountOnDay - b.sameActivityCountOnDay;
    }
    if (a.timePrefPenalty !== b.timePrefPenalty) return a.timePrefPenalty - b.timePrefPenalty;
    if (a.dayUsedMinutes !== b.dayUsedMinutes) return a.dayUsedMinutes - b.dayUsedMinutes;
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.timeRange.startMinute - b.timeRange.startMinute;
  });

  return candidates[0];
}

/**
 * Selects activity sessions from a prior `WeeklySchedule` that must be preserved
 * across a recovery or post-rescue recalculation:
 * - Always preserves historical statuses (`completed`, `missed`, `cancelled_by_student`).
 * - Always preserves sessions strictly before or crossing `(effectiveDate, effectiveMinute)`.
 * - When `preserveUnaffectedFuture` is true, also preserves future `scheduled`
 *   sessions that remain valid inside usable windows, do not collide with any
 *   locked/blocked interval, respect activity due dates, and fit within the
 *   candidate `activities` target budgets (never mutating caller inputs).
 */
export function selectPreservedSessions(params: {
  previousSchedule: WeeklySchedule;
  weekStartDate: IsoDate;
  availability: SchedulerInput["availability"];
  fixedCommitments: SchedulerInput["fixedCommitments"];
  activities: readonly Activity[];
  progress?: readonly ActivityProgress[];
  priorProgressTotals?: readonly PriorProgressTotals[];
  cutoff?: SchedulingCutoff;
  temporaryBlockedIntervals?: TemporaryBlockedInterval[];
  preserveUnaffectedFuture?: boolean;
}): ActivityScheduledSession[] {
  const {
    previousSchedule,
    weekStartDate,
    availability,
    fixedCommitments,
    activities,
    progress,
    priorProgressTotals,
    cutoff,
    temporaryBlockedIntervals,
    preserveUnaffectedFuture = false,
  } = params;

  const priorActs = previousSchedule.sessions
    .filter(
      (s): s is ActivityScheduledSession =>
        s.sourceType === "activity" && s.weekStartDate === weekStartDate
    )
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.timeRange.startMinute !== b.timeRange.startMinute) {
        return a.timeRange.startMinute - b.timeRange.startMinute;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  if (priorActs.length === 0) return [];

  const isHistoricalOrCrossing = (s: ActivityScheduledSession): boolean => {
    if (
      s.status === "completed" ||
      s.status === "missed" ||
      s.status === "cancelled_by_student"
    ) {
      return true;
    }
    if (!cutoff) return false;
    if (s.date < cutoff.effectiveDate) return true;
    if (s.date === cutoff.effectiveDate && s.timeRange.startMinute < cutoff.effectiveMinute) {
      return true;
    }
    return false;
  };

  const kept: ActivityScheduledSession[] = [];
  const seenIds = new Set<EntityId>();
  const futureCandidates: ActivityScheduledSession[] = [];

  for (const s of priorActs) {
    if (seenIds.has(s.id)) continue;
    if (isHistoricalOrCrossing(s)) {
      kept.push({ ...s, timeRange: { ...s.timeRange } });
      seenIds.add(s.id);
    } else if (preserveUnaffectedFuture && s.status === "scheduled") {
      futureCandidates.push(s);
    }
  }

  if (!preserveUnaffectedFuture || futureCandidates.length === 0) {
    return kept;
  }

  // Compute post-cutoff open windows (ignoring cutoff only for availability validation check)
  const avail = computeWeekAvailability({
    weekStartDate,
    availability,
    fixedCommitments,
    cutoff,
    temporaryBlockedIntervals,
  });
  if (!avail.ok) return kept;

  const dayMap = new Map(avail.days.map((d) => [d.date, d]));
  const activityById = new Map(
    activities.filter((a) => a.status === "active").map((a) => [a.id, a])
  );
  const progressByActivityId = new Map<EntityId, ActivityProgress>();
  for (const p of progress ?? []) {
    if (p.weekStartDate === weekStartDate) progressByActivityId.set(p.activityId, p);
  }
  const priorByActivityId = new Map<EntityId, PriorProgressTotals>();
  for (const p of priorProgressTotals ?? []) {
    priorByActivityId.set(p.activityId, p);
  }

  // Track already-kept active minutes (reconciled with completedByDate) so
  // future preserved sessions never push an activity over its strategy budget.
  const keptScheduledByAct = new Map<EntityId, number>();
  const keptScheduledByActDay = new Map<string, number>();
  const keptCompletedByActDay = new Map<string, number>();
  const occupiedByDate = new Map<IsoDate, TimeRange[]>();

  const addOccupied = (date: IsoDate, range: TimeRange) => {
    const list = occupiedByDate.get(date) ?? [];
    list.push({ ...range });
    occupiedByDate.set(date, list);
  };

  for (const s of kept) {
    if (s.status === "scheduled") {
      keptScheduledByAct.set(s.sourceId, (keptScheduledByAct.get(s.sourceId) ?? 0) + s.durationMinutes);
      const dk = `${s.sourceId}::${s.date}`;
      keptScheduledByActDay.set(dk, (keptScheduledByActDay.get(dk) ?? 0) + s.durationMinutes);
      addOccupied(s.date, s.timeRange);
    } else if (s.status === "completed") {
      const dk = `${s.sourceId}::${s.date}`;
      keptCompletedByActDay.set(dk, (keptCompletedByActDay.get(dk) ?? 0) + s.durationMinutes);
      addOccupied(s.date, s.timeRange);
    }
  }

  const weekEndDate = avail.days[6].date;
  const effectiveDate = cutoff?.effectiveDate ?? weekStartDate;
  const safeBreak = Math.max(0, availability.defaultBreakMinutes);

  const getCandidateBudgetRemaining = (s: ActivityScheduledSession, act: Activity): number => {
    const t = act.target;
    const prog = progressByActivityId.get(act.id);

    if (t.period === "daily") {
      const activeDaySet = new Set<DayOfWeek>(t.activeDays ?? ALL_DAYS);
      if (!activeDaySet.has(s.dayOfWeek)) return 0;
      const doneRaw = getDailyCompletedValue(prog?.completedByDate[s.date], t);
      const doneMins = toTargetMinutes(doneRaw, t);
      const targetMins = toTargetMinutes(t.targetValue, t);
      const dk = `${act.id}::${s.date}`;
      const extraComp = Math.max(0, (keptCompletedByActDay.get(dk) ?? 0) - doneMins);
      const alreadySched = keptScheduledByActDay.get(dk) ?? 0;
      return Math.max(0, targetMins - doneMins - extraComp - alreadySched);
    }

    let extraCompletedWeek = 0;
    for (const d of avail.days) {
      const dk = `${act.id}::${d.date}`;
      const compSess = keptCompletedByActDay.get(dk) ?? 0;
      if (compSess <= 0) continue;
      const doneRaw = getDailyCompletedValue(prog?.completedByDate[d.date], t);
      const doneMins = toTargetMinutes(doneRaw, t);
      extraCompletedWeek += Math.max(0, compSess - doneMins);
    }

    if (t.period === "weekly") {
      const doneRaw = prog
        ? t.unit === "minutes"
          ? prog.completedMinutes
          : prog.completedUnits
        : 0;
      const rem = toTargetMinutes(Math.max(0, t.targetValue - doneRaw), t);
      return Math.max(0, rem - extraCompletedWeek - (keptScheduledByAct.get(act.id) ?? 0));
    }

    // period === "total"
    const prior = priorByActivityId.get(act.id);
    const priorRaw = prior
      ? t.unit === "minutes"
        ? prior.priorCompletedMinutes
        : prior.priorCompletedUnits
      : 0;
    const weekRaw = prog
      ? t.unit === "minutes"
        ? prog.completedMinutes
        : prog.completedUnits
      : 0;
    let rem = toTargetMinutes(Math.max(0, t.targetValue - (priorRaw + weekRaw)), t);
    if (act.dueDate !== undefined && act.dueDate >= effectiveDate && act.dueDate > weekEndDate) {
      const anchor = effectiveDate > weekStartDate ? effectiveDate : weekStartDate;
      const weeksRemaining = Math.max(1, Math.ceil(daysBetweenInclusive(anchor, act.dueDate) / 7));
      rem = Math.ceil(rem / weeksRemaining);
    }
    return Math.max(0, rem - extraCompletedWeek - (keptScheduledByAct.get(act.id) ?? 0));
  };

  for (const s of futureCandidates) {
    const act = activityById.get(s.sourceId);
    if (!act) continue;
    if (s.date < act.startDate) continue;
    if (act.dueDate !== undefined && s.date > act.dueDate) continue;
    if (act.dueDate === s.date && act.dueMinute !== undefined && s.timeRange.endMinute > act.dueMinute) {
      continue;
    }

    const day = dayMap.get(s.date);
    if (!day) continue;

    // Must fit completely inside an open post-cutoff slot (not overlapping blockedWindow/commitments/breaks)
    const fitsFreeSlot = day.freeSlots.some(
      (slot) =>
        slot.timeRange.startMinute <= s.timeRange.startMinute &&
        slot.timeRange.endMinute >= s.timeRange.endMinute
    );
    if (!fitsFreeSlot) continue;

    // Must respect non-stacking gap before/after fixed commitments
    const hitsCommitmentGap = day.lockedSessions.some((locked) => {
      if (locked.sourceType !== "fixed_commitment") return false;
      const gapBefore = getRequiredGapBeforeCommitment(locked.bufferBeforeMinutes, safeBreak);
      const gapAfter = getRequiredGapAfterCommitment(locked.bufferAfterMinutes, safeBreak);
      const blkStart = Math.max(0, locked.timeRange.startMinute - gapBefore);
      const blkEnd = Math.min(1440, locked.timeRange.endMinute + gapAfter);
      return s.timeRange.startMinute < blkEnd && s.timeRange.endMinute > blkStart;
    });
    if (hitsCommitmentGap) continue;

    // Must not overlap (with defaultBreakMinutes) any already-kept session
    const dayOcc = occupiedByDate.get(s.date) ?? [];
    const hitsOccupied = dayOcc.some((occ) => {
      const blkStart = Math.max(0, occ.startMinute - safeBreak);
      const blkEnd = Math.min(1440, occ.endMinute + safeBreak);
      return s.timeRange.startMinute < blkEnd && s.timeRange.endMinute > blkStart;
    });
    if (hitsOccupied) continue;

    // Must fit within this activity's remaining demand budget under candidate strategy
    const budgetRemaining = getCandidateBudgetRemaining(s, act);
    if (s.durationMinutes > budgetRemaining) continue;

    kept.push({ ...s, timeRange: { ...s.timeRange } });
    seenIds.add(s.id);
    keptScheduledByAct.set(s.sourceId, (keptScheduledByAct.get(s.sourceId) ?? 0) + s.durationMinutes);
    const dk = `${s.sourceId}::${s.date}`;
    keptScheduledByActDay.set(dk, (keptScheduledByActDay.get(dk) ?? 0) + s.durationMinutes);
    addOccupied(s.date, s.timeRange);
  }

  return kept.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.timeRange.startMinute !== b.timeRange.startMinute) {
      return a.timeRange.startMinute - b.timeRange.startMinute;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

// ---------------------------------------------------------------------------
// Demand Builder
// ---------------------------------------------------------------------------

function buildDemandUnits(params: {
  weekStartDate: IsoDate;
  weekDates: IsoDate[];
  effectiveDate: IsoDate;
  activities: readonly Activity[];
  progressByActivityId: ReadonlyMap<EntityId, ActivityProgress>;
  priorByActivityId: ReadonlyMap<EntityId, PriorProgressTotals>;
  preservedScheduledByActDay: ReadonlyMap<string, number>;
  preservedCompletedByActDay: ReadonlyMap<string, number>;
  preservedScheduledByAct: ReadonlyMap<EntityId, number>;
}): {
  demands: DemandUnit[];
  summaryMetaByActivityId: Map<
    EntityId,
    {
      activity: Activity;
      targetMinutes: number;
      minimumMinutes?: number;
      completedMinutes: number;
      requestedMinutes: number;
    }
  >;
} {
  const {
    weekStartDate,
    weekDates,
    effectiveDate,
    activities,
    progressByActivityId,
    priorByActivityId,
    preservedScheduledByActDay,
    preservedCompletedByActDay,
    preservedScheduledByAct,
  } = params;
  const weekEndDate = weekDates[6];
  const demands: DemandUnit[] = [];
  const summaryMetaByActivityId = new Map<
    EntityId,
    {
      activity: Activity;
      targetMinutes: number;
      minimumMinutes?: number;
      completedMinutes: number;
      requestedMinutes: number;
    }
  >();

  for (const activity of activities) {
    if (activity.status !== "active") continue;
    if (activity.startDate > weekEndDate) continue;

    const target = activity.target;
    const progress = progressByActivityId.get(activity.id);
    const prior = priorByActivityId.get(activity.id);

    const eligibleWeekDates = weekDates.filter((d) => {
      if (d < activity.startDate) return false;
      if (activity.dueDate !== undefined && d > activity.dueDate) return false;
      if (d < effectiveDate) return false;
      return true;
    });

    // Reconcile preserved completed sessions against completedByDate so we never
    // double-count work that is already recorded in ActivityProgress.
    let extraCompletedMinutesForWeek = 0;
    for (const d of weekDates) {
      const compSessMins = preservedCompletedByActDay.get(`${activity.id}::${d}`) ?? 0;
      if (compSessMins <= 0) continue;
      const doneRaw = getDailyCompletedValue(progress?.completedByDate[d], target);
      const doneMins = toTargetMinutes(doneRaw, target);
      extraCompletedMinutesForWeek += Math.max(0, compSessMins - doneMins);
    }

    if (target.period === "daily") {
      const activeDaySet = new Set<DayOfWeek>(target.activeDays ?? ALL_DAYS);
      const scheduledDaysInWeek = weekDates.filter((d) => {
        if (!activeDaySet.has(getDayOfWeek(d))) return false;
        if (d < activity.startDate) return false;
        if (activity.dueDate !== undefined && d > activity.dueDate) return false;
        return true;
      });

      const targetPerDayMins = toTargetMinutes(target.targetValue, target);
      const minPerDayMins =
        target.mode === "minimum" ? toTargetMinutes(target.minimumValue, target) : undefined;

      let totalTargetMinutes = 0;
      let totalMinMinutes = 0;
      let totalRequestedMinutes = 0;

      for (const d of scheduledDaysInWeek) {
        totalTargetMinutes += targetPerDayMins;
        if (minPerDayMins !== undefined) totalMinMinutes += minPerDayMins;

        const completedRaw = getDailyCompletedValue(progress?.completedByDate[d], target);
        const completedFromProgressMins = toTargetMinutes(completedRaw, target);
        const dk = `${activity.id}::${d}`;
        const preservedComp = preservedCompletedByActDay.get(dk) ?? 0;
        const extraCompForDay = Math.max(0, preservedComp - completedFromProgressMins);
        const preservedSchedForDay = preservedScheduledByActDay.get(dk) ?? 0;

        const completedMins = Math.min(
          targetPerDayMins,
          completedFromProgressMins + extraCompForDay
        );

        // Past days (before effectiveDate) are never silently doubled onto tomorrow,
        // though preserved scheduled sessions stay represented in requested/scheduled totals.
        if (d < effectiveDate) {
          totalRequestedMinutes += preservedSchedForDay;
          continue;
        }

        const baseRemainingTarget = toTargetMinutes(
          Math.max(0, target.targetValue - completedRaw),
          target
        );
        const remainingTargetAfterCompleted = Math.max(0, baseRemainingTarget - extraCompForDay);
        const remainingToSchedule = Math.max(
          0,
          remainingTargetAfterCompleted - preservedSchedForDay
        );
        totalRequestedMinutes += remainingTargetAfterCompleted;

        const baseRemainingMin =
          target.mode === "minimum"
            ? toTargetMinutes(Math.max(0, target.minimumValue - completedRaw), target)
            : 0;
        const remainingMinAfterCompleted = Math.max(0, baseRemainingMin - extraCompForDay);
        const remainingMinToSchedule = Math.max(
          0,
          remainingMinAfterCompleted - preservedSchedForDay
        );

        if (remainingToSchedule <= 0) continue;

        const floorRemaining =
          target.mode === "fixed" ? remainingToSchedule : remainingMinToSchedule;
        const stretchRemaining = Math.max(0, remainingToSchedule - floorRemaining);

        demands.push({
          key: `${activity.id}::${d}`,
          activity,
          onlyDate: d,
          allowedDates: [d],
          requestedMinutes: remainingTargetAfterCompleted,
          floorRemaining,
          stretchRemaining,
          isOverdue: false,
          targetMinutes: targetPerDayMins,
          minimumMinutes: minPerDayMins,
          completedMinutes: completedMins,
          placedMinutes: preservedSchedForDay,
        });
      }

      summaryMetaByActivityId.set(activity.id, {
        activity,
        targetMinutes: totalTargetMinutes,
        minimumMinutes: target.mode === "minimum" ? totalMinMinutes : undefined,
        completedMinutes:
          (progress ? progress.completedMinutes : 0) + extraCompletedMinutesForWeek,
        requestedMinutes: totalRequestedMinutes,
      });
      continue;
    }

    if (target.period === "weekly") {
      const targetMinutes = toTargetMinutes(target.targetValue, target);
      const minimumMinutes =
        target.mode === "minimum" ? toTargetMinutes(target.minimumValue, target) : undefined;
      const completedRaw = progress
        ? target.unit === "minutes"
          ? progress.completedMinutes
          : progress.completedUnits
        : 0;
      const completedMinutes =
        (progress ? progress.completedMinutes : 0) + extraCompletedMinutesForWeek;

      const baseRemainingTarget = toTargetMinutes(
        Math.max(0, target.targetValue - completedRaw),
        target
      );
      const remainingTarget = Math.max(0, baseRemainingTarget - extraCompletedMinutesForWeek);
      const baseRemainingMin =
        target.mode === "minimum"
          ? toTargetMinutes(Math.max(0, target.minimumValue - completedRaw), target)
          : 0;
      const remainingMin = Math.max(0, baseRemainingMin - extraCompletedMinutesForWeek);
      const preservedSched = preservedScheduledByAct.get(activity.id) ?? 0;
      const remainingToSchedule = Math.max(0, remainingTarget - preservedSched);
      const remainingMinToSchedule = Math.max(0, remainingMin - preservedSched);
      const floorRemaining =
        target.mode === "fixed" ? remainingToSchedule : remainingMinToSchedule;
      const stretchRemaining = Math.max(0, remainingToSchedule - floorRemaining);
      const isOverdue = activity.dueDate !== undefined && activity.dueDate < effectiveDate;

      summaryMetaByActivityId.set(activity.id, {
        activity,
        targetMinutes,
        minimumMinutes,
        completedMinutes,
        requestedMinutes: remainingTarget,
      });

      if (remainingToSchedule > 0) {
        demands.push({
          key: `${activity.id}::weekly`,
          activity,
          onlyDate: null,
          allowedDates: isOverdue ? [] : eligibleWeekDates,
          requestedMinutes: remainingTarget,
          floorRemaining,
          stretchRemaining,
          isOverdue,
          targetMinutes,
          minimumMinutes,
          completedMinutes: toTargetMinutes(completedRaw, target) + extraCompletedMinutesForWeek,
          placedMinutes: preservedSched,
        });
      }
      continue;
    }

    // period === "total" (even pacing by default across remaining weeks)
    const priorRaw = prior
      ? target.unit === "minutes"
        ? prior.priorCompletedMinutes
        : prior.priorCompletedUnits
      : 0;
    const weekRaw = progress
      ? target.unit === "minutes"
        ? progress.completedMinutes
        : progress.completedUnits
      : 0;
    const totalCompletedRaw = priorRaw + weekRaw;

    const fullTargetMinutes = toTargetMinutes(target.targetValue, target);
    const fullMinMinutes =
      target.mode === "minimum" ? toTargetMinutes(target.minimumValue, target) : undefined;
    const remainingTotal = Math.max(
      0,
      toTargetMinutes(Math.max(0, target.targetValue - totalCompletedRaw), target) -
        extraCompletedMinutesForWeek
    );
    const remainingTotalMin = Math.max(
      0,
      (target.mode === "minimum"
        ? toTargetMinutes(Math.max(0, target.minimumValue - totalCompletedRaw), target)
        : 0) - extraCompletedMinutesForWeek
    );

    const isOverdue = activity.dueDate !== undefined && activity.dueDate < effectiveDate;
    let weeklyTargetShare = remainingTotal;
    let weeklyMinShare = remainingTotalMin;

    if (!isOverdue && activity.dueDate !== undefined && activity.dueDate > weekEndDate) {
      const anchor = effectiveDate > weekStartDate ? effectiveDate : weekStartDate;
      const weeksRemaining = Math.max(1, Math.ceil(daysBetweenInclusive(anchor, activity.dueDate) / 7));
      weeklyTargetShare = Math.ceil(remainingTotal / weeksRemaining);
      weeklyMinShare = Math.ceil(remainingTotalMin / weeksRemaining);
    }

    const preservedSched = preservedScheduledByAct.get(activity.id) ?? 0;
    const remainingToSchedule = Math.max(0, weeklyTargetShare - preservedSched);
    const remainingMinToSchedule = Math.max(0, weeklyMinShare - preservedSched);
    const floorRemaining =
      target.mode === "fixed" ? remainingToSchedule : remainingMinToSchedule;
    const stretchRemaining = Math.max(0, remainingToSchedule - floorRemaining);

    summaryMetaByActivityId.set(activity.id, {
      activity,
      targetMinutes: fullTargetMinutes,
      minimumMinutes: fullMinMinutes,
      completedMinutes:
        (prior?.priorCompletedMinutes ?? 0) +
        (progress?.completedMinutes ?? 0) +
        extraCompletedMinutesForWeek,
      requestedMinutes: weeklyTargetShare,
    });

    if (remainingToSchedule > 0) {
      demands.push({
        key: `${activity.id}::total`,
        activity,
        onlyDate: null,
        allowedDates: isOverdue ? [] : eligibleWeekDates,
        requestedMinutes: weeklyTargetShare,
        floorRemaining,
        stretchRemaining,
        isOverdue,
        targetMinutes: fullTargetMinutes,
        minimumMinutes: fullMinMinutes,
        completedMinutes:
          toTargetMinutes(totalCompletedRaw, target) + extraCompletedMinutesForWeek,
        placedMinutes: preservedSched,
      });
    }
  }

  return { demands, summaryMetaByActivityId };
}

// ---------------------------------------------------------------------------
// Shortfall Classification Helper
// ---------------------------------------------------------------------------

function classifyShortfallReason(params: {
  activity: Activity;
  isOverdue: boolean;
  shortfallMinutes: number;
  floorUnmet: boolean;
  remainingFreeMinutesBeforeCaps: number;
  hadAnyFloorConflict: boolean;
  hitCapLimit: boolean;
  weekEndDate: IsoDate;
}): ShortfallReason {
  const {
    activity,
    isOverdue,
    shortfallMinutes,
    floorUnmet,
    remainingFreeMinutesBeforeCaps,
    hadAnyFloorConflict,
    hitCapLimit,
    weekEndDate,
  } = params;

  if (isOverdue || (activity.dueDate !== undefined && activity.dueDate <= weekEndDate)) {
    if (remainingFreeMinutesBeforeCaps >= shortfallMinutes && !isOverdue && !hitCapLimit) {
      return "gap_too_small";
    }
    return "deadline_too_close";
  }

  if (floorUnmet && hadAnyFloorConflict) {
    return "fixed_target_conflict";
  }

  if (!hitCapLimit && remainingFreeMinutesBeforeCaps >= shortfallMinutes) {
    return "gap_too_small";
  }

  return "insufficient_free_time";
}

function buildShortfallExplanation(
  activity: Activity,
  shortfallMinutes: number,
  reason: ShortfallReason
): string {
  switch (reason) {
    case "deadline_too_close":
      return `Could not fit ${shortfallMinutes}m of "${activity.title}" before its deadline without exceeding your available time.`;
    case "fixed_target_conflict":
      return `Protected targets compete for the same remaining time, leaving "${activity.title}" short by ${shortfallMinutes}m.`;
    case "gap_too_small":
      return `Open time exists, but individual gaps were shorter than your ${activity.preferences.minSessionMinutes}m session preference (${shortfallMinutes}m left unscheduled).`;
    case "insufficient_free_time":
      return `Not enough usable time left this week for ${shortfallMinutes}m of "${activity.title}".`;
  }
}

// ---------------------------------------------------------------------------
// Main Entry Point
// ---------------------------------------------------------------------------

/**
 * Generates a deterministic, balanced WeeklySchedule for one Monday–Sunday week.
 *
 * Returns `{ ok: false, validation }` if any input fails validation (never throws
 * or silently repairs invalid inputs). Never mutates caller objects.
 */
export function scheduleWeek(input: ScheduleWeekInput): ScheduleWeekResult {
  const inputValidation = validateSchedulerInput(input);
  if (!inputValidation.valid) {
    return { ok: false, validation: inputValidation };
  }

  const availResult = computeWeekAvailability({
    weekStartDate: input.weekStartDate,
    availability: input.availability,
    fixedCommitments: input.fixedCommitments,
    cutoff: input.cutoff,
    temporaryBlockedIntervals: input.temporaryBlockedIntervals,
  });
  if (!availResult.ok) {
    return { ok: false, validation: availResult.validation };
  }

  const { weekStartDate, availability } = input;
  const weekDates = availResult.days.map((d) => d.date);
  const weekEndDate = weekDates[6];
  const effectiveDate = input.cutoff?.effectiveDate ?? weekStartDate;
  const defaultBreakMinutes = availability.defaultBreakMinutes;
  const weeklyCap = availability.maxWeeklyActivityMinutes;

  const progressByActivityId = new Map<EntityId, ActivityProgress>();
  for (const p of input.progress ?? []) {
    if (p.weekStartDate === weekStartDate) {
      progressByActivityId.set(p.activityId, p);
    }
  }

  const priorByActivityId = new Map<EntityId, PriorProgressTotals>();
  for (const prior of input.priorProgressTotals ?? []) {
    priorByActivityId.set(prior.activityId, prior);
  }

  // Mutable internal day states (fresh copies — inputs are never mutated)
  const dayStatesByDate = new Map<IsoDate, DayState>();
  for (const day of availResult.days) {
    dayStatesByDate.set(day.date, {
      day,
      initialFreeSlots: day.freeSlots.map((slot) => ({ ...slot.timeRange })),
      commitments: day.lockedSessions.filter(
        (s): s is LockedCommitmentSession => s.sourceType === "fixed_commitment"
      ),
      placedSessions: [],
      usedActivityMinutes: 0,
      maxActivityMinutes: day.maxActivityMinutes,
    });
  }

  // Seed preserved sessions (historical records + unaffected future blocks)
  const historicalOnlySessions: ActivityScheduledSession[] = [];
  const preservedScheduledByAct = new Map<EntityId, number>();
  const preservedScheduledByActDay = new Map<string, number>();
  const preservedCompletedByActDay = new Map<string, number>();
  const placedByActivityId = new Map<EntityId, number>();
  const seenPreservedIds = new Set<EntityId>();
  let weeklyActivityUsed = 0;

  for (const raw of input.preservedSessions ?? []) {
    if (raw.sourceType !== "activity" || raw.weekStartDate !== weekStartDate) continue;
    if (seenPreservedIds.has(raw.id)) continue;
    seenPreservedIds.add(raw.id);

    const copy: ActivityScheduledSession = {
      ...raw,
      timeRange: { ...raw.timeRange },
    };

    if (copy.status === "missed" || copy.status === "cancelled_by_student") {
      historicalOnlySessions.push(copy);
      continue;
    }

    const state = dayStatesByDate.get(copy.date);
    if (!state) {
      historicalOnlySessions.push(copy);
      continue;
    }

    state.placedSessions.push(copy);

    if (copy.status === "completed") {
      const dk = `${copy.sourceId}::${copy.date}`;
      preservedCompletedByActDay.set(
        dk,
        (preservedCompletedByActDay.get(dk) ?? 0) + copy.durationMinutes
      );
    } else {
      // status === "scheduled"
      const dk = `${copy.sourceId}::${copy.date}`;
      preservedScheduledByActDay.set(
        dk,
        (preservedScheduledByActDay.get(dk) ?? 0) + copy.durationMinutes
      );
      preservedScheduledByAct.set(
        copy.sourceId,
        (preservedScheduledByAct.get(copy.sourceId) ?? 0) + copy.durationMinutes
      );
      placedByActivityId.set(
        copy.sourceId,
        (placedByActivityId.get(copy.sourceId) ?? 0) + copy.durationMinutes
      );
      state.usedActivityMinutes += copy.durationMinutes;
      weeklyActivityUsed += copy.durationMinutes;
    }
  }

  const { demands, summaryMetaByActivityId } = buildDemandUnits({
    weekStartDate,
    weekDates,
    effectiveDate,
    activities: input.activities,
    progressByActivityId,
    priorByActivityId,
    preservedScheduledByActDay,
    preservedCompletedByActDay,
    preservedScheduledByAct,
  });

  let sessionCounter = 0;

  const sortDemands = (list: DemandUnit[], phase: "floor" | "stretch") => {
    const scored = list.map((demand) => {
      const remainingMinutes =
        phase === "floor" ? demand.floorRemaining : demand.stretchRemaining;
      const breakdown = calculatePlacementScore({
        activity: demand.activity,
        effectiveDate,
        weekEndDate,
        remainingMinutes,
        targetMinutes: demand.targetMinutes,
        completedMinutes: demand.completedMinutes,
        alreadyPlacedMinutes: demand.placedMinutes,
      });
      return { demand, breakdown };
    });

    scored.sort((a, b) => {
      if (a.breakdown.placementScore !== b.breakdown.placementScore) {
        return b.breakdown.placementScore - a.breakdown.placementScore;
      }
      const modeDiff = MODE_RANK[a.demand.activity.target.mode] - MODE_RANK[b.demand.activity.target.mode];
      if (modeDiff !== 0) return modeDiff;
      if (a.demand.activity.priority !== b.demand.activity.priority) {
        return a.demand.activity.priority - b.demand.activity.priority;
      }
      if (a.breakdown.progressRatio !== b.breakdown.progressRatio) {
        return a.breakdown.progressRatio - b.breakdown.progressRatio;
      }
      const dueA = a.demand.activity.dueDate ?? "9999-12-31";
      const dueB = b.demand.activity.dueDate ?? "9999-12-31";
      if (dueA !== dueB) return dueA < dueB ? -1 : 1;
      if (a.demand.activity.id !== b.demand.activity.id) {
        return a.demand.activity.id < b.demand.activity.id ? -1 : 1;
      }
      return a.demand.key < b.demand.key ? -1 : 1;
    });

    return scored.map((entry) => entry.demand);
  };

  const runAllocationPass = (phase: "floor" | "stretch") => {
    const exhausted = new Set<string>();

    while (weeklyActivityUsed < weeklyCap) {
      const activeList = demands.filter((d) => {
        if (exhausted.has(d.key) || d.isOverdue || d.allowedDates.length === 0) {
          return false;
        }
        return phase === "floor" ? d.floorRemaining > 0 : d.stretchRemaining > 0;
      });

      if (activeList.length === 0) break;

      const ordered = sortDemands(activeList, phase);
      let placedInRound = false;

      for (const demand of ordered) {
        const remainingWeeklyCap = Math.max(0, weeklyCap - weeklyActivityUsed);
        if (remainingWeeklyCap <= 0) break;

        const maxChunk = phase === "floor" ? demand.floorRemaining : demand.stretchRemaining;
        if (maxChunk <= 0) continue;

        const placement = findBestPlacementForDemand({
          demand,
          maxChunkMinutes: maxChunk,
          dayStatesByDate,
          defaultBreakMinutes,
          remainingWeeklyCap,
        });

        if (!placement) {
          exhausted.add(demand.key);
          continue;
        }

        const state = dayStatesByDate.get(placement.date)!;
        sessionCounter += 1;

        const plannedUnits =
          demand.activity.target.unit === "count"
            ? Number(
                (placement.durationMinutes / demand.activity.target.estimatedMinutesPerUnit).toFixed(2)
              )
            : undefined;

        const session: ActivityScheduledSession = {
          id: `act:${demand.activity.id}:${placement.date}:${placement.timeRange.startMinute}:${sessionCounter}`,
          weekStartDate,
          date: placement.date,
          dayOfWeek: placement.dayOfWeek,
          timeRange: placement.timeRange,
          durationMinutes: placement.durationMinutes,
          title: demand.activity.title,
          sourceType: "activity",
          sourceId: demand.activity.id,
          category: demand.activity.category as ActivityCategory,
          isLocked: false,
          status: "scheduled",
          ...(plannedUnits !== undefined ? { plannedUnits } : {}),
        };

        state.placedSessions.push(session);
        state.usedActivityMinutes += placement.durationMinutes;
        weeklyActivityUsed += placement.durationMinutes;
        demand.placedMinutes += placement.durationMinutes;
        if (phase === "floor") {
          demand.floorRemaining -= placement.durationMinutes;
        } else {
          demand.stretchRemaining -= placement.durationMinutes;
        }
        placedByActivityId.set(
          demand.activity.id,
          (placedByActivityId.get(demand.activity.id) ?? 0) + placement.durationMinutes
        );
        placedInRound = true;
      }

      if (!placedInRound) break;
    }
  };

  // Pass 1 is already locked in availResult.lockedSessions.
  // Pass 2: fixed targets & minimum floors.
  runAllocationPass("floor");
  // Pass 3: minimum stretch & flexible targets.
  runAllocationPass("stretch");

  // Recompute remaining free slots after subtracting placed activity sessions
  const allActivitySessions: ActivityScheduledSession[] = [];
  const remainingFreeSlots: FreeSlot[] = [];

  const remainingFreeByDate = new Map<IsoDate, TimeRange[]>();

  for (const date of weekDates) {
    const state = dayStatesByDate.get(date)!;
    allActivitySessions.push(...state.placedSessions);

    const openRanges = subtractTimeRanges(
      state.initialFreeSlots,
      state.placedSessions.map((s) => s.timeRange)
    );
    remainingFreeByDate.set(date, openRanges);
    for (const timeRange of openRanges) {
      remainingFreeSlots.push({
        date,
        dayOfWeek: state.day.dayOfWeek,
        timeRange,
        durationMinutes: timeRange.endMinute - timeRange.startMinute,
        isRestDay: state.day.isRestDay,
      });
    }
  }

  const getRemainingFreeForActivity = (
    activity: Activity,
    activityDemands: DemandUnit[]
  ): number => {
    const allowedSet = new Set<IsoDate>();
    for (const d of activityDemands) {
      for (const date of d.allowedDates) allowedSet.add(date);
    }
    let total = 0;
    for (const date of allowedSet) {
      const ranges = remainingFreeByDate.get(date) ?? [];
      for (const r of ranges) {
        const endMinute =
          activity.dueDate === date && activity.dueMinute !== undefined
            ? Math.min(r.endMinute, activity.dueMinute)
            : r.endMinute;
        if (endMinute > r.startMinute) total += endMinute - r.startMinute;
      }
    }
    return total;
  };

  const totalRemainingFreeMinutes = remainingFreeSlots.reduce(
    (acc, slot) => acc + slot.durationMinutes,
    0
  );
  const hitWeeklyCap = weeklyActivityUsed >= weeklyCap;
  const hadAnyFloorConflict = demands.some(
    (d) => d.floorRemaining > 0 && d.activity.target.mode !== "flexible"
  );

  // Build summaries and shortfalls (guaranteeing scheduled + shortfall === requested)
  const activitySummaries: ActivityWeeklySummary[] = [];
  const shortfalls: ShortfallItem[] = [];

  for (const [activityId, meta] of summaryMetaByActivityId.entries()) {
    const activity = meta.activity;
    const scheduledMinutes = placedByActivityId.get(activityId) ?? 0;
    const shortfallMinutes = Math.max(0, meta.requestedMinutes - scheduledMinutes);
    const activityDemands = demands.filter((d) => d.activity.id === activityId);
    const floorUnmet = activityDemands.some((d) => d.floorRemaining > 0);
    const isOverdue = activityDemands.some((d) => d.isOverdue);

    const hitMinimum =
      activity.target.mode === "minimum"
        ? !activityDemands.some((d) => d.floorRemaining > 0)
        : shortfallMinutes === 0;
    const hitTarget = shortfallMinutes === 0;

    activitySummaries.push({
      activityId,
      activityTitle: activity.title,
      category: activity.category,
      targetMode: activity.target.mode,
      targetMinutes: meta.targetMinutes,
      ...(meta.minimumMinutes !== undefined ? { minimumMinutes: meta.minimumMinutes } : {}),
      scheduledMinutes,
      completedMinutes: meta.completedMinutes,
      shortfallMinutes,
      hitMinimum,
      hitTarget,
    });

    if (shortfallMinutes > 0) {
      const hitAnyDayCap = activityDemands.some((d) =>
        d.allowedDates.some((date) => {
          const st = dayStatesByDate.get(date);
          return (
            st !== undefined &&
            st.maxActivityMinutes !== undefined &&
            st.usedActivityMinutes >= st.maxActivityMinutes
          );
        })
      );

      const reason = classifyShortfallReason({
        activity,
        isOverdue,
        shortfallMinutes,
        floorUnmet,
        remainingFreeMinutesBeforeCaps: getRemainingFreeForActivity(activity, activityDemands),
        hadAnyFloorConflict,
        hitCapLimit: hitWeeklyCap || hitAnyDayCap,
        weekEndDate,
      });

      const shortfallUnits =
        activity.target.unit === "count"
          ? Number((shortfallMinutes / activity.target.estimatedMinutesPerUnit).toFixed(2))
          : undefined;

      shortfalls.push({
        activityId,
        activityTitle: activity.title,
        targetMode: activity.target.mode,
        requestedMinutes: meta.requestedMinutes,
        scheduledMinutes,
        shortfallMinutes,
        ...(shortfallUnits !== undefined ? { shortfallUnits } : {}),
        reason,
        explanation: buildShortfallExplanation(activity, shortfallMinutes, reason),
      });
    }
  }

  // Deterministic final sorting (includes preserved historical records)
  const allSessions: ScheduledSession[] = [
    ...availResult.lockedSessions,
    ...allActivitySessions,
    ...historicalOnlySessions,
  ].sort(compareScheduledSessions);

  activitySummaries.sort((a, b) => (a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0));
  shortfalls.sort((a, b) => (a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0));

  const totalShortfallMinutes = shortfalls.reduce((acc, s) => acc + s.shortfallMinutes, 0);

  const schedule: WeeklySchedule = {
    id: input.scheduleId ?? `sched:${weekStartDate}`,
    weekStartDate,
    timezone: availability.timezone,
    version: input.version ?? 1,
    // Fingerprint generation is intentionally out of scope for Step 3.
    constraintsFingerprint: "",
    sessions: allSessions,
    freeSlots: remainingFreeSlots,
    activitySummaries,
    shortfalls,
    summary: {
      totalUsableMinutes: availResult.totals.totalUsableMinutes,
      fixedCommitmentMinutes: availResult.totals.fixedCommitmentMinutes,
      commitmentBufferMinutes: availResult.totals.commitmentBufferMinutes,
      protectedBreakMinutes: availResult.totals.protectedBreakMinutes,
      scheduledActivityMinutes: weeklyActivityUsed,
      remainingFreeMinutes: totalRemainingFreeMinutes,
      totalShortfallMinutes,
      isFullyFeasible: totalShortfallMinutes === 0,
    },
    generatedAt: input.generatedAt ?? availability.updatedAt,
    generatedBy: input.generatedBy ?? "initial_plan",
  };

  const warnings = deduplicateWarnings([
    ...inputValidation.warnings,
    ...availResult.warnings,
  ]);

  return { ok: true, schedule, warnings };
}
