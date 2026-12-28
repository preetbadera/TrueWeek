/**
 * TrueWeek Scheduling Engine — Availability Expansion & Free-Slot Calculation
 *
 * Pure, deterministic, non-mutating implementation of Step 2 from
 * `docs/architecture/data-model.md`.
 *
 * Responsibilities:
 * - Validate inputs via `validate.ts` (never silently repairs invalid inputs).
 * - Expand confirmed FixedCommitments (including overnight linked segments)
 *   and ProtectedBreaks for the requested Monday–Sunday week.
 * - Apply commitment buffers clamped to [0, 1440].
 * - Subtract active temporary blocked intervals and active Week Rescue
 *   blocked windows (active state derived from WeekRescueEvent.status).
 * - Compute non-overlapping, positive-length FreeSlots respecting daily
 *   availability windows, rest-day metadata, and optional scheduling cutoff.
 * - Expose non-stacking break/buffer gap helpers for Step 3 (`engine.ts`).
 */

import type {
  AvailabilitySettings,
  DayOfWeek,
  EntityId,
  FixedCommitment,
  FreeSlot,
  IsoDate,
  LockedCommitmentSession,
  MinuteOfDay,
  ProtectedBreak,
  ProtectedBreakSession,
  RecurrenceRule,
  SchedulingCutoff,
  TemporaryBlockedInterval,
  TimeRange,
  ValidationIssue,
  ValidationResult,
  WeekRescueEvent,
} from "./types";
import {
  addDaysToIsoDate,
  getDayOfWeek,
  isValidIsoDate,
  validateAvailabilitySettings,
  validateFixedCommitments,
  validateSchedulingCutoff,
  validateTemporaryBlockedInterval,
  validateTimeRange,
} from "./validate";

const DAY_START_MINUTE = 0;
const DAY_END_MINUTE = 1440;

// ---------------------------------------------------------------------------
// Public Input & Output Types
// ---------------------------------------------------------------------------

export interface AvailabilityInput {
  /** Monday of the requested week (YYYY-MM-DD). */
  weekStartDate: IsoDate;
  availability: AvailabilitySettings;
  fixedCommitments: FixedCommitment[];
  /** Optional local cutoff; no free time is returned before (effectiveDate, effectiveMinute). */
  cutoff?: SchedulingCutoff;
  /** Optional temporary blocked intervals; only entries with active === true subtract time. */
  temporaryBlockedIntervals?: TemporaryBlockedInterval[];
  /**
   * Optional Week Rescue events. A blockedWindow is treated as active when
   * `event.status === "applied"` or `event.id === activeRescueEventId`
   * (for previewing candidate recovery options). Presentation-only `reason` is ignored.
   */
  rescueEvents?: WeekRescueEvent[];
  /** Optional event id whose blockedWindow should be treated as active while previewing. */
  activeRescueEventId?: EntityId;
}

export interface DayAvailability {
  date: IsoDate;
  dayOfWeek: DayOfWeek;
  isRestDay: boolean;
  /** Soft/hard activity cap preserved for Step 3 (`engine.ts`); does not trim clock slots here. */
  maxActivityMinutes?: number;
  /** Validated, sorted, non-overlapping usable windows for this day. */
  usableWindows: TimeRange[];
  /** True when cutoff removed part or all of this day's remaining open time. */
  cutoffApplied: boolean;
  /** Expanded locked sessions occurring on this day, sorted deterministically. */
  lockedSessions: (LockedCommitmentSession | ProtectedBreakSession)[];
  /** Merged, non-overlapping union of all blocked intervals applied to this day. */
  blockedIntervals: TimeRange[];
  /** Positive-length, non-overlapping open slots after subtracting blocked intervals & cutoff. */
  freeSlots: FreeSlot[];
  /** Exact non-double-counted partition summing to `usableMinutes`. */
  usableMinutes: number;
  fixedCommitmentMinutes: number;
  commitmentBufferMinutes: number;
  protectedBreakMinutes: number;
  temporaryBlockedMinutes: number;
  pastCutoffMinutes: number;
  remainingFreeMinutes: number;
}

