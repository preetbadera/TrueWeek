/**
 * TrueWeek Scheduling Engine — Pure "Can I Say Yes?" Simulation Engine
 *
 * Pure, deterministic, non-mutating, browser-safe what-if simulator.
 * Reuses the existing deterministic scheduler (`scheduleWeek`,
 * `selectPreservedSessions`, `computeWeekAvailability`, `subtractTimeRanges`,
 * `validateFixedCommitments`) and Week Rescue comparison helpers
 * (`computeScheduleDiff`, `measureRemainingFreeMinutesFromCutoff`,
 * `measureLateEveningMinutes`, `measureRestDayMinutes`).
 *
 * Guarantees:
 * - Zero writes to localStorage, PostgreSQL, schedule history, or Week Rescue events.
 * - Never mutates caller inputs, baseline schedules, fingerprints, or versions.
 * - Zero alternative-time search in this step (single-slot simulation only).
 * - Zero Node.js APIs or external dependencies.
 */

import { computeWeekAvailability, subtractTimeRanges } from "./availability";
import { scheduleWeek, selectPreservedSessions } from "./engine";
import {
  computeScheduleDiff,
  measureLateEveningMinutes,
  measureRemainingFreeMinutesFromCutoff,
  measureRestDayMinutes,
} from "./rescue";
import type {
  ActivityScheduledSession,
  ConstraintsFingerprint,
  EntityId,
  FixedCommitment,
  FixedCommitmentType,
  IsoDate,
  MinuteOfDay,
  ScheduleDiff,
  SchedulerInput,
  SchedulingCutoff,
  TemporaryBlockedInterval,
  TimeRange,
  ValidationIssue,
  ValidationResult,
  WeeklySchedule,
  WeekRescueEvent,
} from "./types";
import {
  addDaysToIsoDate,
  doTimeRangesOverlap,
  isValidIsoDate,
  validateFixedCommitments,
  validateSchedulerInput,
  validateTimeRange,
} from "./validate";

// ---------------------------------------------------------------------------
// Public Types (Strictly Serializable)
// ---------------------------------------------------------------------------

export interface ProposedCommitment {
  /** Optional display title (defaults to "Proposed commitment"). */
  title?: string;
  /** Optional commitment type (defaults to "other"). */
  type?: FixedCommitmentType;
  /** Local date inside the active Monday–Sunday week (YYYY-MM-DD). */
  date: IsoDate;
  /** Same-day time range: integer 0 <= startMinute < endMinute <= 1440. */
  timeRange: TimeRange;
  /** Optional non-negative travel/setup buffer before start (minutes). */
  bufferBeforeMinutes?: number;
  /** Optional non-negative travel/wrap-up buffer after end (minutes). */
  bufferAfterMinutes?: number;
}

export interface SimulateCommitmentInput {
  /** Current authoritative baseline schedule (never mutated). */
  baselineSchedule: WeeklySchedule;
  /** Current scheduling inputs matching baselineSchedule (never mutated). */
  schedulerInput: SchedulerInput;
  /** Optional existing Week Rescue events (only status === "applied" block time). */
  rescueEvents?: readonly WeekRescueEvent[];
  /** Proposed one-off same-day commitment to test hypothetically. */
  proposed: ProposedCommitment;
  /** Optional current local date/time in schedulerInput.availability.timezone. */
  now?: {
    date: IsoDate;
    minute: MinuteOfDay;
  };
  /** Optional canonical fingerprint to detect stale baselines from server layer. */
  expectedFingerprint?: ConstraintsFingerprint;
  /** Optional explicit stale flag (e.g. workspace.needsRecalculation). */
  isBaselineStale?: boolean;
}

export type CommitmentVerdict = "fits" | "fits_with_tradeoffs" | "cant_fit";

export type CommitmentVerdictLabel =
  | "Yes, it fits"
  | "Yes, with trade-offs"
  | "Can't fit cleanly";

export interface SimulationConflict {
  kind:
    | "fixed_commitment"
    | "protected_break"
    | "blocked_window"
    | "outside_availability";
  id: EntityId;
  title: string;
  date: IsoDate;
  timeRange: TimeRange;
}

export interface ShortfallChange {
  activityId: EntityId;
  activityTitle: string;
  targetMode: "fixed" | "minimum" | "flexible";
  previousShortfallMinutes: number;
  simulatedShortfallMinutes: number;
  addedShortfallMinutes: number;
}

