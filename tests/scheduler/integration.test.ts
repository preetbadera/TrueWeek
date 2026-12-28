import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateSchedulerInput } from "../../src/lib/scheduler/validate";
import { computeWeekAvailability } from "../../src/lib/scheduler/availability";
import { scheduleWeek } from "../../src/lib/scheduler/engine";
import { generateRescueOptions } from "../../src/lib/scheduler/rescue";
import {
  computeConstraintsFingerprint,
  createHistoryState,
  recordScheduleChange,
  redoScheduleChange,
  stampScheduleWithFingerprint,
  undoScheduleChange,
} from "../../src/lib/scheduler/history";
import {
  TEST_WEEK_START,
  makeActivity,
  makeAvailability,
  makeCommitment,
  makeRescueEvent,
  makeStudentWeekFixture,
} from "./fixtures";

describe("cross-module integration — end-to-end student week workflows", () => {
  it("runs a normal balanced week cleanly with zero shortfalls and no rescue events", () => {
    const input = makeStudentWeekFixture();
    assert.equal(validateSchedulerInput(input).valid, true);

    const avail = computeWeekAvailability({
      weekStartDate: input.weekStartDate,
      availability: input.availability,
      fixedCommitments: input.fixedCommitments,
    });
    assert.equal(avail.ok, true);
    if (!avail.ok) return;
    assert.ok(avail.totals.remainingFreeMinutes > 0);

    const plan = scheduleWeek(input);
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.schedule.summary.isFullyFeasible, true);
    assert.equal(plan.schedule.shortfalls.length, 0);
    assert.ok(plan.schedule.summary.remainingFreeMinutes > 0);
  });

  it("completes the full flow: plan -> unexpected block -> rescue -> record -> undo -> re-apply -> stale reject", () => {
    const input = makeStudentWeekFixture();
    const fpBefore = computeConstraintsFingerprint(input);
    const planRes = scheduleWeek(input);
    assert.equal(planRes.ok, true);
    if (!planRes.ok) return;

    const s1 = stampScheduleWithFingerprint(planRes.schedule, fpBefore);
    const rescueEvent = makeRescueEvent({
      id: "rsc-e2e",
      triggerSummary: "Unplanned lab prep meeting on Wednesday",
      blockedWindow: {
        date: "2026-10-14",
        timeRange: { startMinute: 720, endMinute: 960 },
        reason: "Unplanned meeting",
      },
    });

    const rescued = generateRescueOptions({
      currentSchedule: s1,
      schedulerInput: input,
      event: rescueEvent,
    });
    assert.equal(rescued.ok, true);
    if (!rescued.ok) return;
    assert.ok(rescued.recommendedOptionId);

    const chosen = rescued.event.options.find(
      (o) => o.id === rescued.recommendedOptionId
    )!;
    assert.equal(chosen.recoveryCost.fixedCommitmentsTouched, 0);

    const appliedEvent = {
      ...rescueEvent,
      status: "applied" as const,
      appliedOptionId: chosen.id,
    };
    const appliedInputs = {
      ...input,
      cutoff: {
        effectiveDate: rescueEvent.effectiveDate,
        effectiveMinute: rescueEvent.effectiveMinute,
      },
      rescueEvents: [appliedEvent],
    };
    const revertedInputs = {
      ...input,
      rescueEvents: [{ ...appliedEvent, status: "reverted" as const }],
    };

    const recorded = recordScheduleChange({
      history: createHistoryState(s1.id),
      beforeSnapshot: s1,
      afterSnapshot: chosen.resultingSchedule,
      actionType: "apply_week_rescue",
      summary: `Applied ${chosen.strategy}`,
      diff: chosen.diff,
      beforeInputs: input,
      currentInputs: appliedInputs,
      expectedVersion: 1,
      rescueEventId: rescueEvent.id,
      appliedOptionId: chosen.id,
      createdAt: "2026-10-13T18:00:00Z",
    });
    assert.equal(recorded.ok, true);
    if (!recorded.ok) return;

    const undone = undoScheduleChange({
      history: recorded.history,
      currentSchedule: recorded.schedule,
      currentInputs: appliedInputs,
      expectedVersion: 2,
    });
    assert.equal(undone.ok, true);
    if (!undone.ok) return;
    assert.equal(undone.schedule.version, 3);
    assert.equal(undone.updatedRescueEventStatus?.status, "reverted");

    const reapplied = redoScheduleChange({
      history: undone.history,
      currentSchedule: undone.schedule,
      currentInputs: revertedInputs,
      expectedVersion: 3,
    });
    assert.equal(reapplied.ok, true);
    if (!reapplied.ok) return;
    assert.equal(reapplied.schedule.version, 4);
    assert.equal(reapplied.updatedRescueEventStatus?.status, "applied");

    // Mutate student progress after applying rescue -> Undo must reject stale_constraints
    const newerProgress = structuredClone(appliedInputs);
    newerProgress.progress = [
      {
        id: "prog-act-reading",
        activityId: "act-reading",
        weekStartDate: TEST_WEEK_START,
        completedByDate: {
          "2026-10-12": { completedMinutes: 90, completedUnits: 2 },
        },
        completedMinutes: 90,
        completedUnits: 2,
        missedMinutes: 0,
        updatedAt: "2026-10-13T19:00:00Z",
      },
    ];
    const blockedUndo = undoScheduleChange({
      history: reapplied.history,
      currentSchedule: reapplied.schedule,
      currentInputs: newerProgress,
      expectedVersion: 4,
    });
    assert.equal(blockedUndo.ok, false);
    if (!blockedUndo.ok) assert.equal(blockedUndo.reason, "stale_constraints");
  });

  it("reports honest shortfalls for a heavily overloaded week without overbooking", () => {
    const overloaded = {
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        maxWeeklyActivityMinutes: 300,
        usableWindowsForDay: (d: number) =>
          d < 2 ? [{ startMinute: 480, endMinute: 660 }] : [], // only 6h total
      }),
      fixedCommitments: [
        makeCommitment({
          id: "fix-exam",
          title: "Midterm Exam",
          type: "exam",
          recurrence: { pattern: "once", startDate: "2026-10-12" },
          timeRange: { startMinute: 540, endMinute: 660 }, // leaves 4h across week
        }),
      ],
      activities: [
        makeActivity({
          id: "act-thesis",
          title: "Thesis Chapter",
          category: "project",
          priority: 1,
          isDeadlineBased: true,
          dueDate: "2026-10-15",
          target: { mode: "fixed", unit: "minutes", period: "total", targetValue: 360 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 120,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: false,
          },
        }),
        makeActivity({
          id: "act-seminar",
          title: "Seminar Presentation",
          category: "assignment",
          priority: 2,
          isDeadlineBased: true,
          dueDate: "2026-10-15",
          target: { mode: "minimum", unit: "minutes", period: "weekly", targetValue: 180, minimumValue: 120 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 120,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: false,
          },
        }),
      ],
    };

    const plan = scheduleWeek(overloaded);
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.schedule.summary.isFullyFeasible, false);
    assert.ok(plan.schedule.summary.scheduledActivityMinutes <= 240);
    assert.ok(plan.schedule.summary.totalShortfallMinutes >= 300);
    assert.ok(plan.schedule.shortfalls.length > 0);
  });
});