export interface AvailabilityTotals {
  totalUsableMinutes: number;
  fixedCommitmentMinutes: number;
  commitmentBufferMinutes: number;
  protectedBreakMinutes: number;
  temporaryBlockedMinutes: number;
  pastCutoffMinutes: number;
  remainingFreeMinutes: number;
}

export type AvailabilityComputationResult =
  | {
      ok: true;
      weekStartDate: IsoDate;
      timezone: string;
      days: DayAvailability[];
      lockedSessions: (LockedCommitmentSession | ProtectedBreakSession)[];
      freeSlots: FreeSlot[];
      totals: AvailabilityTotals;
      warnings: ValidationIssue[];
    }
  | {
      ok: false;
      validation: ValidationResult;
    };

// ---------------------------------------------------------------------------
// Pure Interval & Recurrence Helpers
// ---------------------------------------------------------------------------

/** Returns true if a validated RecurrenceRule occurs on the given YYYY-MM-DD date. */
export function doesRecurrenceMatchDate(rule: RecurrenceRule, date: IsoDate): boolean {
  if (rule.excludedDates?.includes(date)) return false;
  if (rule.pattern === "once") return date === rule.startDate;
  if (date < rule.startDate) return false;
  if (rule.endDate !== undefined && date > rule.endDate) return false;
  return rule.daysOfWeek.includes(getDayOfWeek(date));
}

/**
 * Clamps a TimeRange plus optional before/after buffers to [0, 1440].
 * Returns null if the resulting interval would have zero or negative length.
 */
export function getEffectiveBlockedRange(
  range: TimeRange,
  bufferBeforeMinutes = 0,
  bufferAfterMinutes = 0
): TimeRange | null {
  const startMinute = Math.max(DAY_START_MINUTE, range.startMinute - Math.max(0, bufferBeforeMinutes));
  const endMinute = Math.min(DAY_END_MINUTE, range.endMinute + Math.max(0, bufferAfterMinutes));
  if (endMinute <= startMinute) return null;
  return { startMinute, endMinute };
}

/**
 * Non-stacking break rule before a FixedCommitment (`data-model.md` §3.2 rule 6):
 * use max(bufferBeforeMinutes, defaultBreakMinutes), never their sum.
 */
export function getRequiredGapBeforeCommitment(
  bufferBeforeMinutes: number | undefined,
  defaultBreakMinutes: number
): number {
  return Math.max(bufferBeforeMinutes ?? 0, Math.max(0, defaultBreakMinutes));
}

/**
 * Non-stacking break rule after a FixedCommitment (`data-model.md` §3.2 rule 6):
 * use max(bufferAfterMinutes, defaultBreakMinutes), never their sum.
 */
export function getRequiredGapAfterCommitment(
  bufferAfterMinutes: number | undefined,
  defaultBreakMinutes: number
): number {
  return Math.max(bufferAfterMinutes ?? 0, Math.max(0, defaultBreakMinutes));
}

/**
 * Pure interval union: clamps to [0, 1440], drops zero/negative-length ranges,
 * sorts deterministically, and merges overlapping or touching ranges.
 * Never mutates the input array or its items.
 */
export function mergeTimeRanges(ranges: readonly TimeRange[]): TimeRange[] {
  const normalized = ranges
    .map((r) => ({
      startMinute: Math.max(DAY_START_MINUTE, r.startMinute),
      endMinute: Math.min(DAY_END_MINUTE, r.endMinute),
    }))
    .filter((r) => r.endMinute > r.startMinute)
    .sort((a, b) => a.startMinute - b.startMinute || a.endMinute - b.endMinute);

  const merged: TimeRange[] = [];
  for (const current of normalized) {
    const previous = merged[merged.length - 1];
    if (!previous || current.startMinute > previous.endMinute) {
      merged.push({ ...current });
    } else if (current.endMinute > previous.endMinute) {
      previous.endMinute = current.endMinute;
    }
  }
  return merged;
}

