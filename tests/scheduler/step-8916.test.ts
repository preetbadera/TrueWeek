/**
 * TrueWeek Step 8.9.16 — Regression Tests for All Four Final Corrections
 *
 * Issue 1: Never generate new work in the past (current-week cutoff, Thursday
 *          evening regeneration, historical preservation, future-week immunity).
 * Issue 2: Directly marked missed sessions appear in Week Rescue, are preselected,
 *          recover cleanly without a blocked window, and cannot be recovered twice.
 * Issue 3: Successful recovery clears unresolved missed count, preserves history,
 *          distinguishes rescheduled vs completed-after-recovery, and Undo/Re-apply
 *          restores both states symmetrically.
 * Issue 4: Evening Week Rescue defaults (7:30 PM, late night, Sunday night, future).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyMissedSessions,
  computeHonestWeekBreakdown,
  getDefaultBlockedWindow,
  getRecoverableMissedSessions,
  resolveEffectivePlanningCutoff,
} from "../../src/lib/planner/session-status";
import {
  applyRescueService,
  generateRescueService,
  markSessionStatusService,
  planWeekService,
  redoScheduleService,
  undoScheduleService,
} from "../../src/lib/planner/server-service";
import type { PlannerInputsPayload } from "../../src/lib/planner/types";
import type {
  ActivityScheduledSession,
  WeeklySchedule,
} from "../../src/lib/scheduler/types";
import {
  makeActivity,
  makeAvailability,
  makeCommitment,
  makeRescueEvent,
  TEST_WEEK_START,
} from "./fixtures";

function buildWeekInputs(): PlannerInputsPayload {
  return {
    weekStartDate: TEST_WEEK_START, // Monday 2026-10-12 .. Sunday 2026-10-18
    availability: makeAvailability({
      usableWindowsForDay: (day) =>
        day === 6
          ? [{ startMinute: 600, endMinute: 1140 }] // Sun 10:00–19:00
          : [{ startMinute: 480, endMinute: 1260 }], // Mon–Sat 08:00–21:00
      protectedBreaks: [],
    }),
    fixedCommitments: [
      makeCommitment({
        id: "fix-econ",
        title: "Economics Lecture",
        recurrence: { pattern: "weekly", daysOfWeek: [0, 2], startDate: "2026-10-05" },
        timeRange: { startMinute: 540, endMinute: 660 },
      }),
    ],
    activities: [
      makeActivity({
        id: "act-essay",
        title: "Policy Essay",
        category: "assignment",
        priority: 1,
        isDeadlineBased: true,
        dueDate: "2026-10-18",
        target: {
          mode: "fixed",
          unit: "minutes",
          period: "weekly",
          targetValue: 240,
        },
        preferences: {
          minSessionMinutes: 60,
          maxSessionMinutes: 120,
          canSplit: true,
          preferredTimeOfDay: "morning",
          avoidRestDays: true,
        },
      }),
      makeActivity({
        id: "act-reading",
        title: "Literature Reading",
        category: "coursework",
        priority: 2,
        target: {
          mode: "flexible",
          unit: "minutes",
          period: "weekly",
          targetValue: 180,
        },
        preferences: {
          minSessionMinutes: 60,
          maxSessionMinutes: 60,
          canSplit: true,
          preferredTimeOfDay: "morning",
          avoidRestDays: true,
        },
      }),
    ],
    progress: [],
    priorProgressTotals: [],
    temporaryBlockedIntervals: [],
    rescueEvents: [],
  };
}

function getActivitySessions(schedule: WeeklySchedule): ActivityScheduledSession[] {
  return schedule.sessions.filter(
    (s): s is ActivityScheduledSession => s.sourceType === "activity"
  );
}

describe("Step 8.9.16 Issue 1 — Never generate new work in the past", () => {
  it("places zero sessions on Mon–Thu when generating a fresh plan on Friday morning", () => {
    const inputs = buildWeekInputs();
    const fridayNow = { date: "2026-10-16", minute: 540 }; // Fri 09:00

    const plan = planWeekService({
      ...inputs,
      now: fridayNow,
      generatedAt: "2026-10-16T03:30:00Z",
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    assert.deepEqual(plan.appliedCutoff, {
      effectiveDate: "2026-10-16",
      effectiveMinute: 540,
    });

    const actSessions = getActivitySessions(plan.schedule);
    assert.ok(actSessions.length > 0, "Expected future Fri–Sun activity sessions");
    for (const s of actSessions) {
      const isPast =
        s.date < fridayNow.date ||
        (s.date === fridayNow.date && s.timeRange.startMinute < fridayNow.minute);
      assert.equal(isPast, false, `Unexpected past session on ${s.date} at ${s.timeRange.startMinute}`);
    }

    const breakdown = computeHonestWeekBreakdown(plan.schedule, fridayNow);
    assert.equal(breakdown.needsCheckinCount, 0);
    assert.equal(breakdown.needsCheckinMinutes, 0);
  });

  it("preserves past sessions and never increases needs-check-in when regenerating on Thursday evening", () => {
    const inputs = buildWeekInputs();
    const initial = planWeekService({
      ...inputs,
      generatedAt: "2026-10-12T06:00:00Z",
    });
    assert.equal(initial.ok, true);
    if (!initial.ok) return;

    // Mark first ended session Completed to verify confirmed history stays intact
    const firstSess = getActivitySessions(initial.schedule)[0];
    const doneRes = markSessionStatusService({
      currentSchedule: initial.schedule,
      history: initial.history,
      inputs,
      sessionId: firstSess.id,
      newStatus: "completed",
      now: { date: "2026-10-15", minute: 1170 }, // Thu 19:30
      updatedAt: "2026-10-15T14:00:00Z",
    });
    assert.equal(doneRes.ok, true);
    if (!doneRes.ok) return;

    const thuEvening = { date: "2026-10-15", minute: 1170 }; // Thu 19:30
    const beforeBreakdown = computeHonestWeekBreakdown(doneRes.schedule, thuEvening);
    const beforePastIds = getActivitySessions(doneRes.schedule)
      .filter((s) => s.date < thuEvening.date || (s.date === thuEvening.date && s.timeRange.endMinute <= thuEvening.minute))
      .map((s) => s.id)
      .sort();

    // Regenerate on Thursday evening
    const regen = planWeekService({
      ...inputs,
      progress: doneRes.progress,
      previousSchedule: doneRes.schedule,
      previousHistory: doneRes.history,
      now: thuEvening,
      generatedBy: "recalculate",
      generatedAt: "2026-10-15T14:05:00Z",
    });
    assert.equal(regen.ok, true);
    if (!regen.ok) return;

    const afterBreakdown = computeHonestWeekBreakdown(regen.schedule, thuEvening);
    // Completed session preserved
    const preservedDone = getActivitySessions(regen.schedule).find((s) => s.id === firstSess.id);
    assert.equal(preservedDone?.status, "completed");

    // Needs-check-in MUST NOT increase on regeneration
    assert.equal(afterBreakdown.needsCheckinCount, beforeBreakdown.needsCheckinCount);
    assert.equal(afterBreakdown.needsCheckinMinutes, beforeBreakdown.needsCheckinMinutes);

    // Every past session ID matches the exact pre-regeneration past set (no new past blocks)
    const afterPastIds = getActivitySessions(regen.schedule)
      .filter((s) => s.date < thuEvening.date || (s.date === thuEvening.date && s.timeRange.endMinute <= thuEvening.minute))
      .map((s) => s.id)
      .sort();
    assert.deepEqual(afterPastIds, beforePastIds);
  });

  it("does not apply current-week cutoff to future weeks", () => {
    const cutoff = resolveEffectivePlanningCutoff({
      weekStartDate: "2026-10-19", // Next Monday (future week)
      existingCutoff: undefined,
      now: { date: "2026-10-16", minute: 900 }, // Friday
    });
    assert.equal(cutoff, undefined);

    const preserved = resolveEffectivePlanningCutoff({
      weekStartDate: "2026-10-12",
      existingCutoff: { effectiveDate: "2026-10-17", effectiveMinute: 600 }, // already later
      now: { date: "2026-10-16", minute: 540 },
    });
    assert.deepEqual(preserved, { effectiveDate: "2026-10-17", effectiveMinute: 600 });
  });
});

describe("Step 8.9.16 Issues 2 & 3 — Direct missed recovery, warning clearance & Undo/Re-apply", () => {
  it("exposes directly missed session preselected, recovers without blockedWindow, clears unresolved missed warning, and round-trips Undo/Re-apply", () => {
    const inputs = buildWeekInputs();
    const plan = planWeekService({
      ...inputs,
      generatedAt: "2026-10-12T06:00:00Z",
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const essayMon = getActivitySessions(plan.schedule).find(
      (s) => s.sourceId === "act-essay" && s.durationMinutes === 120
    )!;
    assert.ok(essayMon);

    const fridayNow = { date: "2026-10-16", minute: 540 }; // Fri 09:00

    // 1. Mark essayMon directly Missed on calendar
    const missedRes = markSessionStatusService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      sessionId: essayMon.id,
      newStatus: "missed",
      now: fridayNow,
      updatedAt: "2026-10-16T03:30:00Z",
    });
    assert.equal(missedRes.ok, true);
    if (!missedRes.ok) return;

    const inputsAfterMiss: PlannerInputsPayload = {
      ...inputs,
      progress: missedRes.progress,
    };

    // Unresolved direct miss appears in `unresolvedMissed` (preselected); ended scheduled appear in `unconfirmedEnded` (unchecked)
    const beforeLists = getRecoverableMissedSessions(
      missedRes.schedule,
      fridayNow,
      []
    );
    assert.ok(
      beforeLists.unresolvedMissed.some((s) => s.id === essayMon.id),
      "Directly missed session must appear in unresolvedMissed picker"
    );
    assert.equal(
      beforeLists.unconfirmedEnded.some((s) => s.id === essayMon.id),
      false
    );

    const beforeBreakdown = computeHonestWeekBreakdown(missedRes.schedule, fridayNow, []);
    assert.equal(beforeBreakdown.missedCount, 1);
    assert.equal(beforeBreakdown.missedMinutes, 120);
    assert.equal(beforeBreakdown.recoveredMissedCount, 0);
    assert.equal(beforeBreakdown.isAllClear, false);

    // 2. Generate & apply Week Rescue for the directly missed session with NO blockedWindow
    const rescueEvent = makeRescueEvent({
      id: "rsc-direct-miss",
      triggerType: "missed_session",
      triggerSummary: "Recover directly missed essay block",
      effectiveDate: fridayNow.date,
      effectiveMinute: fridayNow.minute,
      affectedActivityIds: ["act-essay"],
      blockedWindow: undefined,
      sourceScheduleVersion: missedRes.schedule.version,
    });
    const gen = generateRescueService({
      currentSchedule: missedRes.schedule,
      inputs: inputsAfterMiss,
      event: rescueEvent,
      missedSessionIds: [essayMon.id],
      generatedAt: "2026-10-16T03:35:00Z",
    });
    assert.equal(gen.ok, true, gen.ok ? "" : gen.message);
    if (!gen.ok || !gen.recommendedOptionId) return;

    const applied = applyRescueService({
      currentSchedule: missedRes.schedule,
      history: missedRes.history,
      inputs: inputsAfterMiss,
      event: gen.event,
      selectedOptionId: gen.recommendedOptionId,
      resolvedAt: "2026-10-16T03:36:00Z",
    });
    assert.equal(applied.ok, true, applied.ok ? "" : applied.message);
    if (!applied.ok) return;

    // Crucial: missedMinutes must NOT be double-counted (already 120 from direct miss)
    assert.equal(applied.progressUpdated, false);
    assert.equal(
      applied.progress.find((p) => p.activityId === "act-essay")?.missedMinutes,
      120
    );

    // Original missed session record is preserved in schedule.sessions
    const preservedMiss = getActivitySessions(applied.schedule).find(
      (s) => s.id === essayMon.id
    );
    assert.equal(preservedMiss?.status, "missed");

    // Issue 3: unresolved missed count cleared, rescheduled count populated, NOT counted as completed!
    const recoveredMap = classifyMissedSessions(applied.schedule, applied.rescueEvents);
    assert.equal(recoveredMap.get(essayMon.id), "rescheduled");

    const afterBreakdown = computeHonestWeekBreakdown(
      applied.schedule,
      fridayNow,
      applied.rescueEvents
    );
    assert.equal(afterBreakdown.missedCount, 0);
    assert.equal(afterBreakdown.missedMinutes, 0);
    assert.equal(afterBreakdown.recoveredMissedCount, 1);
    assert.equal(afterBreakdown.recoveredMissedMinutes, 120);
    assert.equal(afterBreakdown.completedMinutes, 0);
    assert.equal(afterBreakdown.completedPercent, 0);

    // Already-recovered session must NOT appear in Week Rescue picker again
    const afterLists = getRecoverableMissedSessions(
      applied.schedule,
      fridayNow,
      applied.rescueEvents
    );
    assert.equal(
      afterLists.unresolvedMissed.some((s) => s.id === essayMon.id),
      false
    );

    // Backend rejects trying to recover the already-recovered session again
    const dupGen = generateRescueService({
      currentSchedule: applied.schedule,
      inputs: {
        ...inputsAfterMiss,
        cutoff: applied.appliedCutoff,
        rescueEvents: applied.rescueEvents,
      },
      event: makeRescueEvent({
        id: "rsc-dup",
        triggerType: "missed_session",
        triggerSummary: "Duplicate recovery attempt",
        effectiveDate: fridayNow.date,
        effectiveMinute: fridayNow.minute,
        affectedActivityIds: ["act-essay"],
        blockedWindow: undefined,
        sourceScheduleVersion: applied.schedule.version,
      }),
      existingRescueEvents: applied.rescueEvents,
      missedSessionIds: [essayMon.id],
    });
    assert.equal(dupGen.ok, false);

    // 3. Undo restores unresolved missed state accurately
    const undone = undoScheduleService({
      history: applied.history,
      currentSchedule: applied.schedule,
      inputs: {
        ...inputsAfterMiss,
        cutoff: applied.appliedCutoff,
        rescueEvents: applied.rescueEvents,
        progress: applied.progress,
      },
      expectedVersion: applied.schedule.version,
      previousCutoff: applied.previousCutoff,
    });
    assert.equal(undone.ok, true);
    if (!undone.ok) return;

    const undoneBreakdown = computeHonestWeekBreakdown(
      undone.schedule,
      fridayNow,
      undone.rescueEvents
    );
    assert.equal(undoneBreakdown.missedCount, 1);
    assert.equal(undoneBreakdown.recoveredMissedCount, 0);
    assert.equal(
      undone.progress.find((p) => p.activityId === "act-essay")?.missedMinutes,
      120
    );

    // 4. Re-apply restores recovered/rescheduled state accurately
    const redone = redoScheduleService({
      history: undone.history,
      currentSchedule: undone.schedule,
      inputs: {
        ...inputsAfterMiss,
        cutoff: undone.cutoffUpdated ? undone.nextCutoff ?? undefined : undefined,
        rescueEvents: undone.rescueEvents,
        progress: undone.progress,
      },
      expectedVersion: undone.schedule.version,
      previousCutoff: applied.previousCutoff,
    });
    assert.equal(redone.ok, true);
    if (!redone.ok) return;

    const redoneBreakdown = computeHonestWeekBreakdown(
      redone.schedule,
      fridayNow,
      redone.rescueEvents
    );
    assert.equal(redoneBreakdown.missedCount, 0);
    assert.equal(redoneBreakdown.recoveredMissedCount, 1);
    assert.equal(redoneBreakdown.completedMinutes, 0);
  });
});

describe("Step 8.9.16 Issue 4 — Evening Week Rescue blocked-window defaults", () => {
  it("never defaults to elapsed 11 AM–2 PM at 7:30 PM, late night, Sunday night, or future weeks", () => {
    // 7:30 PM Friday (1170m) -> 20:00–22:00 same day
    const evening = getDefaultBlockedWindow("2026-10-12", {
      date: "2026-10-16",
      minute: 19 * 60 + 30,
    });
    assert.equal(evening.date, "2026-10-16");
    assert.equal(evening.startTime, "20:00");
    assert.equal(evening.endTime, "22:00");
    assert.equal(evening.endOfDay, false);

    // 11:30 PM Friday -> rolls to Saturday 09:00–11:00
    const lateFri = getDefaultBlockedWindow("2026-10-12", {
      date: "2026-10-16",
      minute: 23 * 60 + 30,
    });
    assert.equal(lateFri.date, "2026-10-17");
    assert.equal(lateFri.startTime, "09:00");
    assert.equal(lateFri.endTime, "11:00");

    // 11:30 PM Sunday (final day of week) -> stays on Sunday 23:30–23:59 (endOfDay)
    const lateSun = getDefaultBlockedWindow("2026-10-12", {
      date: "2026-10-18",
      minute: 23 * 60 + 30,
    });
    assert.equal(lateSun.date, "2026-10-18");
    assert.equal(lateSun.startTime, "23:30");
    assert.equal(lateSun.endOfDay, true);

    // Future week -> Monday 09:00–11:00
    const future = getDefaultBlockedWindow("2026-10-19", {
      date: "2026-10-16",
      minute: 19 * 60 + 30,
    });
    assert.equal(future.date, "2026-10-19");
    assert.equal(future.startTime, "09:00");
    assert.equal(future.endTime, "11:00");
  });
});

describe("Step 8.9.17 — Shift-only recovery detection (zero addedSessions)", () => {
  it("detects recovery via movedSessions with zero addedSessions, distinguishes rescheduled vs completed_after_recovery, rejects duplicate recovery, and reverts cleanly on Undo/Re-apply", () => {
    const inputs = buildWeekInputs();
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const essayMon = getActivitySessions(plan.schedule).find(
      (s) => s.sourceId === "act-essay" && s.durationMinutes === 120
    )!;
    assert.ok(essayMon);

    const fridayNow = { date: "2026-10-16", minute: 540 };
    const missedRes = markSessionStatusService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      sessionId: essayMon.id,
      newStatus: "missed",
      now: fridayNow,
      updatedAt: "2026-10-16T03:30:00Z",
    });
    assert.equal(missedRes.ok, true);
    if (!missedRes.ok) return;

    // Build a replacement session on Friday matching the exact 120m duration
    const replacementSession: ActivityScheduledSession = {
      ...essayMon,
      id: "sess-essay-fri-replacement",
      date: "2026-10-16",
      dayOfWeek: 4,
      timeRange: { startMinute: 600, endMinute: 720 }, // Fri 10:00–12:00
      status: "scheduled",
    };

    const scheduleAfterShift: WeeklySchedule = {
      ...missedRes.schedule,
      version: missedRes.schedule.version + 1,
      sessions: [...missedRes.schedule.sessions, replacementSession],
    };

    // Valid shift-only WeekRescueEvent: zero addedSessions, explicit movedSessions entry
    const shiftEvent = makeRescueEvent({
      id: "rsc-shift-only",
      triggerType: "missed_session",
      triggerSummary: "Shift missed essay to Friday",
      effectiveDate: fridayNow.date,
      effectiveMinute: fridayNow.minute,
      affectedActivityIds: ["act-essay"],
      blockedWindow: undefined,
      sourceScheduleVersion: missedRes.schedule.version,
      status: "applied",
      appliedOptionId: "rsc-shift-only:opt-shift",
      resolvedAt: "2026-10-16T03:35:00Z",
      options: [
        {
          id: "rsc-shift-only:opt-shift",
          label: "Move missed essay to Friday",
          summary: "Shifts your missed session to Friday morning.",
          strategy: "shift_within_week",
          isFullyFeasible: true,
          recoveryCost: {
            minutesAddedToRemainingWeek: 120,
            freeTimeReducedMinutes: 120,
            restDayMinutesAdded: 0,
            lateEveningMinutesAdded: 0,
            flexibleMinutesTrimmed: 0,
            minimumTargetShortfallMinutes: 0,
            fixedTargetShortfallMinutes: 0,
            unresolvedShortfallMinutes: 0,
            goalAdjustments: [],
            fixedCommitmentsTouched: 0,
            severity: "low",
            costScore: 120,
          },
          diff: {
            addedSessions: [], // ZERO addedSessions!
            removedSessionIds: [],
            movedSessions: [
              {
                sessionId: essayMon.id,
                title: essayMon.title,
                fromDate: essayMon.date,
                fromRange: { ...essayMon.timeRange },
                toDate: replacementSession.date,
                toRange: { ...replacementSession.timeRange },
              },
            ],
            shortenedSessions: [],
          },
          resultingSchedule: scheduleAfterShift,
        },
      ],
    });

    // 1. Classified as rescheduled; Completed % stays strictly 0%
    const mapAfterShift = classifyMissedSessions(scheduleAfterShift, [shiftEvent]);
    assert.equal(mapAfterShift.get(essayMon.id), "rescheduled");
    const bdAfterShift = computeHonestWeekBreakdown(scheduleAfterShift, fridayNow, [shiftEvent]);
    assert.equal(bdAfterShift.missedCount, 0);
    assert.equal(bdAfterShift.recoveredMissedCount, 1);
    assert.equal(bdAfterShift.completedMinutes, 0);
    assert.equal(bdAfterShift.completedPercent, 0);

    // 2. Duplicate recovery rejected via rescue.ts
    const dupGen = generateRescueService({
      currentSchedule: scheduleAfterShift,
      inputs: {
        ...inputs,
        progress: missedRes.progress,
        rescueEvents: [shiftEvent],
      },
      event: makeRescueEvent({
        id: "rsc-shift-dup",
        triggerType: "missed_session",
        triggerSummary: "Duplicate shift recovery",
        effectiveDate: fridayNow.date,
        effectiveMinute: fridayNow.minute,
        affectedActivityIds: ["act-essay"],
        blockedWindow: undefined,
        sourceScheduleVersion: scheduleAfterShift.version,
      }),
      existingRescueEvents: [shiftEvent],
      missedSessionIds: [essayMon.id],
    });
    assert.equal(dupGen.ok, false);
    if (!dupGen.ok) {
      assert.equal(dupGen.validation?.errors[0]?.code, "MISSED_SESSION_ALREADY_RECOVERED");
    }

    // 3. Undo (event reverted) immediately restores unresolved missed state
    const revertedEvent = { ...shiftEvent, status: "reverted" as const };
    const bdAfterUndo = computeHonestWeekBreakdown(scheduleAfterShift, fridayNow, [revertedEvent]);
    assert.equal(bdAfterUndo.missedCount, 1);
    assert.equal(bdAfterUndo.recoveredMissedCount, 0);

    // 4. Re-apply (event applied) restores rescheduled state
    const bdAfterRedo = computeHonestWeekBreakdown(scheduleAfterShift, fridayNow, [shiftEvent]);
    assert.equal(bdAfterRedo.missedCount, 0);
    assert.equal(bdAfterRedo.recoveredMissedCount, 1);

    // 5. Completing the moved Friday replacement transitions state to completed_after_recovery
    const scheduleAfterDone: WeeklySchedule = {
      ...scheduleAfterShift,
      sessions: scheduleAfterShift.sessions.map((s) =>
        s.sourceType === "activity" && s.id === replacementSession.id
          ? { ...s, status: "completed" as const }
          : s
      ),
    };
    const mapAfterDone = classifyMissedSessions(scheduleAfterDone, [shiftEvent]);
    assert.equal(mapAfterDone.get(essayMon.id), "completed_after_recovery");

    // 6. Missing the replacement block reverts original missed session to unresolved honestly
    const scheduleAfterRemiss: WeeklySchedule = {
      ...scheduleAfterShift,
      sessions: scheduleAfterShift.sessions.map((s) =>
        s.sourceType === "activity" && s.id === replacementSession.id
          ? { ...s, status: "missed" as const }
          : s
      ),
    };
    const mapAfterRemiss = classifyMissedSessions(scheduleAfterRemiss, [shiftEvent]);
    assert.equal(mapAfterRemiss.get(essayMon.id), "unresolved");
  });

  it("never credits unrelated preserved sessions, aggregate-only goalAdjustments deltas, unrelated moves, trimmed/deferred targets, or partial recoveries", () => {
    const inputs = buildWeekInputs();
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const essayMon = getActivitySessions(plan.schedule).find(
      (s) => s.sourceId === "act-essay" && s.durationMinutes === 120
    )!;
    assert.ok(essayMon);

    const fridayNow = { date: "2026-10-16", minute: 540 };
    const missedRes = markSessionStatusService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      sessionId: essayMon.id,
      newStatus: "missed",
      now: fridayNow,
      updatedAt: "2026-10-16T03:30:00Z",
    });
    assert.equal(missedRes.ok, true);
    if (!missedRes.ok) return;

    // An existing preserved post-cutoff session for the same activity
    const preservedPostCutoffBlock: ActivityScheduledSession = {
      ...essayMon,
      id: "sess-essay-sat-preserved",
      date: "2026-10-17",
      dayOfWeek: 5,
      timeRange: { startMinute: 600, endMinute: 720 },
      status: "scheduled",
    };
    const scheduleWithPreserved: WeeklySchedule = {
      ...missedRes.schedule,
      sessions: [...missedRes.schedule.sessions, preservedPostCutoffBlock],
    };

    const makeEventWithDelta = (
      id: string,
      deltaMinutes: number,
      movedSessionId?: string,
      addedSessions: ActivityScheduledSession[] = []
    ) =>
      makeRescueEvent({
        id,
        triggerType: "missed_session",
        triggerSummary: "Recovery attribution test",
        effectiveDate: fridayNow.date,
        effectiveMinute: fridayNow.minute,
        affectedActivityIds: ["act-essay"],
        blockedWindow: undefined,
        sourceScheduleVersion: missedRes.schedule.version,
        status: "applied",
        appliedOptionId: `${id}:opt`,
        resolvedAt: "2026-10-16T03:40:00Z",
        options: [
          {
            id: `${id}:opt`,
            label: "Option",
            summary: "Test option",
            strategy: "shift_within_week",
            isFullyFeasible: deltaMinutes >= 120,
            recoveryCost: {
              minutesAddedToRemainingWeek: Math.max(0, deltaMinutes),
              freeTimeReducedMinutes: Math.max(0, deltaMinutes),
              restDayMinutesAdded: 0,
              lateEveningMinutesAdded: 0,
              flexibleMinutesTrimmed: deltaMinutes < 0 ? Math.abs(deltaMinutes) : 0,
              minimumTargetShortfallMinutes: 0,
              fixedTargetShortfallMinutes: 0,
              unresolvedShortfallMinutes:
                deltaMinutes >= 120 ? 0 : 120 - Math.max(0, deltaMinutes),
              goalAdjustments: [
                {
                  activityId: "act-essay",
                  activityTitle: "Policy Essay",
                  targetMode: "fixed",
                  beforeMinutes: 120,
                  afterMinutes: 120 + deltaMinutes,
                  deltaMinutes,
                  deferredToNextWeekMinutes: 0,
                  hitMinimum: deltaMinutes >= 120,
                  explanation: "Test adjustment",
                },
              ],
              fixedCommitmentsTouched: 0,
              severity: "low",
              costScore: 0,
            },
            diff: {
              addedSessions,
              removedSessionIds: [],
              movedSessions: movedSessionId
                ? [
                    {
                      sessionId: movedSessionId,
                      title: "Other session",
                      fromDate: "2026-10-16",
                      fromRange: { startMinute: 600, endMinute: 720 },
                      toDate: "2026-10-17",
                      toRange: { startMinute: 600, endMinute: 720 },
                    },
                  ]
                : [],
              shortenedSessions: [],
            },
            resultingSchedule: scheduleWithPreserved,
          },
        ],
      });

    // Aggregate-only +120 delta with NO exact addedSessions/movedSessions match
    // MUST remain unresolved so a preserved unrelated session is never credited!
    const deltaOnlyEvt = makeEventWithDelta("rsc-delta-only", 120);
    assert.equal(
      classifyMissedSessions(scheduleWithPreserved, [deltaOnlyEvt]).get(essayMon.id),
      "unresolved"
    );

    // Unrelated move with delta 0 -> MUST remain unresolved!
    const unrelatedEvt = makeEventWithDelta("rsc-unrelated", 0, "unrelated-wed-session");
    assert.equal(
      classifyMissedSessions(scheduleWithPreserved, [unrelatedEvt]).get(essayMon.id),
      "unresolved"
    );

    // Trimmed / deferred (negative delta) -> MUST remain unresolved!
    const trimmedEvt = makeEventWithDelta("rsc-trimmed", -60);
    assert.equal(
      classifyMissedSessions(scheduleWithPreserved, [trimmedEvt]).get(essayMon.id),
      "unresolved"
    );

    // Partial addedSessions recovery (+60m < 120m missed) -> MUST remain unresolved!
    const partialAdded: ActivityScheduledSession = {
      ...preservedPostCutoffBlock,
      id: "sess-essay-partial-60",
      timeRange: { startMinute: 780, endMinute: 840 },
      durationMinutes: 60,
    };
    const scheduleWithPartial: WeeklySchedule = {
      ...scheduleWithPreserved,
      sessions: [...scheduleWithPreserved.sessions, partialAdded],
    };
    const partialEvt = makeEventWithDelta("rsc-partial", 60, undefined, [partialAdded]);
    assert.equal(
      classifyMissedSessions(scheduleWithPartial, [partialEvt]).get(essayMon.id),
      "unresolved"
    );

    // Removed/missing addedSessions entry not present in current schedule -> MUST remain unresolved!
    const ghostAdded: ActivityScheduledSession = {
      ...preservedPostCutoffBlock,
      id: "sess-essay-ghost-removed",
    };
    const ghostEvt = makeEventWithDelta("rsc-ghost", 120, undefined, [ghostAdded]);
    assert.equal(
      classifyMissedSessions(scheduleWithPreserved, [ghostEvt]).get(essayMon.id),
      "unresolved"
    );

    // Genuine recovery-created session present in current schedule -> rescheduled!
    const genuineAddedEvt = makeEventWithDelta("rsc-genuine-added", 120, undefined, [
      preservedPostCutoffBlock,
    ]);
    assert.equal(
      classifyMissedSessions(scheduleWithPreserved, [genuineAddedEvt]).get(essayMon.id),
      "rescheduled"
    );
  });
});
