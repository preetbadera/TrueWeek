/**
 * TrueWeek Step 8.9.12 — Explicit Session Check-in & Missed-Session Rescue Tests
 *
 * Covers the real production modules:
 * - `src/lib/planner/session-status.ts`
 * - `src/lib/planner/server-service.ts`
 * - `src/lib/scheduler/rescue.ts`
 * - `src/lib/scheduler/engine.ts`
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applySessionCheckinToProgress,
  computeHonestWeekBreakdown,
  getActivitySummaryStatusDisplay,
  getEligibleCheckinSessions,
  hasSessionEnded,
  isSessionEligibleForCheckin,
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
  makeProgress,
  makeRescueEvent,
  TEST_WEEK_START,
} from "./fixtures";

function buildFridayZeroProgressInputs(): PlannerInputsPayload {
  return {
    weekStartDate: TEST_WEEK_START, // Monday 2026-10-12
    availability: makeAvailability({
      usableWindowsForDay: (day) =>
        day === 6
          ? [{ startMinute: 600, endMinute: 1080 }] // Sun 10:00–18:00
          : [{ startMinute: 480, endMinute: 1200 }], // Mon–Sat 08:00–20:00
      protectedBreaks: [],
    }),
    fixedCommitments: [
      makeCommitment({
        id: "fix-lecture",
        title: "History Seminar",
        recurrence: { pattern: "weekly", daysOfWeek: [0, 2], startDate: "2026-10-05" },
        timeRange: { startMinute: 540, endMinute: 660 },
      }),
    ],
    activities: [
      makeActivity({
        id: "act-essay",
        title: "Literature Essay",
        category: "assignment",
        priority: 1,
        isDeadlineBased: true,
        dueDate: "2026-10-18",
        target: {
          mode: "fixed",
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
      makeActivity({
        id: "act-run",
        title: "Morning Run",
        category: "sport",
        priority: 2,
        target: {
          mode: "flexible",
          unit: "minutes",
          period: "weekly",
          targetValue: 90,
        },
        preferences: {
          minSessionMinutes: 45,
          maxSessionMinutes: 45,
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

function getActivitySessions(
  schedule: WeeklySchedule,
  predicate?: (s: ActivityScheduledSession) => boolean
): ActivityScheduledSession[] {
  return schedule.sessions.filter(
    (s): s is ActivityScheduledSession =>
      s.sourceType === "activity" && (predicate ? predicate(s) : true)
  );
}

describe("Step 8.9.12 — Friday zero-progress missed-session Week Rescue", () => {
  it("reschedules explicitly selected missed Mon/Tue sessions instead of returning 'Keep your current plan / nothing moved'", () => {
    const inputs = buildFridayZeroProgressInputs();
    const plan = planWeekService({
      ...inputs,
      generatedAt: "2026-10-12T06:00:00Z",
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const monEssay = getActivitySessions(
      plan.schedule,
      (s) => s.sourceId === "act-essay" && s.date < "2026-10-16"
    )[0];
    const tueRun = getActivitySessions(
      plan.schedule,
      (s) => s.sourceId === "act-run" && s.date < "2026-10-16"
    )[0];
    assert.ok(monEssay, "Expected an earlier Literature Essay session before Friday");
    assert.ok(tueRun, "Expected an earlier Morning Run session before Friday");

    const rescueEvent = makeRescueEvent({
      id: "rsc-friday-missed",
      triggerType: "missed_session",
      triggerSummary: "Missed Monday essay and Tuesday run",
      effectiveDate: "2026-10-16", // Friday
      effectiveMinute: 540, // 09:00
      affectedActivityIds: ["act-essay", "act-run"],
      blockedWindow: undefined,
      sourceScheduleVersion: plan.schedule.version,
    });

    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs,
      event: rescueEvent,
      missedSessionIds: [monEssay.id, tueRun.id],
      generatedAt: "2026-10-16T03:30:00Z",
    });
    assert.equal(gen.ok, true);
    if (!gen.ok || !gen.recommendedOptionId) return;

    const recommended = gen.event.options.find(
      (o) => o.id === gen.recommendedOptionId
    )!;
    // Must actually move/add replacement sessions — NOT a zero-diff no-op!
    assert.ok(
      recommended.diff.addedSessions.length > 0,
      "Expected replacement sessions scheduled on or after Friday"
    );

    // Caller's original schedule must remain completely unmutated
    assert.equal(
      getActivitySessions(plan.schedule, (s) => s.id === monEssay.id)[0].status,
      "scheduled"
    );

    // In the resulting schedule, selected sessions are marked missed & replacements scheduled Fri–Sun
    const monAfter = getActivitySessions(
      recommended.resultingSchedule,
      (s) => s.id === monEssay.id
    )[0];
    const tueAfter = getActivitySessions(
      recommended.resultingSchedule,
      (s) => s.id === tueRun.id
    )[0];
    assert.equal(monAfter.status, "missed");
    assert.equal(tueAfter.status, "missed");

    const replacementEssay = getActivitySessions(
      recommended.resultingSchedule,
      (s) =>
        s.sourceId === "act-essay" &&
        s.date >= "2026-10-16" &&
        s.status === "scheduled"
    );
    const replacementRun = getActivitySessions(
      recommended.resultingSchedule,
      (s) =>
        s.sourceId === "act-run" &&
        s.date >= "2026-10-16" &&
        s.status === "scheduled"
    );
    assert.ok(
      replacementEssay.reduce((sum, s) => sum + s.durationMinutes, 0) >=
        monEssay.durationMinutes,
      "Expected missed essay minutes rescheduled Fri–Sun"
    );
    assert.ok(
      replacementRun.reduce((sum, s) => sum + s.durationMinutes, 0) >=
        tueRun.durationMinutes,
      "Expected missed run minutes rescheduled Fri–Sun"
    );

    // Honest week breakdown must NOT claim 100% completed or All clear
    const breakdown = computeHonestWeekBreakdown(recommended.resultingSchedule, {
      date: "2026-10-16",
      minute: 540,
    });
    assert.equal(breakdown.completedMinutes, 0);
    assert.equal(breakdown.completedPercent, 0);
    assert.equal(breakdown.missedCount, 2);
    assert.equal(breakdown.missedMinutes, monEssay.durationMinutes + tueRun.durationMinutes);
    assert.equal(breakdown.isAllClear, false);
  });

  it("validates missedSessionIds and rejects fixed commitments, unknown IDs, and already-completed sessions", () => {
    const inputs = buildFridayZeroProgressInputs();
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const locked = plan.schedule.sessions.find((s) => s.sourceType === "fixed_commitment")!;
    assert.ok(locked);

    const baseEvt = makeRescueEvent({
      id: "rsc-bad-missed",
      triggerType: "missed_session",
      triggerSummary: "Bad selection",
      effectiveDate: "2026-10-16",
      effectiveMinute: 540,
      blockedWindow: undefined,
      sourceScheduleVersion: plan.schedule.version,
    });

    const badFixed = generateRescueService({
      currentSchedule: plan.schedule,
      inputs,
      event: baseEvt,
      missedSessionIds: [locked.id],
    });
    assert.equal(badFixed.ok, false);

    const badUnknown = generateRescueService({
      currentSchedule: plan.schedule,
      inputs,
      event: baseEvt,
      missedSessionIds: ["non-existent-session"],
    });
    assert.equal(badUnknown.ok, false);

    // Mark an ended session completed first, then reject selecting it as missed
    const firstAct = getActivitySessions(plan.schedule)[0];
    const doneRes = markSessionStatusService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      sessionId: firstAct.id,
      newStatus: "completed",
      now: { date: "2026-10-16", minute: 600 },
      updatedAt: "2026-10-16T04:30:00Z",
    });
    assert.equal(doneRes.ok, true);
    if (!doneRes.ok) return;

    const badDone = generateRescueService({
      currentSchedule: doneRes.schedule,
      inputs: { ...inputs, progress: doneRes.progress },
      event: { ...baseEvt, sourceScheduleVersion: doneRes.schedule.version },
      missedSessionIds: [firstAct.id],
    });
    assert.equal(badDone.ok, false);
  });

  it("supports Apply -> Undo -> Re-apply for missed-session rescue with exact missedMinutes and status sync, plus stale_constraints guard", () => {
    const inputs = buildFridayZeroProgressInputs();
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const monEssay = getActivitySessions(
      plan.schedule,
      (s) => s.sourceId === "act-essay" && s.date === "2026-10-12"
    )[0];
    assert.ok(monEssay);

    const rescueEvent = makeRescueEvent({
      id: "rsc-undo-missed",
      triggerType: "missed_session",
      triggerSummary: "Missed Monday essay",
      effectiveDate: "2026-10-16",
      effectiveMinute: 540,
      affectedActivityIds: ["act-essay"],
      blockedWindow: undefined,
      sourceScheduleVersion: plan.schedule.version,
    });

    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs,
      event: rescueEvent,
      missedSessionIds: [monEssay.id],
      generatedAt: "2026-10-16T03:30:00Z",
    });
    assert.equal(gen.ok, true);
    if (!gen.ok || !gen.recommendedOptionId) return;

    const applied = applyRescueService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      event: gen.event,
      selectedOptionId: gen.recommendedOptionId,
      resolvedAt: "2026-10-16T03:35:00Z",
    });
    assert.equal(applied.ok, true);
    if (!applied.ok) return;
    assert.equal(applied.progressUpdated, true);
    const essayProgAfterApply = applied.progress.find((p) => p.activityId === "act-essay");
    assert.equal(essayProgAfterApply?.missedMinutes, monEssay.durationMinutes);

    const inputsAfterApply: PlannerInputsPayload = {
      ...inputs,
      cutoff: applied.appliedCutoff,
      rescueEvents: applied.rescueEvents,
      progress: applied.progress,
    };

    // Undo reverts both session status and missedMinutes
    const undone = undoScheduleService({
      history: applied.history,
      currentSchedule: applied.schedule,
      inputs: inputsAfterApply,
      expectedVersion: applied.schedule.version,
      previousCutoff: applied.previousCutoff,
    });
    assert.equal(undone.ok, true);
    if (!undone.ok) return;
    assert.equal(undone.progressUpdated, true);
    assert.equal(
      undone.progress.find((p) => p.activityId === "act-essay")?.missedMinutes,
      0
    );
    assert.equal(
      getActivitySessions(undone.schedule, (s) => s.id === monEssay.id)[0].status,
      "scheduled"
    );

    const inputsAfterUndo: PlannerInputsPayload = {
      ...inputs,
      cutoff: undone.cutoffUpdated ? undone.nextCutoff ?? undefined : inputs.cutoff,
      rescueEvents: undone.rescueEvents,
      progress: undone.progress,
    };

    // Re-apply restores missedMinutes and missed status cleanly
    const redone = redoScheduleService({
      history: undone.history,
      currentSchedule: undone.schedule,
      inputs: inputsAfterUndo,
      expectedVersion: undone.schedule.version,
      previousCutoff: applied.previousCutoff,
    });
    assert.equal(redone.ok, true);
    if (!redone.ok) return;
    assert.equal(redone.progressUpdated, true);
    assert.equal(
      redone.progress.find((p) => p.activityId === "act-essay")?.missedMinutes,
      monEssay.durationMinutes
    );
    assert.equal(
      getActivitySessions(redone.schedule, (s) => s.id === monEssay.id)[0].status,
      "missed"
    );

    // Mutating progress after apply causes stale_constraints on Undo
    const tamperedInputs: PlannerInputsPayload = {
      ...inputsAfterApply,
      progress: applied.progress.map((p) =>
        p.activityId === "act-essay" ? { ...p, missedMinutes: p.missedMinutes + 30 } : p
      ),
    };
    const staleUndo = undoScheduleService({
      history: redone.history,
      currentSchedule: redone.schedule,
      inputs: tamperedInputs,
      expectedVersion: redone.schedule.version,
      previousCutoff: applied.previousCutoff,
    });
    assert.equal(staleUndo.ok, false);
    if (!staleUndo.ok) {
      assert.equal(staleUndo.reason, "stale_constraints");
    }
  });

  it("reports honest shortfall and deadline risks when missed work cannot fit in remaining week", () => {
    const inputs: PlannerInputsPayload = {
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        usableWindowsForDay: (day) =>
          day === 6
            ? [{ startMinute: 600, endMinute: 660 }] // Only 60m left on Sunday
            : [{ startMinute: 480, endMinute: 840 }],
        protectedBreaks: [],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-tight-deadline",
          title: "Thesis Draft",
          isDeadlineBased: true,
          dueDate: "2026-10-18",
          target: {
            mode: "fixed",
            unit: "minutes",
            period: "weekly",
            targetValue: 180,
          },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 60,
            canSplit: true,
            preferredTimeOfDay: "any",
            avoidRestDays: false,
          },
        }),
      ],
      progress: [],
      priorProgressTotals: [],
      temporaryBlockedIntervals: [],
      rescueEvents: [],
    };
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const allSessions = getActivitySessions(plan.schedule);
    assert.equal(allSessions.length, 3);

    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs,
      event: makeRescueEvent({
        id: "rsc-impossible",
        triggerType: "missed_session",
        triggerSummary: "Missed all 3 thesis sessions",
        effectiveDate: "2026-10-18", // Sunday 10:00 (only 60m open)
        effectiveMinute: 600,
        affectedActivityIds: ["act-tight-deadline"],
        blockedWindow: undefined,
        sourceScheduleVersion: plan.schedule.version,
      }),
      missedSessionIds: allSessions.map((s) => s.id),
      generatedAt: "2026-10-18T04:30:00Z",
    });
    assert.equal(gen.ok, true);
    if (!gen.ok) return;
    assert.equal(gen.hasFullyFeasibleOption, false);
    assert.ok(gen.deadlinesAtRisk.length > 0);
    assert.ok(
      gen.deadlinesAtRisk.some(
        (d) => d.activityId === "act-tight-deadline" && d.shortfallMinutes === 120
      )
    );
    assert.ok(gen.event.options.some((o) => o.strategy === "accept_shortfall"));
  });
});

describe("Step 8.9.12 — Explicit Done / Missed session check-ins & honest breakdown", () => {
  it("handles minute and count targets accurately, rejects future/fixed/duplicate check-ins, and clears stale Undo snapshots", () => {
    const inputs: PlannerInputsPayload = {
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({ protectedBreaks: [] }),
      fixedCommitments: [
        makeCommitment({
          id: "fix-lab",
          title: "Biology Lab",
          recurrence: { pattern: "weekly", daysOfWeek: [0], startDate: "2026-10-05" },
          timeRange: { startMinute: 540, endMinute: 600 },
        }),
      ],
      activities: [
        makeActivity({
          id: "act-cards",
          title: "Flashcard Review",
          category: "coursework",
          priority: 1,
          target: {
            mode: "minimum",
            unit: "count",
            period: "weekly",
            targetValue: 6,
            minimumValue: 4,
            estimatedMinutesPerUnit: 30,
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

    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const sessions = getActivitySessions(plan.schedule);
    assert.ok(sessions.length >= 2);
    const first = sessions[0];
    const later = sessions[sessions.length - 1];
    const fixed = plan.schedule.sessions.find((s) => s.sourceType === "fixed_commitment")!;

    // Future session rejected with session_not_ended
    const tooEarly = markSessionStatusService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      sessionId: later.id,
      newStatus: "completed",
      now: { date: "2026-10-12", minute: 480 },
    });
    assert.equal(tooEarly.ok, false);
    if (!tooEarly.ok) assert.equal(tooEarly.reason, "session_not_ended");

    // Fixed commitment rejected
    const badFixed = markSessionStatusService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      sessionId: fixed.id,
      newStatus: "completed",
      now: { date: "2026-10-18", minute: 1200 },
    });
    assert.equal(badFixed.ok, false);

    // Check in first session as Done — count target units incremented accurately
    const doneRes = markSessionStatusService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      sessionId: first.id,
      newStatus: "completed",
      now: { date: first.date, minute: first.timeRange.endMinute },
      updatedAt: "2026-10-12T06:30:00Z",
    });
    assert.equal(doneRes.ok, true);
    if (!doneRes.ok) return;
    const prog = doneRes.progress.find((p) => p.activityId === "act-cards")!;
    assert.equal(prog.completedMinutes, first.durationMinutes);
    assert.equal(prog.completedUnits, first.durationMinutes / 30);
    assert.equal(doneRes.history.undoStack.length, 0);
    assert.equal(doneRes.history.redoStack.length, 0);
    assert.equal(doneRes.schedule.version, plan.schedule.version + 1);

    // Duplicate check-in rejected
    const dupRes = markSessionStatusService({
      currentSchedule: doneRes.schedule,
      history: doneRes.history,
      inputs: { ...inputs, progress: doneRes.progress },
      sessionId: first.id,
      newStatus: "missed",
      now: { date: "2026-10-18", minute: 1200 },
    });
    assert.equal(dupRes.ok, false);

    // Re-plan after Done check-in must NOT double-count completedByDate
    const replan = planWeekService({
      ...inputs,
      progress: doneRes.progress,
      previousSchedule: doneRes.schedule,
      previousHistory: doneRes.history,
      generatedAt: "2026-10-13T06:00:00Z",
    });
    assert.equal(replan.ok, true);
    if (!replan.ok) return;
    const cardSummary = replan.schedule.activitySummaries.find(
      (s) => s.activityId === "act-cards"
    )!;
    assert.equal(cardSummary.completedMinutes, first.durationMinutes);
    assert.equal(
      cardSummary.completedMinutes + cardSummary.scheduledMinutes,
      cardSummary.targetMinutes
    );

    // Mark remaining sessions missed so minimum floor drops below 4 units (120m)
    let curSched = doneRes.schedule;
    let curHist = doneRes.history;
    let curProg = doneRes.progress;
    for (const s of sessions.slice(1)) {
      const mRes = markSessionStatusService({
        currentSchedule: curSched,
        history: curHist,
        inputs: { ...inputs, progress: curProg },
        sessionId: s.id,
        newStatus: "missed",
        now: { date: "2026-10-18", minute: 1300 },
        updatedAt: "2026-10-18T16:10:00Z",
      });
      assert.equal(mRes.ok, true);
      if (!mRes.ok) return;
      curSched = mRes.schedule;
      curHist = mRes.history;
      curProg = mRes.progress;
    }
    const finalSum = curSched.activitySummaries.find((s) => s.activityId === "act-cards")!;
    assert.equal(finalSum.hitTarget, false);
    assert.equal(finalSum.hitMinimum, false);
  });

  it("clears pre-existing Undo stack on calendar check-in so newer progress cannot be overwritten", () => {
    const inputs = buildFridayZeroProgressInputs();
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs,
      event: makeRescueEvent({
        id: "rsc-before-checkin",
        effectiveDate: "2026-10-14",
        effectiveMinute: 480,
        sourceScheduleVersion: plan.schedule.version,
      }),
    });
    assert.equal(gen.ok, true);
    if (!gen.ok || !gen.recommendedOptionId) return;

    const applied = applyRescueService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      event: gen.event,
      selectedOptionId: gen.recommendedOptionId,
      resolvedAt: "2026-10-14T02:30:00Z",
    });
    assert.equal(applied.ok, true);
    if (!applied.ok) return;
    assert.equal(applied.history.undoStack.length, 1);

    const monEssay = getActivitySessions(
      applied.schedule,
      (s) => s.sourceId === "act-essay" && s.date === "2026-10-12"
    )[0];
    assert.ok(monEssay);

    const checkIn = markSessionStatusService({
      currentSchedule: applied.schedule,
      history: applied.history,
      inputs: {
        ...inputs,
        cutoff: applied.appliedCutoff,
        rescueEvents: applied.rescueEvents,
        progress: applied.progress,
      },
      sessionId: monEssay.id,
      newStatus: "completed",
      now: { date: "2026-10-16", minute: 600 },
    });
    assert.equal(checkIn.ok, true);
    if (!checkIn.ok) return;
    assert.equal(checkIn.history.undoStack.length, 0);
    assert.equal(checkIn.history.redoStack.length, 0);

    // Undo after check-in must fail cleanly with stack_empty
    const undoAfter = undoScheduleService({
      history: checkIn.history,
      currentSchedule: checkIn.schedule,
      inputs: {
        ...inputs,
        cutoff: applied.appliedCutoff,
        rescueEvents: applied.rescueEvents,
        progress: checkIn.progress,
      },
      expectedVersion: checkIn.schedule.version,
    });
    assert.equal(undoAfter.ok, false);
    if (!undoAfter.ok) assert.equal(undoAfter.reason, "stack_empty");
  });

  it("computes honest breakdown and strict eligibility helpers without treating scheduled work as completed", () => {
    const inputs = buildFridayZeroProgressInputs();
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const monMorning = { date: "2026-10-12", minute: 420 };
    const startBreakdown = computeHonestWeekBreakdown(plan.schedule, monMorning);
    assert.equal(startBreakdown.completedMinutes, 0);
    assert.equal(startBreakdown.completedPercent, 0);
    assert.ok(startBreakdown.upcomingPlannedMinutes > 0);
    assert.equal(startBreakdown.needsCheckinCount, 0);
    assert.equal(startBreakdown.isAllClear, true);

    const friday = { date: "2026-10-16", minute: 600 };
    const fridayBreakdown = computeHonestWeekBreakdown(plan.schedule, friday);
    assert.equal(fridayBreakdown.completedPercent, 0);
    assert.ok(fridayBreakdown.needsCheckinCount > 0);
    assert.equal(fridayBreakdown.isAllClear, false);

    const eligible = getEligibleCheckinSessions(plan.schedule, friday);
    assert.equal(eligible.length, fridayBreakdown.needsCheckinCount);
    for (const s of eligible) {
      assert.equal(hasSessionEnded(s, friday), true);
      assert.equal(isSessionEligibleForCheckin(s, friday), true);
    }

    // Pure helper preserves existing completedByDate on other days
    const first = eligible[0];
    const act = inputs.activities.find((a) => a.id === first.sourceId)!;
    const seeded = makeProgress({
      activityId: act.id,
      completedByDate: {
        "2026-10-15": { completedMinutes: 20, completedUnits: 0 },
      },
    });
    const nextProg = applySessionCheckinToProgress({
      progressList: [seeded],
      activity: act,
      session: first,
      newStatus: "completed",
      weekStartDate: TEST_WEEK_START,
      updatedAt: "2026-10-16T05:00:00Z",
      createId: () => "new-prog",
    });
    const updated = nextProg.find((p) => p.activityId === act.id)!;
    assert.equal(updated.completedByDate["2026-10-15"].completedMinutes, 20);
    assert.equal(updated.completedByDate[first.date].completedMinutes, first.durationMinutes);
    assert.equal(updated.completedMinutes, 20 + first.durationMinutes);
  });

  it("updates activity shortfall, totalShortfallMinutes, shortfalls list, and isFullyFeasible on direct Missed check-in (6h target, 1h done, 5h scheduled, miss 2h)", () => {
    const inputs: PlannerInputsPayload = {
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        usableWindowsForDay: (day) =>
          day === 6
            ? [{ startMinute: 600, endMinute: 1080 }]
            : [{ startMinute: 480, endMinute: 1200 }],
        protectedBreaks: [],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-essay-6h",
          title: "Economics Essay",
          category: "assignment",
          priority: 1,
          isDeadlineBased: true,
          dueDate: "2026-10-18",
          target: {
            mode: "fixed",
            unit: "minutes",
            period: "weekly",
            targetValue: 360, // 6h target
          },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 120,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
      ],
      progress: [
        makeProgress({
          activityId: "act-essay-6h",
          completedByDate: {
            "2026-10-12": { completedMinutes: 60, completedUnits: 0 }, // 1h confirmed done
          },
        }),
      ],
      priorProgressTotals: [],
      temporaryBlockedIntervals: [],
      rescueEvents: [],
    };

    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const twoHourSession = getActivitySessions(
      plan.schedule,
      (s) => s.sourceId === "act-essay-6h" && s.durationMinutes === 120
    )[0];
    assert.ok(twoHourSession, "Expected a 2h scheduled session");
    assert.equal(plan.schedule.summary.totalShortfallMinutes, 0);
    assert.equal(plan.schedule.summary.isFullyFeasible, true);

    const missedRes = markSessionStatusService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      sessionId: twoHourSession.id,
      newStatus: "missed",
      now: { date: "2026-10-18", minute: 1300 },
      updatedAt: "2026-10-18T16:10:00Z",
    });
    assert.equal(missedRes.ok, true);
    if (!missedRes.ok) return;

    const essaySum = missedRes.schedule.activitySummaries.find(
      (s) => s.activityId === "act-essay-6h"
    )!;
    assert.equal(essaySum.completedMinutes, 60);
    assert.equal(essaySum.scheduledMinutes, 180); // 5h - 2h = 3h
    assert.equal(essaySum.shortfallMinutes, 120); // 2h shortfall
    assert.equal(essaySum.hitTarget, false);
    assert.equal(essaySum.hitMinimum, false);
    assert.equal(missedRes.schedule.summary.totalShortfallMinutes, 120);
    assert.equal(missedRes.schedule.summary.isFullyFeasible, false);
    assert.equal(missedRes.schedule.summary.scheduledActivityMinutes, 180);

    const sfItem = missedRes.schedule.shortfalls.find(
      (sf) => sf.activityId === "act-essay-6h"
    );
    assert.ok(sfItem, "Expected shortfall entry in schedule.shortfalls");
    assert.equal(sfItem.requestedMinutes, 300);
    assert.equal(sfItem.scheduledMinutes, 180);
    assert.equal(sfItem.shortfallMinutes, 120);

    // PlanSummaryPanel status helper must never claim "planned in schedule"
    const fmt = (m: number) => `${m / 60}h`;
    const display = getActivitySummaryStatusDisplay(essaySum, fmt);
    assert.equal(display.kind, "shortfall");
    assert.equal(display.label, "2h short");
    assert.equal(display.label.includes("planned in schedule"), false);

    // Defensive check: even with shortfallMinutes = 0 and hitTarget = false, never claims "planned"
    const belowTargetDisplay = getActivitySummaryStatusDisplay(
      { ...essaySum, shortfallMinutes: 0, hitTarget: false },
      fmt
    );
    assert.equal(belowTargetDisplay.kind, "below_target");
    assert.equal(belowTargetDisplay.label.includes("planned in schedule"), false);

    // WeekOverview honest breakdown also agrees (not All clear, 1 missed)
    const overview = computeHonestWeekBreakdown(missedRes.schedule, {
      date: "2026-10-18",
      minute: 1300,
    });
    assert.equal(overview.completedMinutes, 60);
    assert.equal(overview.missedMinutes, 120);
    assert.equal(overview.missedCount, 1);
    assert.equal(overview.isAllClear, false);

    // Marking a second session missed accumulates accurately without double-counting
    const nextSess = getActivitySessions(
      missedRes.schedule,
      (s) => s.sourceId === "act-essay-6h" && s.status === "scheduled"
    )[0];
    assert.ok(nextSess);
    const secondMissed = markSessionStatusService({
      currentSchedule: missedRes.schedule,
      history: missedRes.history,
      inputs: { ...inputs, progress: missedRes.progress },
      sessionId: nextSess.id,
      newStatus: "missed",
      now: { date: "2026-10-18", minute: 1300 },
      updatedAt: "2026-10-18T16:15:00Z",
    });
    assert.equal(secondMissed.ok, true);
    if (!secondMissed.ok) return;
    const essaySum2 = secondMissed.schedule.activitySummaries.find(
      (s) => s.activityId === "act-essay-6h"
    )!;
    assert.equal(essaySum2.shortfallMinutes, 120 + nextSess.durationMinutes);
    assert.equal(
      secondMissed.schedule.summary.totalShortfallMinutes,
      120 + nextSess.durationMinutes
    );
    assert.equal(secondMissed.schedule.summary.isFullyFeasible, false);
  });

  it("handles direct Missed check-in accurately on fractional count targets", () => {
    const inputs: PlannerInputsPayload = {
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({ protectedBreaks: [] }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-chapters",
          title: "Seminar Chapters",
          category: "coursework",
          priority: 1,
          target: {
            mode: "minimum",
            unit: "count",
            period: "weekly",
            targetValue: 4, // 180m full
            minimumValue: 2.5, // ceil(2.5 * 45) = 113m min
            estimatedMinutesPerUnit: 45,
          },
          preferences: {
            minSessionMinutes: 30,
            maxSessionMinutes: 60,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
      ],
      progress: [
        makeProgress({
          activityId: "act-chapters",
          completedByDate: {
            "2026-10-12": { completedMinutes: 68, completedUnits: 1.5 }, // remaining = ceil(2.5*45)=113m
          },
        }),
      ],
      priorProgressTotals: [],
      temporaryBlockedIntervals: [],
      rescueEvents: [],
    };

    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const firstSess = getActivitySessions(plan.schedule)[0];
    assert.ok(firstSess);
    const missedRes = markSessionStatusService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      sessionId: firstSess.id,
      newStatus: "missed",
      now: { date: "2026-10-18", minute: 1300 },
    });
    assert.equal(missedRes.ok, true);
    if (!missedRes.ok) return;

    const sum = missedRes.schedule.activitySummaries.find(
      (s) => s.activityId === "act-chapters"
    )!;
    assert.equal(sum.shortfallMinutes, firstSess.durationMinutes);
    assert.equal(sum.hitTarget, false);
    // Allowable gap above minimum is 180 - 113 = 67m
    assert.equal(sum.hitMinimum, firstSess.durationMinutes <= 67);
    const sf = missedRes.schedule.shortfalls.find(
      (item) => item.activityId === "act-chapters"
    )!;
    assert.equal(
      sf.shortfallUnits,
      Number((firstSess.durationMinutes / 45).toFixed(2))
    );
    assert.equal(
      missedRes.schedule.summary.totalShortfallMinutes,
      firstSess.durationMinutes
    );
    assert.equal(missedRes.schedule.summary.isFullyFeasible, false);
  });
});