/**
 * Pure interval intersection of two range collections (merged, non-overlapping).
 */
export function intersectTimeRanges(
  a: readonly TimeRange[],
  b: readonly TimeRange[]
): TimeRange[] {
  const mergedA = mergeTimeRanges(a);
  const mergedB = mergeTimeRanges(b);
  const result: TimeRange[] = [];

  let i = 0;
  let j = 0;
  while (i < mergedA.length && j < mergedB.length) {
    const startMinute = Math.max(mergedA[i].startMinute, mergedB[j].startMinute);
    const endMinute = Math.min(mergedA[i].endMinute, mergedB[j].endMinute);
    if (endMinute > startMinute) {
      result.push({ startMinute, endMinute });
    }
    if (mergedA[i].endMinute < mergedB[j].endMinute) {
      i++;
    } else {
      j++;
    }
  }
  return result;
}

/**
 * Pure interval subtraction (`base \ excluded`).
 * Returns sorted, non-overlapping, strictly positive-length TimeRanges inside [0, 1440].
 */
export function subtractTimeRanges(
  base: readonly TimeRange[],
  excluded: readonly TimeRange[]
): TimeRange[] {
  const mergedBase = mergeTimeRanges(base);
  const mergedExcluded = mergeTimeRanges(excluded);
  if (mergedBase.length === 0) return [];
  if (mergedExcluded.length === 0) return mergedBase;

  const result: TimeRange[] = [];
  let j = 0;

  for (const b of mergedBase) {
    let cursor = b.startMinute;

    while (j < mergedExcluded.length && mergedExcluded[j].endMinute <= cursor) {
      j++;
    }

    let k = j;
    while (k < mergedExcluded.length && mergedExcluded[k].startMinute < b.endMinute) {
      const ex = mergedExcluded[k];
      if (ex.startMinute > cursor) {
        result.push({ startMinute: cursor, endMinute: Math.min(ex.startMinute, b.endMinute) });
      }
      if (ex.endMinute > cursor) {
        cursor = ex.endMinute;
      }
      if (cursor >= b.endMinute) break;
      k++;
    }

    if (cursor < b.endMinute) {
      result.push({ startMinute: cursor, endMinute: b.endMinute });
    }
  }

  return result;
}

function sumMinutes(ranges: readonly TimeRange[]): number {
  let total = 0;
  for (const r of ranges) {
    total += r.endMinute - r.startMinute;
  }
  return total;
}

function compareLockedSessions(
  a: LockedCommitmentSession | ProtectedBreakSession,
  b: LockedCommitmentSession | ProtectedBreakSession
): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.timeRange.startMinute !== b.timeRange.startMinute) {
    return a.timeRange.startMinute - b.timeRange.startMinute;
  }
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

// ---------------------------------------------------------------------------
// Week Expansion Helpers (Confirmed Fixed Commitments & Protected Breaks)
// ---------------------------------------------------------------------------

/**
 * Expands confirmed FixedCommitments (including overnight linked segments)
 * for the 7 calendar days starting at `weekStartDate`.
 * Unconfirmed imports (`confirmed === false`) are excluded.
 */
