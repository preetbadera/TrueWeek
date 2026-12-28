/**
 * TrueWeek Scheduling Engine — Canonical ConstraintsFingerprint & Undo/Re-apply History
 *
 * Pure, deterministic, non-mutating implementation of Step 5 from
 * `docs/architecture/data-model.md` §3.1 and §3.8.
 *
 * Runtime note: uses Node.js built-in `node:crypto` (SHA-256) for zero-dependency
 * cryptographic hashing. Intended for server-side / Node.js contexts (API routes,
 * Server Actions, tests).
 *
 * Guarantees:
 * - Canonical sorting of object keys and order-insensitive arrays before hashing.
 * - Full coverage of every scheduling-relevant input specified in `data-model.md`.
 * - Strict exclusion of presentation-only fields (titles, labels, descriptions,
 *   notes, locations, triggerSummary, blockedWindow.reason, audit timestamps).
 * - Never produces or accepts "" or a placeholder string as a valid fingerprint.
 * - Strict monotonic schedule versioning across initial plans, edits, Undo, and Re-apply.
 * - Rejects stale restorations (`stale_constraints`), version mismatches
 *   (`version_conflict`), and empty/duplicate stack operations (`stack_empty`).
 * - Deep clones snapshots so history and callers never share mutable references.
 */

import { createHash } from "node:crypto";
import type {
  Activity,
  ActivityProgress,
  AvailabilitySettings,
  ConstraintsFingerprint,
  EntityId,
  FixedCommitment,
  HistoryActionType,
  HistoryRestoreResult,
  IsoDate,
  IsoTimestamp,
  PriorProgressTotals,
  RecurrenceRule,
  ScheduleDiff,
  ScheduleHistoryEntry,
  ScheduleHistoryState,
  SchedulingCutoff,
  TemporaryBlockedInterval,
  ValidationIssue,
  ValidationResult,
  WeeklySchedule,
  WeekRescueEvent,
} from "./types";
import {
  isValidIsoDate,
  validateSchedulerInput,
  validateTimeRange,
} from "./validate";

const DEFAULT_MAX_HISTORY_ENTRIES = 25;
const FINGERPRINT_PREFIX = "sha256:";
const SHA256_FINGERPRINT_RE = /^sha256:[0-9a-f]{64}$/;

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export interface FingerprintInput {
  weekStartDate: IsoDate;
  availability: AvailabilitySettings;
  fixedCommitments: FixedCommitment[];
  activities: Activity[];
  progress?: ActivityProgress[];
  priorProgressTotals?: PriorProgressTotals[];
  cutoff?: SchedulingCutoff;
  temporaryBlockedIntervals?: TemporaryBlockedInterval[];
  /**
   * Optional Week Rescue events. Only events with `status === "applied"` (or
   * a `pending` event whose id matches `activeRescueEventId`) contribute their
   * `blockedWindow` (`date` and `timeRange`). Presentation-only `reason` is excluded.
   */
  rescueEvents?: WeekRescueEvent[];
  activeRescueEventId?: EntityId;
}

export type SafeFingerprintResult =
  | {
      ok: true;
      fingerprint: ConstraintsFingerprint;
    }
  | {
      ok: false;
      validation: ValidationResult;
    };

export interface RecordScheduleChangeInput {
  history: ScheduleHistoryState;
  beforeSnapshot: WeeklySchedule;
  afterSnapshot: WeeklySchedule;
  actionType: HistoryActionType;
  summary: string;
  diff: ScheduleDiff;
  currentInputs: FingerprintInput;
  /**
   * Optional pre-change inputs used to stamp an unstamped `beforeSnapshot`
   * (or verify an existing `beforeSnapshot.constraintsFingerprint`), especially
   * for `apply_week_rescue` where before and after constraints differ.
   */
  beforeInputs?: FingerprintInput;
  expectedVersion: number;
  entryId?: EntityId;
  rescueEventId?: EntityId;
  appliedOptionId?: EntityId;
  createdAt: IsoTimestamp;
}

export type RecordScheduleChangeResult =
  | {
      ok: true;
      entry: ScheduleHistoryEntry;
      history: ScheduleHistoryState;
      /** `afterSnapshot` stamped with the verified canonical fingerprint. */
      schedule: WeeklySchedule;
    }
  | {
      ok: false;
      reason: "version_conflict" | "invalid_state" | "stale_constraints";
      message: string;
      validation?: ValidationResult;
    };