export interface DeadlineRiskChange {
  activityId: EntityId;
  activityTitle: string;
  dueDate: IsoDate;
  targetMode: "fixed" | "minimum" | "flexible";
  previousShortfallMinutes: number;
  simulatedShortfallMinutes: number;
  addedShortfallMinutes: number;
}

export interface FlexibleWorkReduction {
  activityId: EntityId;
  activityTitle: string;
  targetMode: "minimum" | "flexible";
  beforeMinutes: number;
  afterMinutes: number;
  reducedMinutes: number;
}

export interface SimulationSuccess {
  ok: true;
  /** True only when there are zero hard conflicts and zero fixed/min/deadline regressions. */
  fits: boolean;
  verdict: CommitmentVerdict;
  /** Simple user-facing verdict label (no raw scores or internal severity terms). */
  verdictLabel: CommitmentVerdictLabel;
  /** Concise single-sentence plain-English explanation of the outcome. */
  summary: string;
  proposed: {
    title: string;
    type: FixedCommitmentType;
    date: IsoDate;
    timeRange: TimeRange;
    durationMinutes: number;
  };
  conflicts: SimulationConflict[];
  newShortfalls: ShortfallChange[];
  increasedShortfalls: ShortfallChange[];
  fixedShortfallAddedMinutes: number;
  minimumShortfallAddedMinutes: number;
  flexibleShortfallAddedMinutes: number;
  deadlineRisks: DeadlineRiskChange[];
  flexibleReductions: FlexibleWorkReduction[];
  flexibleMinutesReduced: number;
  freeTimeReducedMinutes: number;
  lateEveningMinutesAdded: number;
  restDayMinutesAdded: number;
  diff: ScheduleDiff;
  warnings: ValidationIssue[];
}

export interface SimulationFailure {
  ok: false;
  validation: ValidationResult;
}

export type SimulateCommitmentResult = SimulationSuccess | SimulationFailure;

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