export function expandFixedCommitmentsForWeek(
  weekStartDate: IsoDate,
  commitments: readonly FixedCommitment[]
): LockedCommitmentSession[] {
  const sessions: LockedCommitmentSession[] = [];

  for (let offset = 0; offset < 7; offset++) {
    const date = addDaysToIsoDate(weekStartDate, offset);
    const dayOfWeek = getDayOfWeek(date);

    for (const item of commitments) {
      if (!item.confirmed) continue;
      if (!doesRecurrenceMatchDate(item.recurrence, date)) continue;

      const session: LockedCommitmentSession = {
        id: `fix:${item.id}:${date}`,
        weekStartDate,
        date,
        dayOfWeek,
        timeRange: {
          startMinute: item.timeRange.startMinute,
          endMinute: item.timeRange.endMinute,
        },
        durationMinutes: item.timeRange.endMinute - item.timeRange.startMinute,
        title: item.title,
        sourceId: item.id,
        sourceType: "fixed_commitment",
        category: "fixed",
        isLocked: true,
        status: "scheduled",
        bufferBeforeMinutes: item.bufferBeforeMinutes ?? 0,
        bufferAfterMinutes: item.bufferAfterMinutes ?? 0,
        ...(item.overnightLink
          ? { linkedOccurrenceId: item.overnightLink.linkedOccurrenceId }
          : {}),
      };
      sessions.push(session);
    }
  }

  return sessions.sort(compareLockedSessions);
}

/**
 * Expands ProtectedBreaks for the 7 calendar days starting at `weekStartDate`.
 */
export function expandProtectedBreaksForWeek(
  weekStartDate: IsoDate,
  protectedBreaks: readonly ProtectedBreak[]
): ProtectedBreakSession[] {
  const sessions: ProtectedBreakSession[] = [];

  for (let offset = 0; offset < 7; offset++) {
    const date = addDaysToIsoDate(weekStartDate, offset);
    const dayOfWeek = getDayOfWeek(date);

    for (const brk of protectedBreaks) {
      if (!doesRecurrenceMatchDate(brk.recurrence, date)) continue;

      sessions.push({
        id: `brk:${brk.id}:${date}`,
        weekStartDate,
        date,
        dayOfWeek,
        timeRange: {
          startMinute: brk.timeRange.startMinute,
          endMinute: brk.timeRange.endMinute,
        },
        durationMinutes: brk.timeRange.endMinute - brk.timeRange.startMinute,
        title: brk.label,
        sourceId: brk.id,
        sourceType: "protected_break",
        category: "break",
        isLocked: true,
        status: "scheduled",
      });
    }
  }

  return sessions.sort(compareLockedSessions);
}

// ---------------------------------------------------------------------------
// Input Validation Helper for AvailabilityInput
// ---------------------------------------------------------------------------

const VALID_RESCUE_STATUSES = new Set(["pending", "applied", "dismissed", "reverted"]);

function validateRescueBlockedWindows(
  rescueEvents: WeekRescueEvent[] | undefined
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (rescueEvents === undefined) {
    return { valid: true, errors, warnings };
  }
  if (!Array.isArray(rescueEvents)) {
    errors.push({
      severity: "error",
      code: "INVALID_RESCUE_EVENTS",
      field: "rescueEvents",
      message: "rescueEvents must be an array.",
    });
    return { valid: false, errors, warnings };
  }

  rescueEvents.forEach((evt, idx) => {
    const field = `rescueEvents[${idx}]`;
    if (evt === null || typeof evt !== "object" || Array.isArray(evt)) {
      errors.push({
        severity: "error",
        code: "INVALID_RESCUE_EVENT",
        field,
        message: "WeekRescueEvent must be an object.",
      });
      return;
    }
    if (typeof evt.status !== "string" || !VALID_RESCUE_STATUSES.has(evt.status)) {
      errors.push({
        severity: "error",
        code: "INVALID_RESCUE_STATUS",
        field: `${field}.status`,
        message: 'WeekRescueEvent status must be "pending", "applied", "dismissed", or "reverted".',
      });
    }
    if (evt.blockedWindow !== undefined) {
      const bwField = `${field}.blockedWindow`;
      if (
        evt.blockedWindow === null ||
        typeof evt.blockedWindow !== "object" ||
        Array.isArray(evt.blockedWindow)
      ) {
        errors.push({
          severity: "error",
          code: "INVALID_BLOCKED_WINDOW",
          field: bwField,
          message: "blockedWindow must be an object with date, timeRange, and reason.",
        });
        return;
      }
      if (!isValidIsoDate(evt.blockedWindow.date)) {
        errors.push({
          severity: "error",
          code: "INVALID_DATE",
          field: `${bwField}.date`,
          message: `Invalid blockedWindow date "${String(evt.blockedWindow.date)}". Expected YYYY-MM-DD.`,
        });
      }
      if (typeof evt.blockedWindow.reason !== "string") {
        errors.push({
          severity: "error",
          code: "INVALID_BLOCKED_WINDOW_REASON",
          field: `${bwField}.reason`,
          message: "blockedWindow.reason must be a string.",
        });
      }
      const rangeRes = validateTimeRange(evt.blockedWindow.timeRange, `${bwField}.timeRange`);
      errors.push(...rangeRes.errors);
      warnings.push(...rangeRes.warnings);
    }
  });

  return { valid: errors.length === 0, errors, warnings };
}

