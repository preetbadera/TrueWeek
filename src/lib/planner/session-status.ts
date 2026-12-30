/**
 * TrueWeek Planner — Pure Session Check-in & Honest Progress Breakdown Helpers
 *
 * Strictly browser-safe (zero Node.js APIs). Shared between UI components,
 * server services, and automated tests as the single source of truth for:
 * - Current local date/time in the student's configured IANA timezone.
 * - Strict post-end eligibility for explicit Done / Missed check-ins.
 * - Reconciling `ActivityProgress` (`completedByDate`, `missedMinutes`) without
 *   double-counting or overwriting confirmed progress.
 * - Honest week breakdown separating Completed, Upcoming planned,
 *   Needs check-in (past unconfirmed), and Missed work.
 */

import {
  classifyMissedSessions,
  type MissedSessionRecoveryState,
} from "../scheduler/missed-recovery";
import type {
  Activity,
  ActivityProgress,
  ActivityScheduledSession,
  ActivityWeeklySummary,
  EntityId,
  FreeSlot,
  IsoDate,
  IsoTimestamp,
  MinuteOfDay,
  SchedulingCutoff,
  WeeklySchedule,
  WeekRescueEvent,
} from "../scheduler/types";

export { classifyMissedSessions, type MissedSessionRecoveryState };

export interface LocalNow {
  date: IsoDate;
  minute: MinuteOfDay;
  timeInput: string;
}

export type ActivitySessionDisplayState =
  | "completed"
  | "missed"
  | "missed_rescheduled"
  | "missed_recovered"
  | "cancelled"
  | "needs_checkin"
  | "upcoming";

export interface HonestWeekBreakdown {
  totalTargetMinutes: number;
  completedMinutes: number;
  upcomingPlannedMinutes: number;
  needsCheckinMinutes: number;
  needsCheckinCount: number;
  /** Unresolved missed sessions awaiting recovery (excludes recovered/rescheduled misses). */
  missedMinutes: number;
  missedCount: number;
  /** Missed sessions that have been rescheduled or completed after recovery (history preserved). */
  recoveredMissedMinutes: number;
  recoveredMissedCount: number;
  completedAfterRecoveryCount: number;
  /** Percentage of totalTargetMinutes actually COMPLETED (never from scheduled or rescheduled minutes). */
  completedPercent: number;
  /** True only when zero shortfalls, zero unconfirmed past sessions, and zero unresolved missed sessions remain. */
  isAllClear: boolean;
}

export interface DefaultBlockedWindow {
  date: IsoDate;
  startTime: string;
  endTime: string;
  endOfDay: boolean;
}

function addIsoDaysLocal(isoDate: IsoDate, offset: number): IsoDate {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d + offset);
  dt.setUTCHours(0, 0, 0, 0);
  return `${String(dt.getUTCFullYear()).padStart(4, "0")}-${String(
    dt.getUTCMonth() + 1
  ).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function formatMinuteInput(minute: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.floor(minute)));
  return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(
    clamped % 60
  ).padStart(2, "0")}`;
}

function isCutoffLater(a: SchedulingCutoff, b: SchedulingCutoff): boolean {
  if (a.effectiveDate !== b.effectiveDate) {
    return a.effectiveDate > b.effectiveDate;
  }
  return a.effectiveMinute > b.effectiveMinute;
}

/**
 * Resolves the effective planning cutoff so current-week generation and
 * regeneration NEVER place new work in elapsed time, while leaving future
 * weeks (and historical past weeks viewed later) untouched.
 */