export interface RestoreScheduleInput {
  history: ScheduleHistoryState;
  currentSchedule: WeeklySchedule;
  currentInputs: FingerprintInput;
  expectedVersion: number;
}

// ---------------------------------------------------------------------------
// Internal Cloning & Canonicalization Helpers
// ---------------------------------------------------------------------------

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isValidConstraintsFingerprint(
  value: unknown
): value is ConstraintsFingerprint {
  return typeof value === "string" && SHA256_FINGERPRINT_RE.test(value);
}

function deepCloneSchedule(schedule: WeeklySchedule): WeeklySchedule {
  return structuredClone(schedule);
}

function deepCloneHistoryEntry(entry: ScheduleHistoryEntry): ScheduleHistoryEntry {
  return structuredClone(entry);
}

function deepCloneHistoryState(state: ScheduleHistoryState): ScheduleHistoryState {
  return {
    scheduleId: state.scheduleId,
    undoStack: state.undoStack.map(deepCloneHistoryEntry),
    redoStack: state.redoStack.map(deepCloneHistoryEntry),
    maxEntries: state.maxEntries,
  };
}

/**
 * Deterministic JSON serializer that recursively sorts all object keys,
 * normalizes -0 to 0, and drops undefined object properties.
 */
function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") {
    if (Object.is(value, -0)) return "0";
    return JSON.stringify(value);
  }
  if (typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort();
    const parts = keys.map(
      (k) => `${JSON.stringify(k)}:${canonicalStringify(record[k])}`
    );
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value);
}

function normalizeRecurrence(rule: RecurrenceRule) {
  const excludedDates = rule.excludedDates
    ? [...new Set(rule.excludedDates)].sort()
    : [];

  if (rule.pattern === "once") {
    return {
      pattern: "once" as const,
      startDate: rule.startDate,
      excludedDates,
    };
  }

  return {
    pattern: "weekly" as const,
    daysOfWeek: [...new Set(rule.daysOfWeek)].sort((a, b) => a - b),
    startDate: rule.startDate,
    endDate: rule.endDate ?? null,
    excludedDates,
  };
}

function validateRescueEventsForFingerprint(
  rescueEvents: WeekRescueEvent[] | undefined
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (rescueEvents === undefined) return { valid: true, errors, warnings };
  if (!Array.isArray(rescueEvents)) {
    errors.push({
      severity: "error",
      code: "INVALID_RESCUE_EVENTS",
      field: "rescueEvents",
      message: "rescueEvents must be an array.",
    });
    return { valid: false, errors, warnings };
  }

  const validStatuses = new Set(["pending", "applied", "dismissed", "reverted"]);
  rescueEvents.forEach((evt, idx) => {
    const f = `rescueEvents[${idx}]`;
    if (!isRecord(evt)) {
      errors.push({
        severity: "error",
        code: "INVALID_RESCUE_EVENT",
        field: f,
        message: "WeekRescueEvent must be an object.",
      });
      return;
    }
    if (typeof evt.status !== "string" || !validStatuses.has(evt.status)) {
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
      const trRes = validateTimeRange(
        evt.blockedWindow.timeRange as { startMinute: number; endMinute: number },
        `${f}.blockedWindow.timeRange`
      );
      errors.push(...trRes.errors);
      warnings.push(...trRes.warnings);
    }
  });

  return { valid: errors.length === 0, errors, warnings };
}

function validateFingerprintInput(input: FingerprintInput): ValidationResult {
  if (!isRecord(input)) {
    return {
      valid: false,
      errors: [
        {
          severity: "error",
          code: "INVALID_INPUT",
          field: "input",
          message: "FingerprintInput must be an object.",
        },
      ],
      warnings: [],
    };
  }

  const baseRes = validateSchedulerInput({
    weekStartDate: input.weekStartDate,
    availability: input.availability,
    fixedCommitments: input.fixedCommitments,
    activities: input.activities,
    progress: input.progress,
    priorProgressTotals: input.priorProgressTotals,
    cutoff: input.cutoff,
    temporaryBlockedIntervals: input.temporaryBlockedIntervals,
  });

  const rescueRes = validateRescueEventsForFingerprint(input.rescueEvents);

  return {
    valid: baseRes.valid && rescueRes.valid,
    errors: [...baseRes.errors, ...rescueRes.errors],
    warnings: [...baseRes.warnings, ...rescueRes.warnings],
  };
}