function validateAvailabilityInput(input: AvailabilityInput): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return {
      valid: false,
      errors: [
        {
          severity: "error",
          code: "INVALID_INPUT",
          field: "input",
          message: "AvailabilityInput must be an object.",
        },
      ],
      warnings: [],
    };
  }

  const weekStartOk = isValidIsoDate(input.weekStartDate);
  if (!weekStartOk) {
    errors.push({
      severity: "error",
      code: "INVALID_DATE",
      field: "weekStartDate",
      message: `Invalid weekStartDate "${String(input.weekStartDate)}". Expected YYYY-MM-DD.`,
    });
  } else if (getDayOfWeek(input.weekStartDate) !== 0) {
    errors.push({
      severity: "error",
      code: "WEEK_START_NOT_MONDAY",
      field: "weekStartDate",
      message: `weekStartDate "${input.weekStartDate}" must be a Monday (dayOfWeek 0).`,
    });
  }

  const availRes = validateAvailabilitySettings(input.availability);
  errors.push(...availRes.errors);
  warnings.push(...availRes.warnings);

  const commitRes = validateFixedCommitments(
    input.fixedCommitments,
    weekStartOk ? input.weekStartDate : undefined
  );
  errors.push(...commitRes.errors);
  warnings.push(...commitRes.warnings);

  if (input.cutoff !== undefined) {
    const cutoffRes = validateSchedulingCutoff(input.cutoff);
    errors.push(...cutoffRes.errors);
    warnings.push(...cutoffRes.warnings);
  }

  if (input.temporaryBlockedIntervals !== undefined) {
    if (!Array.isArray(input.temporaryBlockedIntervals)) {
      errors.push({
        severity: "error",
        code: "INVALID_BLOCKED_INTERVALS",
        field: "temporaryBlockedIntervals",
        message: "temporaryBlockedIntervals must be an array.",
      });
    } else {
      input.temporaryBlockedIntervals.forEach((interval, idx) => {
        const res = validateTemporaryBlockedInterval(
          interval,
          `temporaryBlockedIntervals[${idx}]`
        );
        errors.push(...res.errors);
        warnings.push(...res.warnings);
      });
    }
  }

  const rescueRes = validateRescueBlockedWindows(input.rescueEvents);
  errors.push(...rescueRes.errors);
  warnings.push(...rescueRes.warnings);

  return { valid: errors.length === 0, errors, warnings };
}

// ---------------------------------------------------------------------------
// Main Entry Point
// ---------------------------------------------------------------------------

/**
 * Computes deterministic daily availability, expanded locked sessions,
 * merged blocked intervals, and open FreeSlots for a Monday–Sunday week.
 *
 * Returns `{ ok: false, validation }` if any validation error is present.
 * Never mutates inputs.
 */