export function resolveEffectivePlanningCutoff(params: {
  weekStartDate: IsoDate;
  existingCutoff?: SchedulingCutoff;
  now: Pick<LocalNow, "date" | "minute">;
}): SchedulingCutoff | undefined {
  const { weekStartDate, existingCutoff, now } = params;
  const weekEnd = addIsoDaysLocal(weekStartDate, 6);

  // Only clamp to `now` when planning the current week in the user's timezone.
  if (now.date < weekStartDate || now.date > weekEnd) {
    return existingCutoff ? { ...existingCutoff } : undefined;
  }

  const nowCutoff: SchedulingCutoff = {
    effectiveDate: now.date,
    effectiveMinute: Math.max(0, Math.min(1439, Math.floor(now.minute))),
  };

  if (!existingCutoff) return nowCutoff;
  return isCutoffLater(existingCutoff, nowCutoff)
    ? { ...existingCutoff }
    : nowCutoff;
}

/**
 * Returns a sensible FUTURE default blocked-time window in the schedule's
 * timezone (never defaulting to an elapsed slot such as 11 AM–2 PM at 7:30 PM).
 */
export function getDefaultBlockedWindow(
  weekStartDate: IsoDate,
  now: Pick<LocalNow, "date" | "minute">,
  defaultDurationMinutes = 120
): DefaultBlockedWindow {
  const weekEnd = addIsoDaysLocal(weekStartDate, 6);

  // Future week: start comfortably on Monday morning
  if (now.date < weekStartDate) {
    return {
      date: weekStartDate,
      startTime: "09:00",
      endTime: "11:00",
      endOfDay: false,
    };
  }

  // Historical past week viewed later: anchor mid-week
  if (now.date > weekEnd) {
    return {
      date: addIsoDaysLocal(weekStartDate, 2),
      startTime: "11:00",
      endTime: "13:00",
      endOfDay: false,
    };
  }

  // Current week: round up to next 30-minute slot strictly after `now.minute`
  const nextSlot = Math.ceil((Math.max(0, now.minute) + 1) / 30) * 30;
  if (nextSlot <= 1380) {
    const endMin = Math.min(1440, nextSlot + defaultDurationMinutes);
    return {
      date: now.date,
      startTime: formatMinuteInput(nextSlot),
      endTime: endMin >= 1440 ? "23:59" : formatMinuteInput(endMin),
      endOfDay: endMin >= 1440,
    };
  }

  // Late night (after 23:00): roll to next morning if still inside this week
  const tomorrow = addIsoDaysLocal(now.date, 1);
  if (tomorrow <= weekEnd) {
    return {
      date: tomorrow,
      startTime: "09:00",
      endTime: "11:00",
      endOfDay: false,
    };
  }

  // Late night on Sunday (final day of week): remain in the future up to midnight
  const clampedStart = Math.max(0, Math.min(1439, Math.floor(now.minute)));
  return {
    date: now.date,
    startTime: formatMinuteInput(clampedStart),
    endTime: "23:59",
    endOfDay: true,
  };
}

