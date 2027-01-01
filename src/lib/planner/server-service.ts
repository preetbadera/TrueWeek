/**
 * TrueWeek Planner — Server-Only Scheduling Orchestrator
 *
 * Bridges stateless Next.js Server Actions to the approved deterministic
 * scheduler modules (`validate.ts`, `availability.ts`, `engine.ts`, `rescue.ts`,
 * and Node.js-only `history.ts`).
 *
 * SECURITY / BOUNDARY:
 * - Imports `history.ts` (which uses `node:crypto`). MUST ONLY be imported by
 *   server-side modules such as `src/app/planner/actions.ts`.
 * - Never stores user data in server memory or accesses browser `localStorage`.
 * - Never passes an empty/placeholder `constraintsFingerprint` into history.
 */

import { randomUUID } from "node:crypto";
import { computeWeekAvailability } from "../scheduler/availability";
import { scheduleWeek, selectPreservedSessions } from "../scheduler/engine";
import {
  createHistoryState,
  isValidConstraintsFingerprint,
  recordScheduleChange,
  redoScheduleChange,
  resetHistoryOnConstraintsChange,
  safeComputeConstraintsFingerprint,
  stampScheduleWithFingerprint,
  undoScheduleChange,
  type FingerprintInput,
} from "../scheduler/history";
import { generateRescueOptions } from "../scheduler/rescue";
import type {
  ActivityProgress,
  ActivityScheduledSession,
  FixedCommitmentType,
  ScheduleHistoryState,
  SchedulingCutoff,
  TemporaryBlockedInterval,
  WeekRescueEvent,
} from "../scheduler/types";
import {
  isValidTimeZone,
  validateSchedulerInput,
} from "../scheduler/validate";
import {
  simulateCommitment,
  type ProposedCommitment,
  type SimulationSuccess,
} from "../scheduler/what-if";
import {
  applyMissedMinutesDeltas,
  applySessionCheckinToProgress,
  computeNewlyMissedMinutesByActivity,
  getLocalNowInTimezone,
  hasSessionEnded,
  resolveEffectivePlanningCutoff,
} from "./session-status";
import type {
  ApplyRescueRequest,
  ApplyRescueResponse,
  GenerateRescueRequest,
  GenerateRescueResponse,
  MarkSessionStatusRequest,
  MarkSessionStatusResponse,
  PlannerInputsPayload,
  PlanWeekRequest,
  PlanWeekResponse,
  RestoreScheduleRequest,
  RestoreScheduleResponse,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toFingerprintInput(
  payload: PlannerInputsPayload,
  override?: {
    cutoff?: SchedulingCutoff;
    rescueEvents?: WeekRescueEvent[];
    progress?: ActivityProgress[];
  }
): FingerprintInput {
  return {
    weekStartDate: payload.weekStartDate,
    availability: payload.availability,
    fixedCommitments: payload.fixedCommitments,
    activities: payload.activities,
    progress:
      override && "progress" in override ? override.progress : payload.progress,
    priorProgressTotals: payload.priorProgressTotals,
    cutoff: override && "cutoff" in override ? override.cutoff : payload.cutoff,
    temporaryBlockedIntervals: payload.temporaryBlockedIntervals,
    rescueEvents:
      override && "rescueEvents" in override
        ? override.rescueEvents
        : payload.rescueEvents,
  };
}

/**
 * Merges active `status === "applied"` Week Rescue `blockedWindow` intervals
 * into `temporaryBlockedIntervals` for `scheduleWeek()` so normal recalculation
 * honors already-applied rescue blocks identically to `computeWeekAvailability()`
 * and `history.ts`.
 */
function mergeAppliedRescueBlocks(
  payload: PlannerInputsPayload
): TemporaryBlockedInterval[] {
  const merged: TemporaryBlockedInterval[] = [
    ...(payload.temporaryBlockedIntervals ?? []).map((item) => ({
      ...item,
      timeRange: { ...item.timeRange },
    })),
  ];

  for (const evt of payload.rescueEvents ?? []) {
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

function upsertRescueEvent(
  existing: WeekRescueEvent[] | undefined,
  updated: WeekRescueEvent
): WeekRescueEvent[] {
  const list = (existing ?? []).map((evt) => structuredClone(evt));
  const idx = list.findIndex((evt) => evt.id === updated.id);
  if (idx >= 0) {
    list[idx] = structuredClone(updated);
  } else {
    list.push(structuredClone(updated));
  }
  return list;
}

function formatFirstValidationError(
  errors: { field: string; message: string }[],
  fallback: string
): string {
  const first = errors[0];
  return first ? `${first.field}: ${first.message}` : fallback;
}

// ---------------------------------------------------------------------------
// 1. Initial Schedule Generation & Full Recalculation
// ---------------------------------------------------------------------------

export function planWeekService(request: PlanWeekRequest): PlanWeekResponse {
  try {
    if (!isRecord(request)) {
      return {
        ok: false,
        reason: "validation_failed",
        message: "Planning request must be an object.",
      };
    }

    // Resolve effective current-week cutoff when `now` is supplied so new work
    // is never placed in elapsed time (future weeks remain untouched).
    const effectiveCutoff = request.now
      ? resolveEffectivePlanningCutoff({
          weekStartDate: request.weekStartDate,
          existingCutoff: request.cutoff,
          now: request.now,
        })
      : request.cutoff;

    const inputValidation = validateSchedulerInput({
      weekStartDate: request.weekStartDate,
      availability: request.availability,
      fixedCommitments: request.fixedCommitments,
      activities: request.activities,
      progress: request.progress,
      priorProgressTotals: request.priorProgressTotals,
      cutoff: effectiveCutoff,
      temporaryBlockedIntervals: request.temporaryBlockedIntervals,
    });
    if (!inputValidation.valid) {
      return {
        ok: false,
        reason: "validation_failed",
        message: formatFirstValidationError(
          inputValidation.errors,
          "Please fix the highlighted schedule inputs."
        ),
        validation: inputValidation,
      };
    }

    // Validate full fingerprint inputs (including rescueEvents & effectiveCutoff) before scheduling
    const fpResult = safeComputeConstraintsFingerprint(
      toFingerprintInput(request, { cutoff: effectiveCutoff })
    );
    if (!fpResult.ok) {
      return {
        ok: false,
        reason: "validation_failed",
        message: formatFirstValidationError(
          fpResult.validation.errors,
          "Scheduling inputs or rescue events are invalid."
        ),
        validation: fpResult.validation,
      };
    }

    const mergedTempBlocks = mergeAppliedRescueBlocks(request);

    // Pre-check availability expansion via availability.ts for explicit validation errors
    const availCheck = computeWeekAvailability({
      weekStartDate: request.weekStartDate,
      availability: request.availability,
      fixedCommitments: request.fixedCommitments,
      cutoff: effectiveCutoff,
      temporaryBlockedIntervals: request.temporaryBlockedIntervals,
      rescueEvents: request.rescueEvents,
    });
    if (!availCheck.ok) {
      return {
        ok: false,
        reason: "validation_failed",
        message: formatFirstValidationError(
          availCheck.validation.errors,
          "Availability could not be computed for the supplied inputs."
        ),
        validation: availCheck.validation,
      };
    }

    const previousSchedule = request.previousSchedule ?? null;
    const nextVersion = previousSchedule ? previousSchedule.version + 1 : 1;
    const generatedBy =
      request.generatedBy ?? (previousSchedule ? "recalculate" : "initial_plan");
    const generatedAt = request.generatedAt ?? new Date().toISOString();

    const preservedSessions =
      previousSchedule &&
      previousSchedule.weekStartDate === request.weekStartDate
        ? selectPreservedSessions({
            previousSchedule,
            weekStartDate: request.weekStartDate,
            availability: request.availability,
            fixedCommitments: request.fixedCommitments,
            activities: request.activities,
            progress: request.progress,
            priorProgressTotals: request.priorProgressTotals,
            cutoff: effectiveCutoff,
            temporaryBlockedIntervals: mergedTempBlocks,
            preserveUnaffectedFuture: false,
          })
        : undefined;

    const planResult = scheduleWeek({
      weekStartDate: request.weekStartDate,
      availability: request.availability,
      fixedCommitments: request.fixedCommitments,
      activities: request.activities,
      progress: request.progress,
      priorProgressTotals: request.priorProgressTotals,
      cutoff: effectiveCutoff,
      temporaryBlockedIntervals: mergedTempBlocks,
      ...(preservedSessions && preservedSessions.length > 0
        ? { preservedSessions }
        : {}),
      scheduleId: previousSchedule?.id,
      version: nextVersion,
      generatedAt,
      generatedBy,
    });

    if (!planResult.ok) {
      return {
        ok: false,
        reason: "validation_failed",
        message: formatFirstValidationError(
          planResult.validation.errors,
          "Schedule could not be generated for the supplied inputs."
        ),
        validation: planResult.validation,
      };
    }

    // Never return or store an unstamped schedule
    const stampedSchedule = stampScheduleWithFingerprint(
      planResult.schedule,
      fpResult.fingerprint
    );

    const history =
      request.previousHistory &&
      request.previousHistory.scheduleId === stampedSchedule.id
        ? resetHistoryOnConstraintsChange(request.previousHistory)
        : createHistoryState(stampedSchedule.id);

    return {
      ok: true,
      schedule: stampedSchedule,
      history,
      ...(effectiveCutoff ? { appliedCutoff: effectiveCutoff } : {}),
      warnings: planResult.warnings,
    };
  } catch (err) {
    return {
      ok: false,
      reason: "internal_error",
      message:
        err instanceof Error
          ? err.message
          : "Unexpected error while generating your weekly schedule.",
    };
  }
}

// ---------------------------------------------------------------------------
// 2. Week Rescue Option Generation
// ---------------------------------------------------------------------------

export function generateRescueService(
  request: GenerateRescueRequest
): GenerateRescueResponse {
  try {
    if (!isRecord(request) || !isRecord(request.inputs)) {
      return {
        ok: false,
        reason: "validation_failed",
        message: "Rescue generation request must include currentSchedule, inputs, and event.",
      };
    }

    const { currentSchedule, inputs, event, existingRescueEvents, generatedAt } =
      request;

    // Ensure the base schedule's fingerprint matches current pre-rescue inputs
    const fpResult = safeComputeConstraintsFingerprint(
      toFingerprintInput(inputs, {
        rescueEvents: existingRescueEvents ?? inputs.rescueEvents,
      })
    );
    if (!fpResult.ok) {
      return {
        ok: false,
        reason: "validation_failed",
        message: formatFirstValidationError(
          fpResult.validation.errors,
          "Current scheduling inputs are invalid."
        ),
        validation: fpResult.validation,
      };
    }

    if (
      !isValidConstraintsFingerprint(currentSchedule?.constraintsFingerprint) ||
      currentSchedule.constraintsFingerprint !== fpResult.fingerprint
    ) {
      return {
        ok: false,
        reason: "stale_constraints",
        message:
          "Your inputs changed since the current schedule was generated. Recalculate your week before running Week Rescue.",
      };
    }

    const rescueResult = generateRescueOptions({
      currentSchedule,
      schedulerInput: {
        weekStartDate: inputs.weekStartDate,
        availability: inputs.availability,
        fixedCommitments: inputs.fixedCommitments,
        activities: inputs.activities,
        progress: inputs.progress,
        priorProgressTotals: inputs.priorProgressTotals,
        cutoff: inputs.cutoff,
        temporaryBlockedIntervals: inputs.temporaryBlockedIntervals,
      },
      event,
      existingRescueEvents: existingRescueEvents ?? inputs.rescueEvents,
      missedSessionIds: request.missedSessionIds,
      generatedAt,
    });

    if (!rescueResult.ok) {
      return {
        ok: false,
        reason: "validation_failed",
        message: formatFirstValidationError(
          rescueResult.validation.errors,
          "Week Rescue options could not be generated."
        ),
        validation: rescueResult.validation,
      };
    }

    return {
      ok: true,
      event: rescueResult.event,
      recommendedOptionId: rescueResult.recommendedOptionId,
      recommendationReason: rescueResult.recommendationReason,
      deadlinesAtRisk: rescueResult.deadlinesAtRisk,
      hasFullyFeasibleOption: rescueResult.hasFullyFeasibleOption,
      warnings: rescueResult.warnings,
    };
  } catch (err) {
    return {
      ok: false,
      reason: "internal_error",
      message:
        err instanceof Error
          ? err.message
          : "Unexpected error while generating Week Rescue options.",
    };
  }
}

// ---------------------------------------------------------------------------
// 3. Apply Selected Week Rescue Option & Record History
// ---------------------------------------------------------------------------

export function applyRescueService(
  request: ApplyRescueRequest
): ApplyRescueResponse {
  try {
    if (!isRecord(request) || !isRecord(request.inputs) || !isRecord(request.event)) {
      return {
        ok: false,
        reason: "invalid_state",
        message: "Invalid apply-rescue request.",
      };
    }

    const { currentSchedule, history, inputs, event, selectedOptionId } = request;

    if (!isRecord(currentSchedule) || !isValidConstraintsFingerprint(currentSchedule.constraintsFingerprint)) {
      return {
        ok: false,
        reason: "stale_constraints",
        message:
          "Cannot apply Week Rescue because the current schedule does not carry a valid constraints fingerprint. Recalculate your week first.",
      };
    }

    if (event.status !== "pending") {
      return {
        ok: false,
        reason: "invalid_state",
        message: `Only pending Week Rescue events can be applied (received "${String(event.status)}").`,
      };
    }

    if (event.sourceScheduleVersion !== currentSchedule.version) {
      return {
        ok: false,
        reason: "version_conflict",
        message: `This rescue plan was generated for schedule v${event.sourceScheduleVersion}, but current schedule is v${currentSchedule.version}. Regenerate recovery options.`,
      };
    }

    const chosenOption = Array.isArray(event.options)
      ? event.options.find((opt) => opt.id === selectedOptionId)
      : undefined;

    if (!chosenOption) {
      return {
        ok: false,
        reason: "option_not_found",
        message: `Recovery option "${String(selectedOptionId)}" was not found on rescue event "${event.id}".`,
      };
    }

    const resolvedAt = request.resolvedAt ?? new Date().toISOString();
    const appliedEvent: WeekRescueEvent = {
      ...structuredClone(event),
      status: "applied",
      appliedOptionId: chosenOption.id,
      resolvedAt,
    };

    const appliedRescueEvents = upsertRescueEvent(inputs.rescueEvents, appliedEvent);
    const appliedCutoff: SchedulingCutoff = {
      effectiveDate: event.effectiveDate,
      effectiveMinute: event.effectiveMinute,
    };

    const missedDeltas = computeNewlyMissedMinutesByActivity(
      currentSchedule,
      chosenOption.resultingSchedule
    );
    const nextProgress = applyMissedMinutesDeltas({
      progressList: inputs.progress ?? [],
      deltas: missedDeltas,
      direction: "add",
      weekStartDate: inputs.weekStartDate,
      updatedAt: resolvedAt,
      createId: () => randomUUID(),
    });

    const beforeInputs = toFingerprintInput(inputs);
    const appliedInputs = toFingerprintInput(inputs, {
      cutoff: appliedCutoff,
      rescueEvents: appliedRescueEvents,
      progress: nextProgress,
    });

    const recorded = recordScheduleChange({
      history,
      beforeSnapshot: currentSchedule,
      afterSnapshot: chosenOption.resultingSchedule,
      actionType: "apply_week_rescue",
      summary: `Applied Week Rescue: ${chosenOption.label}`,
      diff: chosenOption.diff,
      beforeInputs,
      currentInputs: appliedInputs,
      expectedVersion: currentSchedule.version,
      rescueEventId: event.id,
      appliedOptionId: chosenOption.id,
      createdAt: resolvedAt,
    });

    if (!recorded.ok) {
      return {
        ok: false,
        reason: recorded.reason,
        message: recorded.message,
        ...(recorded.validation ? { validation: recorded.validation } : {}),
      };
    }

    return {
      ok: true,
      schedule: recorded.schedule,
      history: recorded.history,
      rescueEvents: appliedRescueEvents,
      progress: nextProgress,
      progressUpdated: missedDeltas.size > 0,
      appliedCutoff,
      previousCutoff: inputs.cutoff ? { ...inputs.cutoff } : null,
      entry: recorded.entry,
    };
  } catch (err) {
    return {
      ok: false,
      reason: "internal_error",
      message:
        err instanceof Error
          ? err.message
          : "Unexpected error while applying the selected Week Rescue option.",
    };
  }
}

// ---------------------------------------------------------------------------
// 4. Safe Undo & Re-apply (Redo)
// ---------------------------------------------------------------------------

function resolveCutoffAfterUndo(
  nextHistory: ScheduleHistoryState,
  nextRescueEvents: WeekRescueEvent[],
  fallbackCutoff: SchedulingCutoff | null
): SchedulingCutoff | null {
  const appliedById = new Map(
    nextRescueEvents
      .filter((evt) => evt.status === "applied")
      .map((evt) => [evt.id, evt])
  );

  // 1. Prefer the top remaining rescue entry inside undoStack (exact LIFO order)
  for (let i = nextHistory.undoStack.length - 1; i >= 0; i--) {
    const entry = nextHistory.undoStack[i];
    if (!entry.rescueEventId) continue;
    const evt = appliedById.get(entry.rescueEventId);
    if (evt) {
      return {
        effectiveDate: evt.effectiveDate,
        effectiveMinute: evt.effectiveMinute,
      };
    }
  }

  // 2. Fallback if an older rescue entry was truncated past maxEntries
  if (appliedById.size > 0) {
    const remaining = [...appliedById.values()].sort((a, b) => {
      const tA = a.resolvedAt ?? a.createdAt;
      const tB = b.resolvedAt ?? b.createdAt;
      if (tA !== tB) return tA > tB ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const latest = remaining[0];
    return {
      effectiveDate: latest.effectiveDate,
      effectiveMinute: latest.effectiveMinute,
    };
  }

  // 3. No applied rescue remains — restore the baseline pre-rescue cutoff
  return fallbackCutoff ? { ...fallbackCutoff } : null;
}

function applyRestoreService(
  request: RestoreScheduleRequest,
  direction: "undo" | "redo"
): RestoreScheduleResponse {
  try {
    if (!isRecord(request) || !isRecord(request.inputs)) {
      return {
        ok: false,
        reason: "stale_constraints",
        message: "Restore request is malformed. Recalculate your week to continue safely.",
      };
    }

    const sourceStack =
      direction === "undo"
        ? request.history?.undoStack
        : request.history?.redoStack;
    const topEntry =
      Array.isArray(sourceStack) && sourceStack.length > 0
        ? sourceStack[sourceStack.length - 1]
        : undefined;

    const restoreFn = direction === "undo" ? undoScheduleChange : redoScheduleChange;
    const result = restoreFn({
      history: request.history,
      currentSchedule: request.currentSchedule,
      currentInputs: toFingerprintInput(request.inputs),
      expectedVersion: request.expectedVersion,
    });

    if (!result.ok) {
      return result;
    }

    const missedDeltas =
      topEntry?.beforeSnapshot && topEntry?.afterSnapshot
        ? computeNewlyMissedMinutesByActivity(
            topEntry.beforeSnapshot,
            topEntry.afterSnapshot
          )
        : new Map<string, number>();
    const nextProgress = applyMissedMinutesDeltas({
      progressList: request.inputs.progress ?? [],
      deltas: missedDeltas,
      direction: direction === "undo" ? "subtract" : "add",
      weekStartDate: request.inputs.weekStartDate,
      updatedAt: new Date().toISOString(),
      createId: () => randomUUID(),
    });

    const nextRescueEvents = (request.inputs.rescueEvents ?? []).map((evt) =>
      structuredClone(evt)
    );
    let nextCutoff: SchedulingCutoff | null = request.inputs.cutoff
      ? { ...request.inputs.cutoff }
      : null;
    let cutoffUpdated = false;

    if (result.updatedRescueEventStatus) {
      const { rescueEventId, status } = result.updatedRescueEventStatus;
      const target = nextRescueEvents.find((evt) => evt.id === rescueEventId);
      if (target) {
        target.status = status;
        if (direction === "undo") {
          nextCutoff = resolveCutoffAfterUndo(
            result.history,
            nextRescueEvents,
            request.previousCutoff ?? null
          );
          cutoffUpdated = true;
        } else {
          nextCutoff = {
            effectiveDate: target.effectiveDate,
            effectiveMinute: target.effectiveMinute,
          };
          cutoffUpdated = true;
        }
      }
    }

    return {
      ok: true,
      schedule: result.schedule,
      history: result.history,
      rescueEvents: nextRescueEvents,
      progress: nextProgress,
      progressUpdated: missedDeltas.size > 0,
      nextCutoff,
      cutoffUpdated,
      ...(result.updatedRescueEventStatus
        ? { updatedRescueEventStatus: result.updatedRescueEventStatus }
        : {}),
    };
  } catch (err) {
    return {
      ok: false,
      reason: "internal_error",
      message:
        err instanceof Error
          ? err.message
          : `Unexpected error while trying to ${direction === "undo" ? "undo" : "re-apply"} your schedule.`,
    };
  }
}

export function undoScheduleService(
  request: RestoreScheduleRequest
): RestoreScheduleResponse {
  return applyRestoreService(request, "undo");
}

export function redoScheduleService(
  request: RestoreScheduleRequest
): RestoreScheduleResponse {
  return applyRestoreService(request, "redo");
}

// ---------------------------------------------------------------------------
// 5. Explicit Session Check-in (Done / Missed)
// ---------------------------------------------------------------------------

/**
 * Explicitly marks a single ended `scheduled` activity session as
 * `"completed"` or `"missed"`, updates `ActivityProgress` consistently
 * without double-counting, advances schedule version, stamps the new canonical
 * `constraintsFingerprint`, and clears stale Undo snapshots.
 */
export function markSessionStatusService(
  request: MarkSessionStatusRequest
): MarkSessionStatusResponse {
  try {
    if (!isRecord(request) || !isRecord(request.inputs) || !isRecord(request.currentSchedule)) {
      return {
        ok: false,
        reason: "invalid_state",
        message: "Invalid session check-in request.",
      };
    }

    const { currentSchedule, history, inputs, sessionId, newStatus } = request;
    if (newStatus !== "completed" && newStatus !== "missed") {
      return {
        ok: false,
        reason: "invalid_state",
        message: 'Session check-in status must be "completed" or "missed".',
      };
    }

    const currentFpRes = safeComputeConstraintsFingerprint(toFingerprintInput(inputs));
    if (!currentFpRes.ok) {
      return {
        ok: false,
        reason: "validation_failed",
        message: formatFirstValidationError(
          currentFpRes.validation.errors,
          "Current scheduling inputs are invalid."
        ),
      };
    }
    if (
      !isValidConstraintsFingerprint(currentSchedule.constraintsFingerprint) ||
      currentSchedule.constraintsFingerprint !== currentFpRes.fingerprint
    ) {
      return {
        ok: false,
        reason: "stale_constraints",
        message:
          "Your inputs changed since this schedule was generated. Regenerate your week before checking in sessions.",
      };
    }

    const targetIdx = currentSchedule.sessions.findIndex((s) => s.id === sessionId);
    if (targetIdx < 0) {
      return {
        ok: false,
        reason: "not_found",
        message: "That scheduled session was not found in the current plan.",
      };
    }

    const targetSession = currentSchedule.sessions[targetIdx];
    if (targetSession.sourceType !== "activity" || targetSession.isLocked) {
      return {
        ok: false,
        reason: "invalid_state",
        message: "Fixed commitments and protected breaks cannot be checked in.",
      };
    }

    if (targetSession.status !== "scheduled") {
      return {
        ok: false,
        reason: "invalid_state",
        message: `This session is already marked "${targetSession.status}".`,
      };
    }

    const effectiveNow =
      request.now ?? getLocalNowInTimezone(inputs.availability.timezone);
    if (!hasSessionEnded(targetSession, effectiveNow)) {
      return {
        ok: false,
        reason: "session_not_ended",
        message: "You can only mark a session Done or Missed after it has ended.",
      };
    }

    const activity = inputs.activities.find((a) => a.id === targetSession.sourceId);
    if (!activity) {
      return {
        ok: false,
        reason: "not_found",
        message: "The activity for this session could not be found.",
      };
    }

    const updatedAt = request.updatedAt ?? new Date().toISOString();
    const nextProgress = applySessionCheckinToProgress({
      progressList: inputs.progress ?? [],
      activity,
      session: targetSession as ActivityScheduledSession,
      newStatus,
      weekStartDate: inputs.weekStartDate,
      updatedAt,
      createId: () => randomUUID(),
    });

    const nextFpRes = safeComputeConstraintsFingerprint(
      toFingerprintInput(inputs, { progress: nextProgress })
    );
    if (!nextFpRes.ok) {
      return {
        ok: false,
        reason: "validation_failed",
        message: formatFirstValidationError(
          nextFpRes.validation.errors,
          "Updated progress failed validation."
        ),
      };
    }

    const clonedSchedule = structuredClone(currentSchedule);
    const updatedSess = clonedSchedule.sessions[targetIdx] as ActivityScheduledSession;
    updatedSess.status = newStatus;

    // Update this activity's weekly summary without double-counting completedByDate
    const summaryItem = clonedSchedule.activitySummaries.find(
      (s) => s.activityId === activity.id
    );
    if (summaryItem) {
      const prevScheduled = summaryItem.scheduledMinutes;
      const prevShortfall = summaryItem.shortfallMinutes;
      const prevRequested = prevScheduled + prevShortfall;
      const nextScheduled = Math.max(0, prevScheduled - updatedSess.durationMinutes);
      summaryItem.scheduledMinutes = nextScheduled;

      if (newStatus === "completed") {
        summaryItem.completedMinutes += updatedSess.durationMinutes;
      }

      if (newStatus === "missed") {
        // Recompute remaining shortfall directly from pre-check-in requested demand
        // (scheduled + shortfall) so multi-week total targets, fractional count targets,
        // and existing shortfalls are never double-counted or overstated.
        const nextShortfall = Math.max(0, prevRequested - nextScheduled);
        summaryItem.shortfallMinutes = nextShortfall;
        summaryItem.hitTarget = nextShortfall === 0;
        const meetsMinNow =
          activity.target.mode === "minimum" &&
          summaryItem.minimumMinutes !== undefined
            ? nextShortfall <=
              Math.max(0, summaryItem.targetMinutes - summaryItem.minimumMinutes)
            : nextShortfall === 0;
        summaryItem.hitMinimum = summaryItem.hitMinimum && meetsMinNow;

        const shortfallUnits =
          activity.target.unit === "count"
            ? Number(
                (nextShortfall / activity.target.estimatedMinutesPerUnit).toFixed(2)
              )
            : undefined;
        const existingShortfall = clonedSchedule.shortfalls.find(
          (sf) => sf.activityId === activity.id
        );
        if (nextShortfall > 0) {
          const explanation = `${nextShortfall}m of "${activity.title}" is currently unscheduled after marking a session missed. Open Week Rescue to reschedule it.`;
          if (existingShortfall) {
            existingShortfall.requestedMinutes = prevRequested;
            existingShortfall.scheduledMinutes = nextScheduled;
            existingShortfall.shortfallMinutes = nextShortfall;
            if (shortfallUnits !== undefined) {
              existingShortfall.shortfallUnits = shortfallUnits;
            } else {
              delete existingShortfall.shortfallUnits;
            }
            existingShortfall.explanation = explanation;
          } else {
            clonedSchedule.shortfalls.push({
              activityId: activity.id,
              activityTitle: activity.title,
              targetMode: activity.target.mode,
              requestedMinutes: prevRequested,
              scheduledMinutes: nextScheduled,
              shortfallMinutes: nextShortfall,
              ...(shortfallUnits !== undefined ? { shortfallUnits } : {}),
              reason: "insufficient_free_time",
              explanation,
            });
            clonedSchedule.shortfalls.sort((a, b) =>
              a.activityId < b.activityId ? -1 : a.activityId > b.activityId ? 1 : 0
            );
          }
        } else if (existingShortfall) {
          clonedSchedule.shortfalls = clonedSchedule.shortfalls.filter(
            (sf) => sf.activityId !== activity.id
          );
        }
      }
    }

    if (newStatus === "missed") {
      clonedSchedule.summary.totalShortfallMinutes =
        clonedSchedule.activitySummaries.reduce(
          (sum, s) => sum + s.shortfallMinutes,
          0
        );
      clonedSchedule.summary.isFullyFeasible =
        clonedSchedule.summary.totalShortfallMinutes === 0;
    }

    clonedSchedule.summary.scheduledActivityMinutes = clonedSchedule.sessions.reduce(
      (sum, s) =>
        s.sourceType === "activity" && s.status === "scheduled"
          ? sum + s.durationMinutes
          : sum,
      0
    );
    clonedSchedule.version = currentSchedule.version + 1;
    clonedSchedule.generatedAt = updatedAt;
    clonedSchedule.generatedBy = "manual_edit";
    delete clonedSchedule.restoredFromVersion;

    const stampedSchedule = stampScheduleWithFingerprint(
      clonedSchedule,
      nextFpRes.fingerprint
    );

    const nextHistory =
      history && history.scheduleId === stampedSchedule.id
        ? resetHistoryOnConstraintsChange(history)
        : createHistoryState(stampedSchedule.id);

    return {
      ok: true,
      schedule: stampedSchedule,
      history: nextHistory,
      progress: nextProgress,
    };
  } catch (err) {
    return {
      ok: false,
      reason: "internal_error",
      message:
        err instanceof Error
          ? err.message
          : "Unexpected error while updating session status.",
    };
  }
}

// ---------------------------------------------------------------------------
// 6. Read-Only "Can I Say Yes?" Simulation
// ---------------------------------------------------------------------------

export interface SimulateCommitmentServiceInput {
  baselineSchedule: import("../scheduler/types").WeeklySchedule;
  inputs: PlannerInputsPayload;
  proposed: ProposedCommitment;
  now: {
    date: import("../scheduler/types").IsoDate;
    minute: number;
  };
  isBaselineStale?: boolean;
}

export type SimulateCommitmentServiceResult =
  | {
      ok: true;
      simulation: SimulationSuccess;
    }
  | {
      ok: false;
      reason: "stale_constraints" | "validation_failed" | "internal_error";
      message: string;
      validation?: import("../scheduler/types").ValidationResult;
    };

const VALID_FIXED_COMMITMENT_TYPES = new Set<FixedCommitmentType>([
  "lecture",
  "lab",
  "seminar",
  "exam",
  "work_shift",
  "appointment",
  "commute",
  "other",
]);

type SanitizedProposedResult =
  | { ok: true; proposed: ProposedCommitment }
  | { ok: false; message: string; validation: import("../scheduler/types").ValidationResult };

function sanitizeProposedCommitment(raw: unknown): SanitizedProposedResult {
  if (!isRecord(raw) || !isRecord(raw.timeRange)) {
    return {
      ok: false,
      message: "Proposed commitment must include a valid date and timeRange.",
      validation: {
        valid: false,
        errors: [
          {
            severity: "error",
            code: "INVALID_PROPOSED_COMMITMENT",
            field: "proposed",
            message: "Proposed commitment must include a valid date and timeRange.",
          },
        ],
        warnings: [],
      },
    };
  }

  if (raw.title !== undefined && typeof raw.title !== "string") {
    return {
      ok: false,
      message: "proposed.title: Proposed commitment title must be a string.",
      validation: {
        valid: false,
        errors: [
          {
            severity: "error",
            code: "INVALID_TITLE",
            field: "proposed.title",
            message: "Proposed commitment title must be a string.",
          },
        ],
        warnings: [],
      },
    };
  }

  if (raw.type !== undefined) {
    if (
      typeof raw.type !== "string" ||
      !VALID_FIXED_COMMITMENT_TYPES.has(raw.type as FixedCommitmentType)
    ) {
      return {
        ok: false,
        message: `proposed.type: Invalid commitment type "${typeof raw.type === "string" ? raw.type : String(raw.type)}".`,
        validation: {
          valid: false,
          errors: [
            {
              severity: "error",
              code: "INVALID_COMMITMENT_TYPE",
              field: "proposed.type",
              message:
                "Commitment type must be one of: lecture, lab, seminar, exam, work_shift, appointment, commute, other.",
            },
          ],
          warnings: [],
        },
      };
    }
  }

  const sanitized: ProposedCommitment = {
    date: raw.date as string,
    timeRange: {
      startMinute: raw.timeRange.startMinute as number,
      endMinute: raw.timeRange.endMinute as number,
    },
  };
  if (raw.title !== undefined) {
    sanitized.title = raw.title;
  }
  if (raw.type !== undefined) {
    sanitized.type = raw.type as FixedCommitmentType;
  }
  if (raw.bufferBeforeMinutes !== undefined) {
    sanitized.bufferBeforeMinutes = raw.bufferBeforeMinutes as number;
  }
  if (raw.bufferAfterMinutes !== undefined) {
    sanitized.bufferAfterMinutes = raw.bufferAfterMinutes as number;
  }
  return { ok: true, proposed: sanitized };
}

/**
 * Pure server-side wrapper around `simulateCommitment()`:
 * - Explicitly validates `inputs.availability.timezone` (never falls back to host clock).
 * - Computes canonical `expectedFingerprint` server-side via `safeComputeConstraintsFingerprint()`.
 * - Fails closed on `isBaselineStale`, fingerprint mismatch, or invalid inputs.
 * - Never mutates inputs, baseline schedule, history, or any external store.
 * - Returns sanitized error messages without leaking stack traces or internals.
 */
export function simulateCommitmentService(
  request: SimulateCommitmentServiceInput
): SimulateCommitmentServiceResult {
  try {
    if (
      !isRecord(request) ||
      !isRecord(request.baselineSchedule) ||
      !isRecord(request.inputs) ||
      !isRecord(request.now)
    ) {
      return {
        ok: false,
        reason: "validation_failed",
        message: "Simulation request must include baselineSchedule, inputs, proposed, and now.",
        validation: {
          valid: false,
          errors: [
            {
              severity: "error",
              code: "INVALID_INPUT",
              field: "request",
              message: "Invalid simulation request payload.",
            },
          ],
          warnings: [],
        },
      };
    }

    const timezone = isRecord(request.inputs.availability)
      ? request.inputs.availability.timezone
      : undefined;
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

    if (request.isBaselineStale === true) {
      return {
        ok: false,
        reason: "stale_constraints",
        message:
          "Your schedule inputs changed since this plan was generated. Recalculate your week before checking a new commitment.",
        validation: {
          valid: false,
          errors: [
            {
              severity: "error",
              code: "STALE_BASELINE",
              field: "baselineSchedule",
              message:
                "Your baseline schedule is out of date. Regenerate your week before checking a new commitment.",
            },
          ],
          warnings: [],
        },
      };
    }

    const sanitizedProposed = sanitizeProposedCommitment(request.proposed);
    if (!sanitizedProposed.ok) {
      return {
        ok: false,
        reason: "validation_failed",
        message: sanitizedProposed.message,
        validation: sanitizedProposed.validation,
      };
    }

    // Compute canonical fingerprint strictly from persisted authoritative inputs
    // (using persisted cutoff, never advancing cutoff to `now` for fingerprint comparison).
    const fpResult = safeComputeConstraintsFingerprint(
      toFingerprintInput(request.inputs)
    );
    if (!fpResult.ok) {
      return {
        ok: false,
        reason: "validation_failed",
        message: formatFirstValidationError(
          fpResult.validation.errors,
          "Current scheduling inputs are invalid."
        ),
        validation: fpResult.validation,
      };
    }

    const result = simulateCommitment({
      baselineSchedule: request.baselineSchedule,
      schedulerInput: {
        weekStartDate: request.inputs.weekStartDate,
        availability: request.inputs.availability,
        fixedCommitments: request.inputs.fixedCommitments,
        activities: request.inputs.activities,
        progress: request.inputs.progress,
        priorProgressTotals: request.inputs.priorProgressTotals,
        cutoff: request.inputs.cutoff,
        temporaryBlockedIntervals: request.inputs.temporaryBlockedIntervals,
      },
      rescueEvents: request.inputs.rescueEvents,
      proposed: sanitizedProposed.proposed,
      now: {
        date: request.now.date,
        minute: request.now.minute,
      },
      expectedFingerprint: fpResult.fingerprint,
      isBaselineStale: request.isBaselineStale,
    });

    if (!result.ok) {
      const firstCode = result.validation.errors[0]?.code;
      return {
        ok: false,
        reason:
          firstCode === "STALE_BASELINE"
            ? "stale_constraints"
            : "validation_failed",
        message: formatFirstValidationError(
          result.validation.errors,
          "Proposed commitment could not be simulated."
        ),
        validation: result.validation,
      };
    }

    return {
      ok: true,
      simulation: result,
    };
  } catch {
    return {
      ok: false,
      reason: "internal_error",
      message: "Unexpected error while simulating this commitment.",
    };
  }
}