export function computeWeekAvailability(
  input: AvailabilityInput
): AvailabilityComputationResult {
  const validation = validateAvailabilityInput(input);
  if (!validation.valid) {
    return { ok: false, validation };
  }

  const { weekStartDate, availability, fixedCommitments, cutoff } = input;

  // Expand locked occurrences once for the week
  const commitmentSessions = expandFixedCommitmentsForWeek(weekStartDate, fixedCommitments);
  const breakSessions = expandProtectedBreaksForWeek(weekStartDate, availability.protectedBreaks);

  // Collect active temporary & Week Rescue blocked windows indexed by date
  const tempBlockedByDate = new Map<IsoDate, TimeRange[]>();
  const addTempBlock = (date: IsoDate, range: TimeRange) => {
    const list = tempBlockedByDate.get(date) ?? [];
    list.push({ startMinute: range.startMinute, endMinute: range.endMinute });
    tempBlockedByDate.set(date, list);
  };

  if (input.temporaryBlockedIntervals) {
    for (const interval of input.temporaryBlockedIntervals) {
      if (interval.active) {
        addTempBlock(interval.date, interval.timeRange);
      }
    }
  }

  if (input.rescueEvents) {
    for (const event of input.rescueEvents) {
      const isActive =
        event.status === "applied" ||
        (event.status === "pending" &&
          input.activeRescueEventId !== undefined &&
          event.id === input.activeRescueEventId);
      if (isActive && event.blockedWindow) {
        addTempBlock(event.blockedWindow.date, event.blockedWindow.timeRange);
      }
    }
  }

  const dailyByDow = new Map(availability.dailyWindows.map((w) => [w.dayOfWeek, w]));

  const days: DayAvailability[] = [];
  const allLockedSessions: (LockedCommitmentSession | ProtectedBreakSession)[] = [];
  const allFreeSlots: FreeSlot[] = [];

  const totals: AvailabilityTotals = {
    totalUsableMinutes: 0,
    fixedCommitmentMinutes: 0,
    commitmentBufferMinutes: 0,
    protectedBreakMinutes: 0,
    temporaryBlockedMinutes: 0,
    pastCutoffMinutes: 0,
    remainingFreeMinutes: 0,
  };

  for (let offset = 0; offset < 7; offset++) {
    const date = addDaysToIsoDate(weekStartDate, offset);
    const dayOfWeek = getDayOfWeek(date);
    const dayConfig = dailyByDow.get(dayOfWeek)!;
    const usableWindows = mergeTimeRanges(dayConfig.usableWindows);

    const dayCommitments = commitmentSessions.filter((s) => s.date === date);
    const dayBreaks = breakSessions.filter((s) => s.date === date);
    const dayLocked = [...dayCommitments, ...dayBreaks].sort(compareLockedSessions);

    // 1. Confirmed fixed commitments (without buffers)
    const commitmentUnion = mergeTimeRanges(dayCommitments.map((s) => s.timeRange));
    const commitmentsInUsable = intersectTimeRanges(usableWindows, commitmentUnion);

    // 2. Commitment buffers (clamped to [0, 1440], excluding overlap with commitments)
    const commitmentWithBuffersRanges: TimeRange[] = [];
    for (const s of dayCommitments) {
      const eff = getEffectiveBlockedRange(
        s.timeRange,
        s.bufferBeforeMinutes,
        s.bufferAfterMinutes
      );
      if (eff) commitmentWithBuffersRanges.push(eff);
    }
    const commitmentWithBuffersUnion = mergeTimeRanges(commitmentWithBuffersRanges);
    const bufferOnlyInUsable = subtractTimeRanges(
      intersectTimeRanges(usableWindows, commitmentWithBuffersUnion),
      commitmentsInUsable
    );

    // 3. Protected breaks (excluding overlap with commitments + buffers)
    const breakUnion = mergeTimeRanges(dayBreaks.map((s) => s.timeRange));
    const breaksInUsable = subtractTimeRanges(
      intersectTimeRanges(usableWindows, breakUnion),
      commitmentWithBuffersUnion
    );

    // 4. Active temporary & Week Rescue blocked windows (excluding prior layers)
    const priorBlockedUnion = mergeTimeRanges([
      ...commitmentWithBuffersUnion,
      ...breakUnion,
    ]);
    const tempUnion = mergeTimeRanges(tempBlockedByDate.get(date) ?? []);
    const tempInUsable = subtractTimeRanges(
      intersectTimeRanges(usableWindows, tempUnion),
      priorBlockedUnion
    );

    // Combined blocked union for this day (no double counting)
    const blockedIntervals = mergeTimeRanges([...priorBlockedUnion, ...tempUnion]);

    // Raw open time before cutoff
    const openBeforeCutoff = subtractTimeRanges(usableWindows, blockedIntervals);

    // 5. Apply optional local cutoff (never return free slots in the past)
    let cutoffApplied = false;
    let cutoffRange: TimeRange[] = [];
    if (cutoff) {
      if (cutoff.effectiveDate > date) {
        cutoffApplied = openBeforeCutoff.length > 0;
        cutoffRange = [{ startMinute: DAY_START_MINUTE, endMinute: DAY_END_MINUTE }];
      } else if (cutoff.effectiveDate === date && cutoff.effectiveMinute > DAY_START_MINUTE) {
        const clampedMinute: MinuteOfDay = Math.min(DAY_END_MINUTE, cutoff.effectiveMinute);
        cutoffRange = [{ startMinute: DAY_START_MINUTE, endMinute: clampedMinute }];
        const trimmed = intersectTimeRanges(openBeforeCutoff, cutoffRange);
        cutoffApplied = trimmed.length > 0;
      }
    }

    const pastCutoffInOpen = intersectTimeRanges(openBeforeCutoff, cutoffRange);
    const remainingRanges = subtractTimeRanges(openBeforeCutoff, cutoffRange);

    const freeSlots: FreeSlot[] = remainingRanges.map((timeRange) => ({
      date,
      dayOfWeek,
      timeRange,
      durationMinutes: timeRange.endMinute - timeRange.startMinute,
      isRestDay: dayConfig.isPreferredRestDay,
    }));

    const dayMetrics = {
      usableMinutes: sumMinutes(usableWindows),
      fixedCommitmentMinutes: sumMinutes(commitmentsInUsable),
      commitmentBufferMinutes: sumMinutes(bufferOnlyInUsable),
      protectedBreakMinutes: sumMinutes(breaksInUsable),
      temporaryBlockedMinutes: sumMinutes(tempInUsable),
      pastCutoffMinutes: sumMinutes(pastCutoffInOpen),
      remainingFreeMinutes: sumMinutes(remainingRanges),
    };

    totals.totalUsableMinutes += dayMetrics.usableMinutes;
    totals.fixedCommitmentMinutes += dayMetrics.fixedCommitmentMinutes;
    totals.commitmentBufferMinutes += dayMetrics.commitmentBufferMinutes;
    totals.protectedBreakMinutes += dayMetrics.protectedBreakMinutes;
    totals.temporaryBlockedMinutes += dayMetrics.temporaryBlockedMinutes;
    totals.pastCutoffMinutes += dayMetrics.pastCutoffMinutes;
    totals.remainingFreeMinutes += dayMetrics.remainingFreeMinutes;

    allLockedSessions.push(...dayLocked);
    allFreeSlots.push(...freeSlots);

    days.push({
      date,
      dayOfWeek,
      isRestDay: dayConfig.isPreferredRestDay,
      ...(dayConfig.maxActivityMinutes !== undefined
        ? { maxActivityMinutes: dayConfig.maxActivityMinutes }
        : {}),
      usableWindows,
      cutoffApplied,
      lockedSessions: dayLocked,
      blockedIntervals,
      freeSlots,
      ...dayMetrics,
    });
  }

  return {
    ok: true,
    weekStartDate,
    timezone: availability.timezone,
    days,
    lockedSessions: allLockedSessions.sort(compareLockedSessions),
    freeSlots: allFreeSlots,
    totals,
    warnings: validation.warnings,
  };
}