const VERDICT_LABEL: Record<CommitmentVerdict, CommitmentVerdictLabel> = {
  fits: "Yes, it fits",
  fits_with_tradeoffs: "Yes, with trade-offs",
  cant_fit: "Can't fit cleanly",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getActivitySessions(schedule: WeeklySchedule): ActivityScheduledSession[] {
  return schedule.sessions.filter(
    (s): s is ActivityScheduledSession =>
      s.sourceType === "activity" && s.status !== "cancelled_by_student"
  );
}

function isCutoffLater(a: SchedulingCutoff, b: SchedulingCutoff): boolean {
  if (a.effectiveDate !== b.effectiveDate) return a.effectiveDate > b.effectiveDate;
  return a.effectiveMinute > b.effectiveMinute;
}

function resolveSimulationCutoff(params: {
  weekStartDate: IsoDate;
  weekEndDate: IsoDate;
  existingCutoff?: SchedulingCutoff;
  now?: { date: IsoDate; minute: MinuteOfDay };
}): SchedulingCutoff | undefined {
  const { weekStartDate, weekEndDate, existingCutoff, now } = params;
  if (!now || now.date < weekStartDate || now.date > weekEndDate) {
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

function mergeAppliedRescueBlocks(
  tempBlocks: readonly TemporaryBlockedInterval[] | undefined,
  rescueEvents: readonly WeekRescueEvent[] | undefined
): TemporaryBlockedInterval[] {
  const merged: TemporaryBlockedInterval[] = (tempBlocks ?? []).map((item) => ({
    date: item.date,
    timeRange: { ...item.timeRange },
    active: item.active,
    ...(item.reason !== undefined ? { reason: item.reason } : {}),
  }));
  for (const evt of rescueEvents ?? []) {
    if (evt.status === "applied" && evt.blockedWindow) {
      merged.push({
        date: evt.blockedWindow.date,
        timeRange: { ...evt.blockedWindow.timeRange },
        active: true,
        reason: evt.blockedWindow.reason,
      });
    }
  }
  return merged;
}

function formatMinutesPlain(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function buildSummaryText(params: {
  verdict: CommitmentVerdict;
  conflicts: readonly SimulationConflict[];
  fixedShortfallAddedMinutes: number;
  minimumShortfallAddedMinutes: number;
  flexibleShortfallAddedMinutes: number;
  deadlineRisks: readonly DeadlineRiskChange[];
  flexibleMinutesReduced: number;
  freeTimeReducedMinutes: number;
  lateEveningMinutesAdded: number;
  restDayMinutesAdded: number;
  diff: ScheduleDiff;
}): string {
  const {
    verdict,
    conflicts,
    fixedShortfallAddedMinutes,
    minimumShortfallAddedMinutes,
    flexibleShortfallAddedMinutes,
    deadlineRisks,
    flexibleMinutesReduced,
    freeTimeReducedMinutes,
    lateEveningMinutesAdded,
    restDayMinutesAdded,
    diff,
  } = params;

  if (verdict === "cant_fit") {
    const reasons: string[] = [];
    if (conflicts.length > 0) {
      const first = conflicts[0];
      const more = conflicts.length > 1 ? ` and ${conflicts.length - 1} more` : "";
      if (first.kind === "outside_availability") {
        reasons.push(`falls outside your available hours${more}`);
      } else {
        reasons.push(`overlaps ${first.title}${more}`);
      }
    }
    if (deadlineRisks.length > 0) {
      reasons.push(
        `puts ${deadlineRisks[0].activityTitle} short before its deadline`
      );
    }
    if (fixedShortfallAddedMinutes > 0) {
      reasons.push(`leaves ${formatMinutesPlain(fixedShortfallAddedMinutes)} of fixed work unscheduled`);
    }
    if (minimumShortfallAddedMinutes > 0) {
      reasons.push(`drops ${formatMinutesPlain(minimumShortfallAddedMinutes)} below minimum targets`);
    }
    return `Can't fit cleanly — ${reasons.join(", ")}.`;
  }

  if (verdict === "fits_with_tradeoffs") {
    const notes: string[] = [];
    const moved = diff.movedSessions.length;
    const shortened = diff.shortenedSessions.length;
    if (moved > 0) notes.push(`moves ${moved} ${moved === 1 ? "session" : "sessions"}`);
    if (shortened > 0) notes.push(`shortens ${shortened} ${shortened === 1 ? "session" : "sessions"}`);
    if (flexibleShortfallAddedMinutes > 0) {
      notes.push(`leaves ${formatMinutesPlain(flexibleShortfallAddedMinutes)} flexible work short`);
    } else if (flexibleMinutesReduced > 0) {
      notes.push(`reduces flexible work by ${formatMinutesPlain(flexibleMinutesReduced)}`);
    }
    if (lateEveningMinutesAdded > 0) {
      notes.push(`adds ${formatMinutesPlain(lateEveningMinutesAdded)} late in the evening`);
    }
    if (restDayMinutesAdded > 0) {
      notes.push(`adds ${formatMinutesPlain(restDayMinutesAdded)} on a rest day`);
    }
    if (notes.length === 0 && freeTimeReducedMinutes > 0) {
      notes.push(`uses ${formatMinutesPlain(freeTimeReducedMinutes)} of open free time`);
    }
    return `Fits with trade-offs — ${notes.join(", ")}.`;
  }

  return freeTimeReducedMinutes > 0
    ? `Fits without moving any sessions or creating shortfalls (${formatMinutesPlain(freeTimeReducedMinutes)} less open time).`
    : "Fits without moving any sessions or creating shortfalls.";
}

function makeValidationError(
  code: string,
  field: string,
  message: string,
  warnings: ValidationIssue[] = []
): SimulationFailure {
  return {
    ok: false,
    validation: {
      valid: false,
      errors: [{ severity: "error", code, field, message }],
      warnings,
    },
  };
}

// ---------------------------------------------------------------------------
// Main Pure Entry Point
// ---------------------------------------------------------------------------

/**
 * Simulates adding a single hypothetical same-day commitment without mutating
 * caller inputs, baseline schedules, history, or any persistent store.
 */
export function simulateCommitment(
  input: SimulateCommitmentInput
): SimulateCommitmentResult {
  if (!isRecord(input)) {
    return makeValidationError(
      "INVALID_INPUT",
      "input",
      "SimulateCommitmentInput must be an object."
    );
  }

  // 1. Require a valid, non-stale baseline schedule
  const baseline = input.baselineSchedule;
  if (
    !isRecord(baseline) ||
    !Array.isArray(baseline.sessions) ||
    !Array.isArray(baseline.freeSlots) ||
    !Array.isArray(baseline.activitySummaries) ||
    !Array.isArray(baseline.shortfalls) ||
    !isValidIsoDate(baseline.weekStartDate)
  ) {
    return makeValidationError(
      "MISSING_BASELINE",
      "baselineSchedule",
      "A valid baseline WeeklySchedule is required before running a simulation."
    );
  }

  if (input.isBaselineStale === true) {
    return makeValidationError(
      "STALE_BASELINE",
      "baselineSchedule",
      "Your baseline schedule is out of date. Regenerate your week before checking a new commitment."
    );
  }

  if (
    input.expectedFingerprint !== undefined &&
    baseline.constraintsFingerprint !== input.expectedFingerprint
  ) {
    return makeValidationError(
      "STALE_BASELINE",
      "baselineSchedule.constraintsFingerprint",
      "Your inputs changed since this schedule was generated. Regenerate your week first."
    );
  }

  // 2. Validate base scheduler inputs
  const baseValidation = validateSchedulerInput(input.schedulerInput);
  if (!baseValidation.valid) {
    return { ok: false, validation: baseValidation };
  }

  if (baseline.weekStartDate !== input.schedulerInput.weekStartDate) {
    return makeValidationError(
      "WEEK_MISMATCH",
      "baselineSchedule.weekStartDate",
      "baselineSchedule.weekStartDate must match schedulerInput.weekStartDate.",
      baseValidation.warnings
    );
  }

  const weekStartDate = input.schedulerInput.weekStartDate;
  const weekEndDate = addDaysToIsoDate(weekStartDate, 6);

  // 3. Validate optional `now`
  if (input.now !== undefined) {
    if (
      !isRecord(input.now) ||
      !isValidIsoDate(input.now.date) ||
      typeof input.now.minute !== "number" ||
      !Number.isFinite(input.now.minute) ||
      input.now.minute < 0 ||
      input.now.minute > 1440
    ) {
      return makeValidationError(
        "INVALID_NOW",
        "now",
        "now must include a valid YYYY-MM-DD date and minute in 0..1440.",
        baseValidation.warnings
      );
    }
  }

  // 4. Validate proposed same-day commitment
  const proposed = input.proposed;
  if (!isRecord(proposed)) {
    return makeValidationError(
      "INVALID_PROPOSED_COMMITMENT",
      "proposed",
      "Proposed commitment must be an object.",
      baseValidation.warnings
    );
  }

  if (!isValidIsoDate(proposed.date)) {
    return makeValidationError(
      "INVALID_DATE",
      "proposed.date",
      `Invalid proposed date "${String(proposed.date)}". Expected YYYY-MM-DD.`,
      baseValidation.warnings
    );
  }

  if (proposed.date < weekStartDate || proposed.date > weekEndDate) {
    return makeValidationError(
      "DATE_OUTSIDE_WEEK",
      "proposed.date",
      `Proposed date "${proposed.date}" must fall inside the active week (${weekStartDate} to ${weekEndDate}).`,
      baseValidation.warnings
    );
  }

  const timeRangeValidation = validateTimeRange(
    proposed.timeRange,
    "proposed.timeRange"
  );
  if (!timeRangeValidation.valid) {
    return {
      ok: false,
      validation: {
        valid: false,
        errors: timeRangeValidation.errors,
        warnings: [...baseValidation.warnings, ...timeRangeValidation.warnings],
      },
    };
  }

  if (
    proposed.bufferBeforeMinutes !== undefined &&
    (!Number.isInteger(proposed.bufferBeforeMinutes) ||
      proposed.bufferBeforeMinutes < 0)
  ) {
    return makeValidationError(
      "INVALID_BUFFER",
      "proposed.bufferBeforeMinutes",
      "bufferBeforeMinutes must be a non-negative integer.",
      baseValidation.warnings
    );
  }

  if (
    proposed.bufferAfterMinutes !== undefined &&
    (!Number.isInteger(proposed.bufferAfterMinutes) ||
      proposed.bufferAfterMinutes < 0)
  ) {
    return makeValidationError(
      "INVALID_BUFFER",
      "proposed.bufferAfterMinutes",
      "bufferAfterMinutes must be a non-negative integer.",
      baseValidation.warnings
    );
  }

  // 5. Respect effective planning cutoff & reject elapsed proposed commitments
  const effectiveCutoff = resolveSimulationCutoff({
    weekStartDate,
    weekEndDate,
    existingCutoff: input.schedulerInput.cutoff,
    now: input.now,
  });

  if (effectiveCutoff) {
    if (
      proposed.date < effectiveCutoff.effectiveDate ||
      (proposed.date === effectiveCutoff.effectiveDate &&
        proposed.timeRange.startMinute < effectiveCutoff.effectiveMinute)
    ) {
      return makeValidationError(
        "COMMITMENT_IN_PAST",
        "proposed",
        "Cannot simulate a commitment starting in elapsed time. Choose an upcoming slot.",
        baseValidation.warnings
      );
    }
  }

  // 6. Deep-clone inputs immutably before adding the hypothetical commitment
  const clonedBaseline = structuredClone(baseline);
  const clonedInput = structuredClone(input.schedulerInput);
  const clonedRescueEvents = input.rescueEvents
    ? structuredClone(input.rescueEvents)
    : undefined;
  const mergedTempBlocks = mergeAppliedRescueBlocks(
    clonedInput.temporaryBlockedIntervals,
    clonedRescueEvents
  );

  const proposedTitle =
    typeof proposed.title === "string" && proposed.title.trim().length > 0
      ? proposed.title.trim()
      : "Proposed commitment";
  const proposedType: FixedCommitmentType = proposed.type ?? "other";
  const proposedRange: TimeRange = {
    startMinute: proposed.timeRange.startMinute,
    endMinute: proposed.timeRange.endMinute,
  };

  const proposedCommitment: FixedCommitment = {
    id: "whatif:proposed",
    title: proposedTitle,
    type: proposedType,
    recurrence: {
      pattern: "once",
      startDate: proposed.date,
    },
    timeRange: proposedRange,
    ...(proposed.bufferBeforeMinutes !== undefined
      ? { bufferBeforeMinutes: proposed.bufferBeforeMinutes }
      : {}),
    ...(proposed.bufferAfterMinutes !== undefined
      ? { bufferAfterMinutes: proposed.bufferAfterMinutes }
      : {}),
    source: "manual",
    confirmed: true,
    isLocked: true,
    createdAt: clonedBaseline.generatedAt,
    updatedAt: clonedBaseline.generatedAt,
  };

  const simulatedCommitments = [
    ...clonedInput.fixedCommitments,
    proposedCommitment,
  ];

  // Validate combined commitments (catches structural errors + overlap warnings)
  const commitValidation = validateFixedCommitments(
    simulatedCommitments,
    weekStartDate
  );
  if (!commitValidation.valid) {
    return {
      ok: false,
      validation: {
        valid: false,
        errors: commitValidation.errors,
        warnings: [...baseValidation.warnings, ...commitValidation.warnings],
      },
    };
  }

  // 7. Detect hard conflicts:
  //    - outside the day's usableWindows (or empty/missing usableWindows)
  //    - confirmed FixedCommitments and ProtectedBreaks
  //    - active temporaryBlockedIntervals
  //    - applied WeekRescueEvent.blockedWindow (dismissed/reverted/pending ignored)
  const baseAvail = computeWeekAvailability({
    weekStartDate,
    availability: clonedInput.availability,
    fixedCommitments: clonedInput.fixedCommitments,
    cutoff: effectiveCutoff,
    temporaryBlockedIntervals: mergedTempBlocks,
  });
  if (!baseAvail.ok) {
    return { ok: false, validation: baseAvail.validation };
  }

  const conflicts: SimulationConflict[] = [];
  const seenConflictKeys = new Set<string>();
  const pushConflict = (conflict: SimulationConflict) => {
    const key = `${conflict.kind}::${conflict.id}::${conflict.date}`;
    if (seenConflictKeys.has(key)) return;
    seenConflictKeys.add(key);
    conflicts.push(conflict);
  };

  const dayAvail = baseAvail.days.find((d) => d.date === proposed.date);

  if (!dayAvail || dayAvail.usableWindows.length === 0) {
    pushConflict({
      kind: "outside_availability",
      id: `outside:${proposed.date}:${proposedRange.startMinute}-${proposedRange.endMinute}`,
      title: "Outside your available hours",
      date: proposed.date,
      timeRange: { ...proposedRange },
    });
  } else {
    const uncovered = subtractTimeRanges([proposedRange], dayAvail.usableWindows);
    for (const gap of uncovered) {
      pushConflict({
        kind: "outside_availability",
        id: `outside:${proposed.date}:${gap.startMinute}-${gap.endMinute}`,
        title: "Outside your available hours",
        date: proposed.date,
        timeRange: { ...gap },
      });
    }

    for (const locked of dayAvail.lockedSessions) {
      if (!doTimeRangesOverlap(proposedRange, locked.timeRange)) continue;
      pushConflict({
        kind: locked.sourceType,
        id: locked.sourceId,
        title: locked.title,
        date: locked.date,
        timeRange: { ...locked.timeRange },
      });
    }
  }

  for (const blk of clonedInput.temporaryBlockedIntervals ?? []) {
    if (!blk.active || blk.date !== proposed.date) continue;
    if (!doTimeRangesOverlap(proposedRange, blk.timeRange)) continue;
    pushConflict({
      kind: "blocked_window",
      id: `temp:${blk.date}:${blk.timeRange.startMinute}-${blk.timeRange.endMinute}`,
      title:
        typeof blk.reason === "string" && blk.reason.trim().length > 0
          ? blk.reason.trim()
          : "Blocked time",
      date: blk.date,
      timeRange: { ...blk.timeRange },
    });
  }

  for (const evt of clonedRescueEvents ?? []) {
    if (evt.status !== "applied" || !evt.blockedWindow) continue;
    if (evt.blockedWindow.date !== proposed.date) continue;
    if (!doTimeRangesOverlap(proposedRange, evt.blockedWindow.timeRange)) continue;
    pushConflict({
      kind: "blocked_window",
      id: `rescue:${evt.id}`,
      title:
        typeof evt.blockedWindow.reason === "string" &&
        evt.blockedWindow.reason.trim().length > 0
          ? evt.blockedWindow.reason.trim()
          : evt.triggerSummary.trim() || "Blocked time",
      date: evt.blockedWindow.date,
      timeRange: { ...evt.blockedWindow.timeRange },
    });
  }

  // 8. Preserve historical + unaffected future sessions and run existing scheduler
  const preservedSessions = selectPreservedSessions({
    previousSchedule: clonedBaseline,
    weekStartDate,
    availability: clonedInput.availability,
    fixedCommitments: simulatedCommitments,
    activities: clonedInput.activities,
    progress: clonedInput.progress,
    priorProgressTotals: clonedInput.priorProgressTotals,
    cutoff: effectiveCutoff,
    temporaryBlockedIntervals: mergedTempBlocks,
    preserveUnaffectedFuture: true,
  });

  const simResult = scheduleWeek({
    weekStartDate,
    availability: clonedInput.availability,
    fixedCommitments: simulatedCommitments,
    activities: clonedInput.activities,
    progress: clonedInput.progress,
    priorProgressTotals: clonedInput.priorProgressTotals,
    cutoff: effectiveCutoff,
    temporaryBlockedIntervals: mergedTempBlocks,
    preservedSessions,
    scheduleId: clonedBaseline.id,
    version: clonedBaseline.version,
    generatedAt: clonedBaseline.generatedAt,
    generatedBy: clonedBaseline.generatedBy,
  });

  if (!simResult.ok) {
    return { ok: false, validation: simResult.validation };
  }

  const simulated = simResult.schedule;

  // 9. Compare baseline vs simulated schedule using existing Week Rescue helpers
  const diff = computeScheduleDiff(clonedBaseline, simulated);

  const baseShortfallById = new Map(
    clonedBaseline.shortfalls.map((s) => [s.activityId, s.shortfallMinutes])
  );
  const simShortfallById = new Map(
    simulated.shortfalls.map((s) => [s.activityId, s.shortfallMinutes])
  );

  const newShortfalls: ShortfallChange[] = [];
  const increasedShortfalls: ShortfallChange[] = [];
  let fixedShortfallAddedMinutes = 0;
  let minimumShortfallAddedMinutes = 0;
  let flexibleShortfallAddedMinutes = 0;

  const baseSumById = new Map(
    clonedBaseline.activitySummaries.map((s) => [s.activityId, s])
  );
  const simSumById = new Map(
    simulated.activitySummaries.map((s) => [s.activityId, s])
  );
  const activityById = new Map(
    clonedInput.activities.map((a) => [a.id, a])
  );

  // Computes added shortfall strictly below a minimum target's minimumValue
  // (effort reduced above minimumValue is flexible stretch reduction, not a floor miss).
  const getBelowMinimumAdded = (activityId: EntityId, addedShortfall: number): number => {
    const act = activityById.get(activityId);
    const baseSum = baseSumById.get(activityId);
    const simSum = simSumById.get(activityId);
    if (!act || !baseSum || !simSum || act.target.mode !== "minimum") return 0;
    if (simSum.hitMinimum) return 0;
    if (act.target.period === "daily" || simSum.minimumMinutes === undefined) {
      return addedShortfall;
    }
    const remainingMinBefore = Math.max(0, simSum.minimumMinutes - baseSum.completedMinutes);
    const remainingMinAfter = Math.max(0, simSum.minimumMinutes - simSum.completedMinutes);
    const belowBefore = Math.max(0, remainingMinBefore - baseSum.scheduledMinutes);
    const belowAfter = Math.max(0, remainingMinAfter - simSum.scheduledMinutes);
    return Math.min(addedShortfall, Math.max(0, belowAfter - belowBefore));
  };

  for (const simSf of simulated.shortfalls) {
    const prev = baseShortfallById.get(simSf.activityId) ?? 0;
    const added = simSf.shortfallMinutes - prev;
    if (added <= 0) continue;

    const change: ShortfallChange = {
      activityId: simSf.activityId,
      activityTitle: simSf.activityTitle,
      targetMode: simSf.targetMode,
      previousShortfallMinutes: prev,
      simulatedShortfallMinutes: simSf.shortfallMinutes,
      addedShortfallMinutes: added,
    };
    if (prev === 0) newShortfalls.push(change);
    else increasedShortfalls.push(change);

    if (simSf.targetMode === "fixed") {
      fixedShortfallAddedMinutes += added;
    } else if (simSf.targetMode === "minimum") {
      const belowMinAdded = getBelowMinimumAdded(simSf.activityId, added);
      minimumShortfallAddedMinutes += belowMinAdded;
      flexibleShortfallAddedMinutes += Math.max(0, added - belowMinAdded);
    } else {
      flexibleShortfallAddedMinutes += added;
    }
  }

  // Deadline risks: deadline-based activities due within this week with added shortfall
  const deadlineRisks: DeadlineRiskChange[] = [];
  for (const act of clonedInput.activities) {
    if (act.status !== "active" || !act.isDeadlineBased || !act.dueDate) continue;
    if (act.dueDate > weekEndDate) continue;
    const prev = baseShortfallById.get(act.id) ?? 0;
    const sim = simShortfallById.get(act.id) ?? 0;
    if (sim > prev) {
      deadlineRisks.push({
        activityId: act.id,
        activityTitle: act.title,
        dueDate: act.dueDate,
        targetMode: act.target.mode,
        previousShortfallMinutes: prev,
        simulatedShortfallMinutes: sim,
        addedShortfallMinutes: sim - prev,
      });
    }
  }

  // Reduced flexible work (separating above-minimum stretch trim from minimum shortfall)
  const flexibleReductions: FlexibleWorkReduction[] = [];
  let flexibleMinutesReduced = 0;

  for (const act of clonedInput.activities) {
    if (act.status !== "active") continue;
    if (act.target.mode !== "flexible" && act.target.mode !== "minimum") continue;
    const beforeMinutes = baseSumById.get(act.id)?.scheduledMinutes ?? 0;
    const afterMinutes = simSumById.get(act.id)?.scheduledMinutes ?? 0;
    if (afterMinutes < beforeMinutes) {
      const totalReduced = beforeMinutes - afterMinutes;
      const stretchReduced =
        act.target.mode === "minimum"
          ? Math.max(0, totalReduced - getBelowMinimumAdded(act.id, totalReduced))
          : totalReduced;
      if (stretchReduced > 0) {
        flexibleReductions.push({
          activityId: act.id,
          activityTitle: act.title,
          targetMode: act.target.mode,
          beforeMinutes,
          afterMinutes,
          reducedMinutes: stretchReduced,
        });
        flexibleMinutesReduced += stretchReduced;
      }
    }
  }

  // Same-horizon remaining open free time, late-evening, and rest-day deltas
  const horizonDate = effectiveCutoff?.effectiveDate ?? weekStartDate;
  const horizonMinute = effectiveCutoff?.effectiveMinute ?? 0;
  const baseFree = measureRemainingFreeMinutesFromCutoff(
    clonedBaseline.freeSlots,
    horizonDate,
    horizonMinute
  );
  const simFree = measureRemainingFreeMinutesFromCutoff(
    simulated.freeSlots,
    horizonDate,
    horizonMinute
  );
  const freeTimeReducedMinutes = Math.max(0, baseFree - simFree);

  const restDays = new Set<number>(
    clonedInput.availability.dailyWindows
      .filter((w) => w.isPreferredRestDay)
      .map((w) => w.dayOfWeek)
  );
  const lateStart = clonedInput.availability.lateEveningStartMinute;
  const baseActs = getActivitySessions(clonedBaseline);
  const simActs = getActivitySessions(simulated);

  const lateEveningMinutesAdded = Math.max(
    0,
    measureLateEveningMinutes(simActs, lateStart) -
      measureLateEveningMinutes(baseActs, lateStart)
  );
  const restDayMinutesAdded = Math.max(
    0,
    measureRestDayMinutes(simActs, restDays) -
      measureRestDayMinutes(baseActs, restDays)
  );

  const hasHardFailure =
    conflicts.length > 0 ||
    fixedShortfallAddedMinutes > 0 ||
    minimumShortfallAddedMinutes > 0 ||
    deadlineRisks.length > 0;

  const hasTradeoffs =
    flexibleShortfallAddedMinutes > 0 ||
    flexibleMinutesReduced > 0 ||
    lateEveningMinutesAdded > 0 ||
    restDayMinutesAdded > 0 ||
    diff.movedSessions.length > 0 ||
    diff.shortenedSessions.length > 0 ||
    diff.removedSessionIds.length > 0;

  const verdict: CommitmentVerdict = hasHardFailure
    ? "cant_fit"
    : hasTradeoffs
      ? "fits_with_tradeoffs"
      : "fits";

  // Deduplicate warnings cleanly
  const seenWarn = new Set<string>();
  const warnings: ValidationIssue[] = [];
  for (const w of [
    ...baseValidation.warnings,
    ...commitValidation.warnings,
    ...simResult.warnings,
  ]) {
    const key = `${w.code}::${w.field}::${w.message}`;
    if (!seenWarn.has(key)) {
      seenWarn.add(key);
      warnings.push(w);
    }
  }

  return {
    ok: true,
    fits: verdict !== "cant_fit",
    verdict,
    verdictLabel: VERDICT_LABEL[verdict],
    summary: buildSummaryText({
      verdict,
      conflicts,
      fixedShortfallAddedMinutes,
      minimumShortfallAddedMinutes,
      flexibleShortfallAddedMinutes,
      deadlineRisks,
      flexibleMinutesReduced,
      freeTimeReducedMinutes,
      lateEveningMinutesAdded,
      restDayMinutesAdded,
      diff,
    }),
    proposed: {
      title: proposedTitle,
      type: proposedType,
      date: proposed.date,
      timeRange: proposedRange,
      durationMinutes: proposedRange.endMinute - proposedRange.startMinute,
    },
    conflicts: conflicts.sort((a, b) =>
      a.timeRange.startMinute !== b.timeRange.startMinute
        ? a.timeRange.startMinute - b.timeRange.startMinute
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0
    ),
    newShortfalls: newShortfalls.sort((a, b) =>
      a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0
    ),
    increasedShortfalls: increasedShortfalls.sort((a, b) =>
      a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0
    ),
    fixedShortfallAddedMinutes,
    minimumShortfallAddedMinutes,
    flexibleShortfallAddedMinutes,
    deadlineRisks: deadlineRisks.sort((a, b) =>
      a.dueDate !== b.dueDate
        ? a.dueDate < b.dueDate
          ? -1
          : 1
        : a.activityId < b.activityId
          ? -1
          : a.activityId > b.activityId
            ? 1
            : 0
    ),
    flexibleReductions: flexibleReductions.sort((a, b) =>
      a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0
    ),
    flexibleMinutesReduced,
    freeTimeReducedMinutes,
    lateEveningMinutesAdded,
    restDayMinutesAdded,
    diff,
    warnings,
  };
}