// ---------------------------------------------------------------------------
// Canonical ConstraintsFingerprint Generation
// ---------------------------------------------------------------------------

function buildCanonicalPayload(input: FingerprintInput) {
  const { weekStartDate, availability } = input;

  // 1. Confirmed fixed commitments only (exclude presentation-only title/type/location/source/timestamps)
  const confirmedCommitments = input.fixedCommitments
    .filter((c) => c.confirmed)
    .map((c) => ({
      id: c.id,
      recurrence: normalizeRecurrence(c.recurrence),
      timeRange: {
        startMinute: c.timeRange.startMinute,
        endMinute: c.timeRange.endMinute,
      },
      bufferBeforeMinutes: c.bufferBeforeMinutes ?? 0,
      bufferAfterMinutes: c.bufferAfterMinutes ?? 0,
      overnightLink: c.overnightLink
        ? {
            linkedOccurrenceId: c.overnightLink.linkedOccurrenceId,
            segment: c.overnightLink.segment,
          }
        : null,
    }))
    .sort((a, b) => compareStrings(canonicalStringify(a), canonicalStringify(b)));

  // 2. Availability settings, daily windows & protected breaks (exclude label & updatedAt)
  const dailyWindows = [...availability.dailyWindows]
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek)
    .map((w) => ({
      dayOfWeek: w.dayOfWeek,
      isPreferredRestDay: w.isPreferredRestDay,
      maxActivityMinutes: w.maxActivityMinutes ?? null,
      usableWindows: [...w.usableWindows]
        .map((r) => ({ startMinute: r.startMinute, endMinute: r.endMinute }))
        .sort((a, b) => a.startMinute - b.startMinute || a.endMinute - b.endMinute),
    }));

  const protectedBreaks = [...availability.protectedBreaks]
    .map((b) => ({
      id: b.id,
      recurrence: normalizeRecurrence(b.recurrence),
      timeRange: {
        startMinute: b.timeRange.startMinute,
        endMinute: b.timeRange.endMinute,
      },
    }))
    .sort((a, b) => compareStrings(canonicalStringify(a), canonicalStringify(b)));

  // 3. Active temporary blocked intervals + active Week Rescue blockedWindows
  //    Presentation-only `reason`, `triggerSummary`, etc. are strictly excluded.
  const activeBlockedRaw: { date: IsoDate; startMinute: number; endMinute: number }[] = [];

  for (const interval of input.temporaryBlockedIntervals ?? []) {
    if (interval.active) {
      activeBlockedRaw.push({
        date: interval.date,
        startMinute: interval.timeRange.startMinute,
        endMinute: interval.timeRange.endMinute,
      });
    }
  }

  for (const event of input.rescueEvents ?? []) {
    const isActive =
      event.status === "applied" ||
      (event.status === "pending" &&
        input.activeRescueEventId !== undefined &&
        event.id === input.activeRescueEventId);
    if (isActive && event.blockedWindow) {
      activeBlockedRaw.push({
        date: event.blockedWindow.date,
        startMinute: event.blockedWindow.timeRange.startMinute,
        endMinute: event.blockedWindow.timeRange.endMinute,
      });
    }
  }

  // Deduplicate & sort canonically so duplicate active blocks or insertion order never change hash
  const activeBlockedMap = new Map<
    string,
    { date: IsoDate; startMinute: number; endMinute: number }
  >();
  for (const b of activeBlockedRaw) {
    activeBlockedMap.set(`${b.date}|${b.startMinute}|${b.endMinute}`, b);
  }
  const activeBlockedIntervals = [...activeBlockedMap.values()].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.startMinute !== b.startMinute) return a.startMinute - b.startMinute;
    return a.endMinute - b.endMinute;
  });

  // 4. Active activities (exclude presentation-only title/category/description/timestamps)
  const activeActivityIds = new Set<EntityId>();
  const activeActivities = input.activities
    .filter((a) => a.status === "active")
    .map((a) => {
      activeActivityIds.add(a.id);
      const t = a.target;
      return {
        id: a.id,
        priority: a.priority,
        isDeadlineBased: a.isDeadlineBased,
        startDate: a.startDate,
        dueDate: a.dueDate ?? null,
        dueMinute: a.dueMinute ?? null,
        status: a.status,
        target: {
          mode: t.mode,
          unit: t.unit,
          period: t.period,
          targetValue: t.targetValue,
          minimumValue: t.mode === "minimum" ? t.minimumValue : null,
          estimatedMinutesPerUnit: t.unit === "count" ? t.estimatedMinutesPerUnit : null,
          activeDays: t.activeDays
            ? [...new Set(t.activeDays)].sort((x, y) => x - y)
            : [0, 1, 2, 3, 4, 5, 6],
        },
        preferences: {
          minSessionMinutes: a.preferences.minSessionMinutes,
          maxSessionMinutes: a.preferences.maxSessionMinutes,
          canSplit: a.preferences.canSplit,
          preferredTimeOfDay: a.preferences.preferredTimeOfDay,
          avoidRestDays: a.preferences.avoidRestDays,
        },
      };
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // 5. Relevant ActivityProgress for this week & active activities (exclude id & updatedAt;
  // omit all-zero empty records so [] and {0m, 0u, 0 missed, {}} hash identically across Undo/Re-apply)
  const progress = (input.progress ?? [])
    .filter(
      (p) =>
        p.weekStartDate === weekStartDate &&
        activeActivityIds.has(p.activityId) &&
        (p.completedMinutes !== 0 ||
          p.completedUnits !== 0 ||
          p.missedMinutes !== 0 ||
          Object.keys(p.completedByDate).length > 0)
    )
    .map((p) => {
      const sortedDates = Object.keys(p.completedByDate).sort();
      const completedByDate: Record<string, { completedMinutes: number; completedUnits: number }> = {};
      for (const d of sortedDates) {
        completedByDate[d] = {
          completedMinutes: p.completedByDate[d].completedMinutes,
          completedUnits: p.completedByDate[d].completedUnits,
        };
      }
      return {
        activityId: p.activityId,
        weekStartDate: p.weekStartDate,
        completedMinutes: p.completedMinutes,
        completedUnits: p.completedUnits,
        missedMinutes: p.missedMinutes,
        completedByDate,
      };
    })
    .sort((a, b) => (a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0));

  // 6. Relevant PriorProgressTotals for active activities
  const priorProgressTotals = (input.priorProgressTotals ?? [])
    .filter((p) => activeActivityIds.has(p.activityId))
    .map((p) => ({
      activityId: p.activityId,
      priorCompletedMinutes: p.priorCompletedMinutes,
      priorCompletedUnits: p.priorCompletedUnits,
    }))
    .sort((a, b) => (a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0));

  return {
    schemaVersion: 1,
    weekStartDate,
    timezone: availability.timezone,
    cutoff: input.cutoff
      ? {
          effectiveDate: input.cutoff.effectiveDate,
          effectiveMinute: input.cutoff.effectiveMinute,
        }
      : null,
    availability: {
      defaultBreakMinutes: availability.defaultBreakMinutes,
      maxWeeklyActivityMinutes: availability.maxWeeklyActivityMinutes,
      lateEveningStartMinute: availability.lateEveningStartMinute,
      dailyWindows,
      protectedBreaks,
    },
    confirmedCommitments,
    activeBlockedIntervals,
    activeActivities,
    progress,
    priorProgressTotals,
  };
}

/**
 * Validated, non-throwing fingerprint calculation returning a structured result.
 * Never returns an empty string or placeholder hash.
 */
export function safeComputeConstraintsFingerprint(
  input: FingerprintInput
): SafeFingerprintResult {
  const validation = validateFingerprintInput(input);
  if (!validation.valid) {
    return { ok: false, validation };
  }
  const canonicalJson = canonicalStringify(buildCanonicalPayload(input));
  const digest = createHash("sha256").update(canonicalJson, "utf8").digest("hex");
  return { ok: true, fingerprint: `${FINGERPRINT_PREFIX}${digest}` };
}

/**
 * Computes the deterministic SHA-256 `ConstraintsFingerprint` for valid inputs.
 * Throws a TypeError on invalid input so it never returns a bogus/empty fingerprint.
 */
export function computeConstraintsFingerprint(
  input: FingerprintInput
): ConstraintsFingerprint {
  const result = safeComputeConstraintsFingerprint(input);
  if (!result.ok) {
    const first = result.validation.errors[0];
    throw new TypeError(
      `Invalid fingerprint input: ${first ? `${first.field} — ${first.message}` : "validation failed"}`
    );
  }
  return result.fingerprint;
}

// ---------------------------------------------------------------------------
// History Creation & Stamping Helpers
// ---------------------------------------------------------------------------

export function createHistoryState(
  scheduleId: EntityId,
  maxEntries = DEFAULT_MAX_HISTORY_ENTRIES
): ScheduleHistoryState {
  return {
    scheduleId,
    undoStack: [],
    redoStack: [],
    maxEntries: Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : DEFAULT_MAX_HISTORY_ENTRIES,
  };
}

/** Returns a cloned WeeklySchedule stamped with a verified ConstraintsFingerprint. */
export function stampScheduleWithFingerprint(
  schedule: WeeklySchedule,
  fingerprint: ConstraintsFingerprint
): WeeklySchedule {
  if (!isValidConstraintsFingerprint(fingerprint)) {
    throw new TypeError(
      `Expected a valid sha256 ConstraintsFingerprint, received "${String(fingerprint)}".`
    );
  }
  const copy = deepCloneSchedule(schedule);
  copy.constraintsFingerprint = fingerprint;
  return copy;
}

/** Clears both Undo and Re-apply stacks when constraints change and the week is recalculated. */
export function resetHistoryOnConstraintsChange(
  history: ScheduleHistoryState
): ScheduleHistoryState {
  return {
    scheduleId: history.scheduleId,
    undoStack: [],
    redoStack: [],
    maxEntries: history.maxEntries,
  };
}

// ---------------------------------------------------------------------------
// Recording Forward Changes
// ---------------------------------------------------------------------------

/**
 * Records a forward schedule transition onto `undoStack`, clears `redoStack`,
 * enforces monotonic versioning (`toVersion === fromVersion + 1`), and stamps
 * both snapshots with the verified canonical `ConstraintsFingerprint`.
 */
export function recordScheduleChange(
  params: RecordScheduleChangeInput
): RecordScheduleChangeResult {
  if (!isRecord(params) || !isRecord(params.history) || !isRecord(params.beforeSnapshot) || !isRecord(params.afterSnapshot)) {
    return {
      ok: false,
      reason: "invalid_state",
      message: "Invalid arguments passed to recordScheduleChange.",
    };
  }

  const fpResult = safeComputeConstraintsFingerprint(params.currentInputs);
  if (!fpResult.ok) {
    return {
      ok: false,
      reason: "stale_constraints",
      message: "Cannot record schedule change because current scheduling inputs are invalid.",
      validation: fpResult.validation,
    };
  }

  const { history, beforeSnapshot, afterSnapshot, expectedVersion } = params;
  if (
    !Array.isArray(history.undoStack) ||
    !Array.isArray(history.redoStack) ||
    !Number.isInteger(history.maxEntries) ||
    history.maxEntries <= 0
  ) {
    return {
      ok: false,
      reason: "invalid_state",
      message: "ScheduleHistoryState is malformed.",
    };
  }

  if (beforeSnapshot.version !== expectedVersion) {
    return {
      ok: false,
      reason: "version_conflict",
      message: `Expected schedule version ${expectedVersion}, but found ${beforeSnapshot.version}.`,
    };
  }

  if (afterSnapshot.version !== beforeSnapshot.version + 1) {
    return {
      ok: false,
      reason: "version_conflict",
      message: `After-snapshot version must be ${beforeSnapshot.version + 1} (received ${afterSnapshot.version}).`,
    };
  }

  const afterFingerprint = fpResult.fingerprint;
  let beforeFingerprint: ConstraintsFingerprint;

  if (params.beforeInputs !== undefined) {
    const beforeFpResult = safeComputeConstraintsFingerprint(params.beforeInputs);
    if (!beforeFpResult.ok) {
      return {
        ok: false,
        reason: "stale_constraints",
        message: "Cannot record schedule change because pre-change scheduling inputs are invalid.",
        validation: beforeFpResult.validation,
      };
    }
    if (
      isValidConstraintsFingerprint(beforeSnapshot.constraintsFingerprint) &&
      beforeSnapshot.constraintsFingerprint !== beforeFpResult.fingerprint
    ) {
      return {
        ok: false,
        reason: "stale_constraints",
        message:
          "Pre-change snapshot fingerprint does not match the provided beforeInputs.",
      };
    }
    beforeFingerprint = beforeFpResult.fingerprint;
  } else if (isValidConstraintsFingerprint(beforeSnapshot.constraintsFingerprint)) {
    // Preserve an already-stamped pre-change fingerprint (never overwrite with post-change hash)
    beforeFingerprint = beforeSnapshot.constraintsFingerprint;
  } else if (params.actionType === "apply_week_rescue") {
    return {
      ok: false,
      reason: "stale_constraints",
      message:
        "Recording a Week Rescue requires either a valid beforeSnapshot fingerprint or explicit beforeInputs.",
    };
  } else {
    beforeFingerprint = afterFingerprint;
  }

  // Non-rescue transitions with unchanged constraint semantics must have matching fingerprints
  if (
    params.actionType !== "apply_week_rescue" &&
    params.actionType !== "recalculate" &&
    beforeFingerprint !== afterFingerprint
  ) {
    return {
      ok: false,
      reason: "stale_constraints",
      message:
        "Pre-change and post-change fingerprints must match for non-rescue schedule transitions.",
    };
  }

  const stampedBefore = stampScheduleWithFingerprint(beforeSnapshot, beforeFingerprint);
  const stampedAfter = stampScheduleWithFingerprint(afterSnapshot, afterFingerprint);

  const entry: ScheduleHistoryEntry = {
    id: params.entryId ?? `hist:${history.scheduleId}:${stampedBefore.version}->${stampedAfter.version}`,
    scheduleId: history.scheduleId,
    weekStartDate: stampedAfter.weekStartDate,
    actionType: params.actionType,
    fromVersion: stampedBefore.version,
    toVersion: stampedAfter.version,
    summary: params.summary,
    ...(params.rescueEventId !== undefined ? { rescueEventId: params.rescueEventId } : {}),
    ...(params.appliedOptionId !== undefined ? { appliedOptionId: params.appliedOptionId } : {}),
    constraintsFingerprint: afterFingerprint,
    beforeSnapshot: stampedBefore,
    afterSnapshot: stampedAfter,
    diff: structuredClone(params.diff),
    createdAt: params.createdAt,
  };

  const nextUndo = [...history.undoStack.map(deepCloneHistoryEntry), entry];
  if (nextUndo.length > history.maxEntries) {
    nextUndo.splice(0, nextUndo.length - history.maxEntries);
  }

  const nextHistory: ScheduleHistoryState = {
    scheduleId: history.scheduleId,
    undoStack: nextUndo,
    redoStack: [], // Standard undo/redo: any new forward change clears redo stack
    maxEntries: history.maxEntries,
  };

  return {
    ok: true,
    entry: deepCloneHistoryEntry(entry),
    history: nextHistory,
    schedule: deepCloneSchedule(stampedAfter),
  };
}

// ---------------------------------------------------------------------------
// Safe Undo & Re-apply (Redo) Restoration
// ---------------------------------------------------------------------------

function restoreFromStack(
  params: RestoreScheduleInput,
  direction: "undo" | "redo"
): HistoryRestoreResult {
  if (
    !isRecord(params) ||
    !isRecord(params.history) ||
    !isRecord(params.currentSchedule) ||
    !Array.isArray(params.history.undoStack) ||
    !Array.isArray(params.history.redoStack)
  ) {
    return {
      ok: false,
      reason: "version_conflict",
      message: "History state or current schedule is malformed. Recalculate your week to continue safely.",
    };
  }

  const { history, currentSchedule, currentInputs, expectedVersion } = params;
  const sourceStack = direction === "undo" ? history.undoStack : history.redoStack;

  if (sourceStack.length === 0) {
    return {
      ok: false,
      reason: "stack_empty",
      message:
        direction === "undo"
          ? "There are no earlier schedule changes to undo."
          : "There are no undone schedule changes to re-apply.",
    };
  }

  if (
    !Number.isInteger(expectedVersion) ||
    currentSchedule.version !== expectedVersion
  ) {
    return {
      ok: false,
      reason: "version_conflict",
      message: `Schedule version mismatch: expected ${String(expectedVersion)}, current is ${String(currentSchedule.version)}. Reload and try again.`,
    };
  }

  const entry = sourceStack[sourceStack.length - 1];
  if (!isRecord(entry) || !isRecord(entry.beforeSnapshot) || !isRecord(entry.afterSnapshot)) {
    return {
      ok: false,
      reason: "stale_constraints",
      message: "The saved history entry is invalid. Please recalculate your week.",
    };
  }

  const targetSnapshot = direction === "undo" ? entry.beforeSnapshot : entry.afterSnapshot;
  // Undo verifies the state while the change is currently applied (afterSnapshot);
  // Re-apply verifies the state after the change was undone (beforeSnapshot).
  const expectedCurrentFingerprint =
    direction === "undo"
      ? entry.afterSnapshot.constraintsFingerprint
      : entry.beforeSnapshot.constraintsFingerprint;

  // Compute fresh full-input canonical fingerprint
  const fpResult = safeComputeConstraintsFingerprint(currentInputs);
  if (!fpResult.ok) {
    return {
      ok: false,
      reason: "stale_constraints",
      message:
        "Current scheduling inputs are invalid, so restoration was blocked. Fix the inputs and recalculate.",
    };
  }

  const currentFingerprint = fpResult.fingerprint;

  // Reject empty/placeholder or mismatched fingerprints — never overwrite newer inputs
  if (
    !isValidConstraintsFingerprint(entry.constraintsFingerprint) ||
    !isValidConstraintsFingerprint(entry.beforeSnapshot.constraintsFingerprint) ||
    !isValidConstraintsFingerprint(entry.afterSnapshot.constraintsFingerprint) ||
    !isValidConstraintsFingerprint(currentSchedule.constraintsFingerprint) ||
    entry.constraintsFingerprint !== entry.afterSnapshot.constraintsFingerprint ||
    currentFingerprint !== expectedCurrentFingerprint ||
    currentSchedule.constraintsFingerprint !== expectedCurrentFingerprint
  ) {
    return {
      ok: false,
      reason: "stale_constraints",
      message:
        "Your timetable, availability, goals, deadlines, progress, or blocked windows changed since this snapshot. Recalculate your week instead of restoring an outdated plan.",
    };
  }

  // Deep clone target snapshot, strictly advance version forward, and preserve its own fingerprint
  const restored = deepCloneSchedule(targetSnapshot);
  restored.version = currentSchedule.version + 1;
  restored.generatedBy = direction;
  restored.restoredFromVersion = targetSnapshot.version;
  restored.constraintsFingerprint = targetSnapshot.constraintsFingerprint;

  const nextHistory = deepCloneHistoryState(history);
  const popped =
    direction === "undo"
      ? nextHistory.undoStack.pop()!
      : nextHistory.redoStack.pop()!;

  if (direction === "undo") {
    nextHistory.redoStack.push(popped);
  } else {
    nextHistory.undoStack.push(popped);
    if (nextHistory.undoStack.length > nextHistory.maxEntries) {
      nextHistory.undoStack.splice(0, nextHistory.undoStack.length - nextHistory.maxEntries);
    }
  }

  const updatedRescueEventStatus =
    entry.rescueEventId !== undefined
      ? {
          rescueEventId: entry.rescueEventId,
          status: direction === "undo" ? ("reverted" as const) : ("applied" as const),
        }
      : undefined;

  return {
    ok: true,
    schedule: restored,
    history: nextHistory,
    ...(updatedRescueEventStatus ? { updatedRescueEventStatus } : {}),
  };
}

/**
 * Safely undoes the most recent schedule change if and only if the current
 * schedule version matches and the full `ConstraintsFingerprint` is unchanged.
 */
export function undoScheduleChange(
  params: RestoreScheduleInput
): HistoryRestoreResult {
  return restoreFromStack(params, "undo");
}

/**
 * Safely re-applies (redoes) the most recently undone schedule change if and only if
 * the current schedule version matches and the full `ConstraintsFingerprint` is unchanged.
 */
export function redoScheduleChange(
  params: RestoreScheduleInput
): HistoryRestoreResult {
  return restoreFromStack(params, "redo");
}