/** Returns the current local date & time in the user's configured IANA timezone. */
export function getLocalNowInTimezone(timezone: string): LocalNow {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date());
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    const rawHour = Number(get("hour"));
    const hour = rawHour === 24 ? 0 : rawHour;
    const min = Number(get("minute"));
    const date = `${get("year")}-${get("month")}-${get("day")}`;
    const timeInput = `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
    return { date, minute: hour * 60 + min, timeInput };
  } catch {
    const now = new Date();
    const date = `${String(now.getFullYear()).padStart(4, "0")}-${String(
      now.getMonth() + 1
    ).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const hour = now.getHours();
    const min = now.getMinutes();
    const timeInput = `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
    return { date, minute: hour * 60 + min, timeInput };
  }
}

/**
 * Returns remaining (non-elapsed) free slots clamped to the current local
 * date/time in the schedule's configured timezone. Never mutates inputs.
 *
 * - Past dates (`slot.date < now.date`): excluded (0 remaining minutes).
 * - Current date (`slot.date === now.date`): trims elapsed portion before `now.minute`.
 * - Future dates (`slot.date > now.date`): preserved intact.
 *
 * Preserves future weeks intact (all slots > `now.date`) and yields empty
 * slots / 0 minutes for past weeks (all slots < `now.date`).
 */
export function getRemainingFreeSlots(
  freeSlots: readonly FreeSlot[],
  now: Pick<LocalNow, "date" | "minute">
): FreeSlot[] {
  const clampedNowMinute = Math.max(0, Math.min(1440, Math.floor(now.minute)));
  const remaining: FreeSlot[] = [];

  for (const slot of freeSlots) {
    if (slot.date < now.date) continue;
    if (slot.date > now.date) {
      remaining.push({ ...slot, timeRange: { ...slot.timeRange } });
      continue;
    }
    if (slot.timeRange.endMinute <= clampedNowMinute) continue;
    const startMinute = Math.max(slot.timeRange.startMinute, clampedNowMinute);
    remaining.push({
      ...slot,
      timeRange: { startMinute, endMinute: slot.timeRange.endMinute },
      durationMinutes: slot.timeRange.endMinute - startMinute,
    });
  }

  return remaining;
}

/**
 * Computes total remaining (non-elapsed) open free minutes from `freeSlots`
 * relative to `now` in the schedule's configured timezone.
 */
export function computeRemainingFreeMinutes(
  freeSlots: readonly FreeSlot[],
  now: Pick<LocalNow, "date" | "minute">
): number {
  return getRemainingFreeSlots(freeSlots, now).reduce(
    (total, slot) => total + slot.durationMinutes,
    0
  );
}

/** Returns true strictly after the scheduled session's end time in local timezone. */
export function hasSessionEnded(
  session: Pick<ActivityScheduledSession, "date" | "timeRange">,
  now: Pick<LocalNow, "date" | "minute">
): boolean {
  if (session.date < now.date) return true;
  if (session.date === now.date && session.timeRange.endMinute <= now.minute) {
    return true;
  }
  return false;
}

/**
 * Only unconfirmed (`status === "scheduled"`) activity sessions that have
 * already ended in the user's configured timezone are eligible for explicit
 * Done / Missed check-in.
 */
export function isSessionEligibleForCheckin(
  session: ActivityScheduledSession,
  now: Pick<LocalNow, "date" | "minute">
): boolean {
  if (session.sourceType !== "activity" || session.isLocked) return false;
  if (session.status !== "scheduled") return false;
  return hasSessionEnded(session, now);
}

/** Returns the display lifecycle state for an activity session. */
export function getActivitySessionDisplayState(
  session: ActivityScheduledSession,
  now: Pick<LocalNow, "date" | "minute">,
  missedState?: MissedSessionRecoveryState
): ActivitySessionDisplayState {
  if (session.status === "completed") return "completed";
  if (session.status === "missed") {
    if (missedState === "completed_after_recovery") return "missed_recovered";
    if (missedState === "rescheduled") return "missed_rescheduled";
    return "missed";
  }
  if (session.status === "cancelled_by_student") return "cancelled";
  return hasSessionEnded(session, now) ? "needs_checkin" : "upcoming";
}

/**
 * Computes an honest week summary separating:
 * - Completed (confirmed progress only — never scheduled or rescheduled minutes)
 * - Upcoming planned (`status === "scheduled"` and not yet ended)
 * - Needs check-in (`status === "scheduled"` and already ended)
 * - Unresolved missed (`status === "missed"` and NOT yet recovered via Week Rescue)
 * - Recovered missed (missed sessions rescheduled or completed after recovery)
 */
export function computeHonestWeekBreakdown(
  schedule: WeeklySchedule,
  now: Pick<LocalNow, "date" | "minute">,
  rescueEvents?: readonly WeekRescueEvent[]
): HonestWeekBreakdown {
  const totalTargetMinutes = schedule.activitySummaries.reduce(
    (sum, item) => sum + item.targetMinutes,
    0
  );
  const completedMinutes = schedule.activitySummaries.reduce(
    (sum, item) => sum + item.completedMinutes,
    0
  );
  const missedMap = classifyMissedSessions(schedule, rescueEvents);

  let upcomingPlannedMinutes = 0;
  let needsCheckinMinutes = 0;
  let needsCheckinCount = 0;
  let missedMinutes = 0;
  let missedCount = 0;
  let recoveredMissedMinutes = 0;
  let recoveredMissedCount = 0;
  let completedAfterRecoveryCount = 0;

  for (const s of schedule.sessions) {
    if (s.sourceType !== "activity") continue;
    if (s.status === "missed") {
      const mState = missedMap.get(s.id) ?? "unresolved";
      if (mState === "unresolved") {
        missedMinutes += s.durationMinutes;
        missedCount += 1;
      } else {
        recoveredMissedMinutes += s.durationMinutes;
        recoveredMissedCount += 1;
        if (mState === "completed_after_recovery") {
          completedAfterRecoveryCount += 1;
        }
      }
    } else if (s.status === "scheduled") {
      if (hasSessionEnded(s, now)) {
        needsCheckinMinutes += s.durationMinutes;
        needsCheckinCount += 1;
      } else {
        upcomingPlannedMinutes += s.durationMinutes;
      }
    }
  }

  const completedPercent =
    totalTargetMinutes > 0
      ? Math.min(100, Math.round((completedMinutes / totalTargetMinutes) * 100))
      : 100;

  const isAllClear =
    schedule.summary.totalShortfallMinutes === 0 &&
    needsCheckinCount === 0 &&
    missedCount === 0;

  return {
    totalTargetMinutes,
    completedMinutes,
    upcomingPlannedMinutes,
    needsCheckinMinutes,
    needsCheckinCount,
    missedMinutes,
    missedCount,
    recoveredMissedMinutes,
    recoveredMissedCount,
    completedAfterRecoveryCount,
    completedPercent,
    isAllClear,
  };
}

/**
 * Lists eligible ended, unconfirmed activity sessions in chronological order.
 * (Strictly `status === "scheduled"` — used for calendar Done/Missed check-in.)
 */
export function getEligibleCheckinSessions(
  schedule: WeeklySchedule,
  now: Pick<LocalNow, "date" | "minute">
): ActivityScheduledSession[] {
  return schedule.sessions
    .filter(
      (s): s is ActivityScheduledSession =>
        s.sourceType === "activity" && isSessionEligibleForCheckin(s, now)
    )
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.timeRange.startMinute !== b.timeRange.startMinute) {
        return a.timeRange.startMinute - b.timeRange.startMinute;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

export interface RecoverableMissedSessionLists {
  /** Unresolved directly missed sessions (preselected in Week Rescue picker). */
  unresolvedMissed: ActivityScheduledSession[];
  /** Ended unconfirmed scheduled sessions (unchecked by default in Week Rescue picker). */
  unconfirmedEnded: ActivityScheduledSession[];
}

/**
 * Returns the two distinct groups shown inside Week Rescue's
 * `"I missed a planned session"` picker:
 * - `unresolvedMissed`: already marked `missed`, not yet recovered/rescheduled
 * - `unconfirmedEnded`: ended `scheduled` sessions awaiting confirmation
 *
 * Already-recovered/rescheduled missed sessions, fixed commitments, breaks,
 * and completed sessions are strictly excluded.
 */
export function getRecoverableMissedSessions(
  schedule: WeeklySchedule,
  now: Pick<LocalNow, "date" | "minute">,
  rescueEvents?: readonly WeekRescueEvent[]
): RecoverableMissedSessionLists {
  const missedMap = classifyMissedSessions(schedule, rescueEvents);
  const byChronology = (a: ActivityScheduledSession, b: ActivityScheduledSession) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.timeRange.startMinute !== b.timeRange.startMinute) {
      return a.timeRange.startMinute - b.timeRange.startMinute;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };

  const unresolvedMissed = schedule.sessions
    .filter(
      (s): s is ActivityScheduledSession =>
        s.sourceType === "activity" &&
        !s.isLocked &&
        s.status === "missed" &&
        (missedMap.get(s.id) ?? "unresolved") === "unresolved"
    )
    .sort(byChronology);

  const unconfirmedEnded = getEligibleCheckinSessions(schedule, now);
  return { unresolvedMissed, unconfirmedEnded };
}

function recomputeDerivedProgressTotals(progress: ActivityProgress): ActivityProgress {
  let completedMinutes = 0;
  let completedUnits = 0;
  for (const entry of Object.values(progress.completedByDate)) {
    completedMinutes += entry.completedMinutes;
    completedUnits += entry.completedUnits;
  }
  return {
    ...progress,
    completedMinutes,
    completedUnits: Number(completedUnits.toFixed(4)),
  };
}

/**
 * Pure helper: computes updated `ActivityProgress[]` when explicitly marking a
 * single `scheduled` session as `"completed"` or `"missed"`.
 * Never mutates inputs; never overwrites existing confirmed `completedByDate` entries.
 */
export function applySessionCheckinToProgress(params: {
  progressList: readonly ActivityProgress[];
  activity: Activity;
  session: ActivityScheduledSession;
  newStatus: "completed" | "missed";
  weekStartDate: IsoDate;
  updatedAt: IsoTimestamp;
  createId: () => EntityId;
}): ActivityProgress[] {
  const {
    progressList,
    activity,
    session,
    newStatus,
    weekStartDate,
    updatedAt,
    createId,
  } = params;

  const cloned = progressList.map((p) => structuredClone(p));
  let record = cloned.find(
    (p) => p.activityId === activity.id && p.weekStartDate === weekStartDate
  );

  if (!record) {
    record = {
      id: createId(),
      activityId: activity.id,
      weekStartDate,
      completedByDate: {},
      completedMinutes: 0,
      completedUnits: 0,
      missedMinutes: 0,
      updatedAt,
    };
    cloned.push(record);
  }

  if (newStatus === "completed") {
    const prev = record.completedByDate[session.date] ?? {
      completedMinutes: 0,
      completedUnits: 0,
    };
    const addedUnits =
      activity.target.unit === "count"
        ? session.plannedUnits !== undefined
          ? session.plannedUnits
          : Number(
              (session.durationMinutes / activity.target.estimatedMinutesPerUnit).toFixed(2)
            )
        : 0;
    record.completedByDate[session.date] = {
      completedMinutes: prev.completedMinutes + session.durationMinutes,
      completedUnits:
        activity.target.unit === "count"
          ? Number((prev.completedUnits + addedUnits).toFixed(4))
          : 0,
    };
    record.updatedAt = updatedAt;
    const recomputed = recomputeDerivedProgressTotals(record);
    record.completedMinutes = recomputed.completedMinutes;
    record.completedUnits = recomputed.completedUnits;
  } else {
    // status === "missed": never modify completedByDate or completed totals
    record.missedMinutes += session.durationMinutes;
    record.updatedAt = updatedAt;
  }

  return cloned;
}

/**
 * Pure helper: computes exact per-activity `missedMinutes` delta from sessions
 * transitioning from `status === "scheduled"` in `fromSchedule` to
 * `status === "missed"` in `toSchedule` (used identically for Apply, Undo,
 * and Re-apply so zero DB migration is required).
 */
export function computeNewlyMissedMinutesByActivity(
  fromSchedule: WeeklySchedule,
  toSchedule: WeeklySchedule
): Map<EntityId, number> {
  const fromById = new Map<EntityId, ActivityScheduledSession>();
  for (const s of fromSchedule.sessions) {
    if (s.sourceType === "activity") fromById.set(s.id, s);
  }

  const deltas = new Map<EntityId, number>();
  for (const s of toSchedule.sessions) {
    if (s.sourceType !== "activity" || s.status !== "missed") continue;
    const prev = fromById.get(s.id);
    if (prev && prev.status === "scheduled") {
      deltas.set(s.sourceId, (deltas.get(s.sourceId) ?? 0) + s.durationMinutes);
    }
  }
  return deltas;
}

/**
 * Applies signed `missedMinutes` deltas (positive on Apply/Re-apply, negative
 * on Undo) cleanly onto cloned `ActivityProgress[]` without touching
 * `completedByDate`.
 */
export function applyMissedMinutesDeltas(params: {
  progressList: readonly ActivityProgress[];
  deltas: ReadonlyMap<EntityId, number>;
  direction: "add" | "subtract";
  weekStartDate: IsoDate;
  updatedAt: IsoTimestamp;
  createId: (activityId: EntityId) => EntityId;
}): ActivityProgress[] {
  const cloned = params.progressList.map((p) => structuredClone(p));
  if (params.deltas.size === 0) return cloned;

  for (const [activityId, rawMinutes] of params.deltas.entries()) {
    if (rawMinutes <= 0) continue;
    let record = cloned.find(
      (p) => p.activityId === activityId && p.weekStartDate === params.weekStartDate
    );
    if (!record) {
      if (params.direction === "subtract") continue;
      record = {
        id: params.createId(activityId),
        activityId,
        weekStartDate: params.weekStartDate,
        completedByDate: {},
        completedMinutes: 0,
        completedUnits: 0,
        missedMinutes: 0,
        updatedAt: params.updatedAt,
      };
      cloned.push(record);
    }
    record.missedMinutes =
      params.direction === "add"
        ? record.missedMinutes + rawMinutes
        : Math.max(0, record.missedMinutes - rawMinutes);
    record.updatedAt = params.updatedAt;
  }

  return cloned;
}

/**
 * Returns true if the given session sits at or before an active recovery cutoff.
 * Useful only for visual context alongside `hasSessionEnded()`.
 */
export function isSessionBeforeCutoff(
  session: Pick<ActivityScheduledSession, "date" | "timeRange">,
  cutoff?: SchedulingCutoff
): boolean {
  if (!cutoff) return false;
  if (session.date < cutoff.effectiveDate) return true;
  if (
    session.date === cutoff.effectiveDate &&
    session.timeRange.endMinute <= cutoff.effectiveMinute
  ) {
    return true;
  }
  return false;
}

export interface ActivitySummaryStatusDisplay {
  completedPercent: number;
  kind: "shortfall" | "completed" | "below_target" | "planned";
  label: string;
}

/**
 * Single pure source of truth for per-activity status text in `PlanSummaryPanel`.
 * Never claims an activity is "planned in schedule" when it has a shortfall or
 * has not met its target.
 */
export function getActivitySummaryStatusDisplay(
  item: Pick<
    ActivityWeeklySummary,
    | "targetMode"
    | "targetMinutes"
    | "completedMinutes"
    | "shortfallMinutes"
    | "hitMinimum"
    | "hitTarget"
  >,
  formatDurationFn: (minutes: number) => string
): ActivitySummaryStatusDisplay {
  const completedPercent =
    item.targetMinutes > 0
      ? Math.min(100, Math.round((item.completedMinutes / item.targetMinutes) * 100))
      : 100;

  if (item.shortfallMinutes > 0) {
    const suffix =
      item.targetMode === "minimum"
        ? item.hitMinimum
          ? " (minimum met)"
          : " (below minimum)"
        : "";
    return {
      completedPercent,
      kind: "shortfall",
      label: `${formatDurationFn(item.shortfallMinutes)} short${suffix}`,
    };
  }

  if (item.targetMinutes > 0 && item.completedMinutes >= item.targetMinutes) {
    return {
      completedPercent,
      kind: "completed",
      label: "Completed",
    };
  }

  if (!item.hitTarget || (item.targetMode === "minimum" && !item.hitMinimum)) {
    return {
      completedPercent,
      kind: "below_target",
      label: `${completedPercent}% done · target not fully scheduled`,
    };
  }

  return {
    completedPercent,
    kind: "planned",
    label: `${completedPercent}% done · planned in schedule`,
  };
}
