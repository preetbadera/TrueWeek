import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scheduleWeek } from "../../src/lib/scheduler/engine";
import {
  calculateCostScore,
  classifySeverity,
  generateRescueOptions,
} from "../../src/lib/scheduler/rescue";
import { createSampleWeekWorkspace } from "../../src/lib/planner/format";
import {
  applyRescueService,
  generateRescueService,
  planWeekService,
  redoScheduleService,
  undoScheduleService,
} from "../../src/lib/planner/server-service";
import type { PlannerInputsPayload } from "../../src/lib/planner/types";
import type { ActivityScheduledSession, RecoveryCost } from "../../src/lib/scheduler/types";
import {
  TEST_WEEK_START,
  makeActivity,
  makeAvailability,
  makeCommitment,
  makeRescueEvent,
} from "./fixtures";

describe("rescue.ts — recovery cost scoring and severity", () => {
  it("matches the documented formula and Maya sample without double-counting", () => {
    const mayaCost: Omit<RecoveryCost, "costScore" | "severity"> = {
      minutesAddedToRemainingWeek: 120,
      freeTimeReducedMinutes: 30,
      restDayMinutesAdded: 0,
      lateEveningMinutesAdded: 0,
      flexibleMinutesTrimmed: 150, // 90m above-min reading + 60m hobby
      minimumTargetShortfallMinutes: 0,
      fixedTargetShortfallMinutes: 0,
      unresolvedShortfallMinutes: 0,
      goalAdjustments: [],
      fixedCommitmentsTouched: 0,
    };
    assert.equal(calculateCostScore(mayaCost), 330);
    assert.equal(classifySeverity(mayaCost), "moderate");

    // Combined shortfall: 30m min + 60m fixed + 120m unresolved => other = 30m
    const combined: Omit<RecoveryCost, "costScore" | "severity"> = {
      ...mayaCost,
      minimumTargetShortfallMinutes: 30,
      fixedTargetShortfallMinutes: 60,
      unresolvedShortfallMinutes: 120,
    };
    assert.equal(calculateCostScore(combined), 30 + 300 + 300 + 1500 + 450);
    assert.equal(classifySeverity(combined), "high");

    const low: Omit<RecoveryCost, "costScore" | "severity"> = {
      ...mayaCost,
      flexibleMinutesTrimmed: 60,
      freeTimeReducedMinutes: 30,
    };
    assert.equal(classifySeverity(low), "low");
  });
});

describe("rescue.ts — option generation, feasibility, deadlines, and lifecycle", () => {
  function buildScenario() {
    const input = {
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        maxWeeklyActivityMinutes: 1200,
        usableWindowsForDay: (d: number) =>
          d === 6 ? [{ startMinute: 600, endMinute: 900 }] : [{ startMinute: 480, endMinute: 960 }],
      }),
      fixedCommitments: [
        makeCommitment({
          id: "f-econ",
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
          dueDate: "2026-10-16",
          target: { mode: "fixed", unit: "minutes", period: "total", targetValue: 240 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 120,
            canSplit: true,
            preferredTimeOfDay: "afternoon",
            avoidRestDays: true,
          },
        }),
        makeActivity({
          id: "act-pitch",
          title: "Club Showcase Pitch",
          category: "club",
          priority: 2,
          isDeadlineBased: true,
          dueDate: "2026-10-16",
          target: { mode: "flexible", unit: "minutes", period: "total", targetValue: 120 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 120,
            canSplit: true,
            preferredTimeOfDay: "afternoon",
            avoidRestDays: true,
          },
        }),
        makeActivity({
          id: "act-read",
          title: "Media Theory Readings",
          category: "coursework",
          priority: 2,
          target: {
            mode: "minimum",
            unit: "count",
            period: "weekly",
            targetValue: 4,
            minimumValue: 2,
            estimatedMinutesPerUnit: 45,
          },
          preferences: {
            minSessionMinutes: 45,
            maxSessionMinutes: 90,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: false,
          },
        }),
        makeActivity({
          id: "act-guitar",
          title: "Guitar Practice",
          category: "hobby",
          priority: 4,
          target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 180 },
          preferences: {
            minSessionMinutes: 30,
            maxSessionMinutes: 60,
            canSplit: true,
            preferredTimeOfDay: "evening",
            avoidRestDays: false,
          },
        }),
      ],
    };
    const base = scheduleWeek(input);
    assert.equal(base.ok, true);
    if (!base.ok) throw new Error("Expected baseline schedule to succeed");
    return { input, currentSchedule: base.schedule };
  }

  it("generates distinct deterministically sorted options, protects fixed commitments, and catches trimmed flexible deadlines", () => {
    const { input, currentSchedule } = buildScenario();
    const event = makeRescueEvent({
      id: "rsc-1",
      blockedWindow: {
        date: "2026-10-14",
        timeRange: { startMinute: 660, endMinute: 900 },
        reason: "Clinic visit",
      },
    });

    const snap = JSON.stringify({ input, currentSchedule, event });
    const res1 = generateRescueOptions({ currentSchedule, schedulerInput: input, event });
    const res2 = generateRescueOptions({
      currentSchedule,
      schedulerInput: input,
      event: {
        ...event,
        blockedWindow: { ...event.blockedWindow!, reason: "Different reason text" },
      },
    });

    assert.equal(res1.ok, true);
    assert.equal(res2.ok, true);
    if (!res1.ok || !res2.ok) return;

    assert.equal(JSON.stringify(res1.event.options), JSON.stringify(res2.event.options));
    assert.equal(JSON.stringify({ input, currentSchedule, event }), snap); // immutable
    assert.ok(res1.event.options.length >= 2);

    // Every option preserves fixed commitments and matches costScore formula
    for (const opt of res1.event.options) {
      assert.equal(opt.recoveryCost.fixedCommitmentsTouched, 0);
      assert.equal(opt.recoveryCost.costScore, calculateCostScore(opt.recoveryCost));
    }

    // Sorted by (costScore asc, strategy asc, id asc)
    for (let i = 1; i < res1.event.options.length; i++) {
      const prev = res1.event.options[i - 1];
      const curr = res1.event.options[i];
      assert.ok(
        prev.recoveryCost.costScore < curr.recoveryCost.costScore ||
          (prev.recoveryCost.costScore === curr.recoveryCost.costScore &&
            prev.strategy <= curr.strategy)
      );
    }

    // Balanced and reduce_to_minimum remain feasible when zero shortfalls remain
    const balanced = res1.event.options.find((o) => o.strategy === "balanced");
    assert.ok(balanced);
    assert.equal(balanced.isFullyFeasible, true);
    assert.ok(balanced.recoveryCost.flexibleMinutesTrimmed > 0);

    // Regression: paused flexible deadline must be flagged in deadlinesAtRisk
    const minOpt = res1.event.options.find((o) => o.strategy === "reduce_to_minimum");
    assert.ok(minOpt);
    const pitchRisk = res1.deadlinesAtRisk.find(
      (d) => d.optionId === minOpt.id && d.activityId === "act-pitch"
    );
    assert.ok(pitchRisk);
    assert.equal(pitchRisk.shortfallMinutes, 120);
  });

  it("enforces rescue event lifecycle and surfaces accept_shortfall for infeasible weeks", () => {
    const { input, currentSchedule } = buildScenario();
    const pending = makeRescueEvent({ id: "rsc-life", status: "pending" });

    assert.equal(
      generateRescueOptions({
        currentSchedule,
        schedulerInput: input,
        event: { ...pending, status: "dismissed" },
      }).ok,
      false
    );
    assert.equal(
      generateRescueOptions({
        currentSchedule,
        schedulerInput: input,
        event: { ...pending, status: "reverted" },
      }).ok,
      false
    );
    assert.equal(
      generateRescueOptions({
        currentSchedule,
        schedulerInput: input,
        event: { ...pending, status: "applied" },
      }).ok,
      false
    );

    // Heavy applied blocks covering Wed–Sun make the remaining week genuinely infeasible
    // even while preserving earlier Mon/Tue sessions
    const heavyApplied = [
      makeRescueEvent({
        id: "app-wed",
        status: "applied",
        blockedWindow: {
          date: "2026-10-14",
          timeRange: { startMinute: 480, endMinute: 960 },
          reason: "Wed block",
        },
      }),
      makeRescueEvent({
        id: "app-thu",
        status: "applied",
        blockedWindow: {
          date: "2026-10-15",
          timeRange: { startMinute: 480, endMinute: 960 },
          reason: "Thu block",
        },
      }),
      makeRescueEvent({
        id: "app-fri",
        status: "applied",
        blockedWindow: {
          date: "2026-10-16",
          timeRange: { startMinute: 480, endMinute: 960 },
          reason: "Fri block",
        },
      }),
      makeRescueEvent({
        id: "app-sat",
        status: "applied",
        blockedWindow: {
          date: "2026-10-17",
          timeRange: { startMinute: 480, endMinute: 960 },
          reason: "Sat block",
        },
      }),
      makeRescueEvent({
        id: "app-sun",
        status: "applied",
        blockedWindow: {
          date: "2026-10-18",
          timeRange: { startMinute: 600, endMinute: 900 },
          reason: "Sun block",
        },
      }),
    ];

    const res = generateRescueOptions({
      currentSchedule,
      schedulerInput: input,
      event: pending,
      existingRescueEvents: [
        ...heavyApplied,
        makeRescueEvent({
          id: "ignored-rev",
          status: "reverted",
          blockedWindow: {
            date: "2026-10-18",
            timeRange: { startMinute: 600, endMinute: 900 },
            reason: "Must ignore",
          },
        }),
      ],
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.hasFullyFeasibleOption, false);
    const accept = res.event.options.find((o) => o.strategy === "accept_shortfall");
    const shift = res.event.options.find((o) => o.strategy === "shift_within_week");
    assert.ok(accept && shift);
    assert.notEqual(accept.recoveryCost, shift.recoveryCost); // deep-clone isolation
    assert.ok(res.deadlinesAtRisk.length > 0);
  });

  it("tracks lateEveningMinutesAdded, restDayMinutesAdded, and deduplicates identical options", () => {
    // 1. Late evening & Sunday rest-day spillover measured end-to-end
    const spillInput = {
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        lateEveningStartMinute: 1200, // 20:00
        restDays: [6],
        usableWindowsForDay: (d: number) =>
          d === 5
            ? [{ startMinute: 1200, endMinute: 1260 }] // Sat 20:00–21:00 (late evening)
            : d === 6
            ? [{ startMinute: 600, endMinute: 660 }] // Sun 10:00–11:00 (rest day)
            : [{ startMinute: 480, endMinute: 600 }], // Mon–Fri morning
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-fixed-late",
          title: "Seminar Paper",
          priority: 1,
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 120 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 60,
            canSplit: true,
            preferredTimeOfDay: "evening",
            avoidRestDays: true,
          },
        }),
      ],
    };
    // Baseline places Seminar Paper in Saturday morning (08:00–10:15);
    // blocking Saturday morning forces spillover into 60m Sat late evening + 60m Sun rest day
    const baseline = scheduleWeek({
      ...spillInput,
      availability: {
        ...spillInput.availability,
        dailyWindows: spillInput.availability.dailyWindows.map((w) => ({
          ...w,
          usableWindows: w.dayOfWeek === 5 ? [{ startMinute: 480, endMinute: 615 }] : [],
        })),
      },
    });
    assert.equal(baseline.ok, true);
    if (!baseline.ok) return;

    // Cutoff at Saturday 08:00 with Saturday morning blocked forces the affected
    // sessions into Sat 20:00–21:00 (late evening) and Sun 10:00–11:00 (rest day)
    const spillRes = generateRescueOptions({
      currentSchedule: baseline.schedule,
      schedulerInput: spillInput,
      event: makeRescueEvent({
        id: "rsc-spill",
        effectiveDate: "2026-10-17", // Saturday
        effectiveMinute: 480,
        blockedWindow: {
          date: "2026-10-17",
          timeRange: { startMinute: 480, endMinute: 615 },
          reason: "Saturday morning conflict",
        },
      }),
    });
    assert.equal(spillRes.ok, true);
    if (!spillRes.ok) return;
    const shiftOpt = spillRes.event.options.find((o) => o.strategy === "shift_within_week");
    assert.ok(shiftOpt);
    assert.equal(shiftOpt.recoveryCost.lateEveningMinutesAdded, 60);
    assert.equal(shiftOpt.recoveryCost.restDayMinutesAdded, 60);

    // 2. Deduplication: when only a fixed target exists and fits cleanly,
    //    all strategies produce the identical schedule/adjustment and collapse to 1 option
    assert.equal(spillRes.event.options.length, 1);
  });
});

describe("rescue.ts — Step 8.9.2 session preservation & post-cutoff regressions", () => {
  function sampleInputs(weekStartDate = TEST_WEEK_START): PlannerInputsPayload {
    const ws = createSampleWeekWorkspace(weekStartDate, "Asia/Kolkata");
    return {
      weekStartDate: ws.weekStartDate,
      availability: ws.availability,
      fixedCommitments: ws.fixedCommitments,
      activities: ws.activities,
      progress: ws.progress,
      priorProgressTotals: ws.priorProgressTotals,
      cutoff: ws.cutoff,
      temporaryBlockedIntervals: ws.temporaryBlockedIntervals,
      rescueEvents: ws.rescueEvents,
    };
  }

  it("1. exact Monday-to-Wednesday judge scenario preserves Mon essay, Tue run, and unaffected future sessions", () => {
    const inputs = sampleInputs("2026-10-12");
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const baseSnapshot = JSON.stringify(plan.schedule);
    const monEssayBefore = plan.schedule.sessions.find(
      (s): s is ActivityScheduledSession =>
        s.sourceType === "activity" && s.date === "2026-10-12" && s.sourceId === "act-essay"
    );
    const tueRunBefore = plan.schedule.sessions.find(
      (s): s is ActivityScheduledSession =>
        s.sourceType === "activity" && s.date === "2026-10-13" && s.sourceId === "act-run"
    );
    assert.ok(monEssayBefore, "Baseline should schedule Monday essay");
    assert.ok(tueRunBefore, "Baseline should schedule Tuesday run");

    const event = makeRescueEvent({
      id: "rsc-judge-mon-wed",
      weekStartDate: "2026-10-12",
      effectiveDate: "2026-10-14",
      effectiveMinute: 480,
      sourceScheduleVersion: plan.schedule.version,
      blockedWindow: {
        date: "2026-10-14",
        timeRange: { startMinute: 660, endMinute: 840 }, // 11:00–14:00
        reason: "Clinic visit",
      },
    });

    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs,
      event,
      generatedAt: "2026-10-14T08:00:00Z",
    });
    assert.equal(gen.ok, true);
    if (!gen.ok) return;

    // Caller schedule never mutated
    assert.equal(JSON.stringify(plan.schedule), baseSnapshot);

    const shift = gen.event.options.find((o) => o.strategy === "shift_within_week");
    assert.ok(shift, "Expected shift_within_week option");

    const monEssayAfter = shift.resultingSchedule.sessions.find(
      (s): s is ActivityScheduledSession => s.id === monEssayBefore.id
    );
    const tueRunAfter = shift.resultingSchedule.sessions.find(
      (s): s is ActivityScheduledSession => s.id === tueRunBefore.id
    );
    assert.deepEqual(monEssayAfter, monEssayBefore);
    assert.deepEqual(tueRunAfter, tueRunBefore);

    // Every non-overlapping baseline activity session stays in place (0 overlap with Wed 11:00–14:00)
    const beforeActs = plan.schedule.sessions.filter((s) => s.sourceType === "activity");
    const afterActs = shift.resultingSchedule.sessions.filter((s) => s.sourceType === "activity");
    assert.equal(afterActs.length, beforeActs.length);
    assert.equal(shift.diff.addedSessions.length, 0);
    assert.equal(shift.diff.removedSessionIds.length, 0);
    assert.equal(shift.diff.movedSessions.length, 0);
  });

  it("2. preserves completed, missed, and cancelled_by_student sessions with and without completedByDate without double-counting", () => {
    const input = {
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        maxWeeklyActivityMinutes: 1200,
        usableWindowsForDay: () => [{ startMinute: 480, endMinute: 720 }],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-mirrored",
          title: "Mirrored Reading",
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 120 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 60,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: false,
          },
        }),
        makeActivity({
          id: "act-unmirrored",
          title: "Unmirrored Essay",
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 120 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 60,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: false,
          },
        }),
      ],
      progress: [
        {
          id: "prog-mirrored",
          activityId: "act-mirrored",
          weekStartDate: TEST_WEEK_START,
          completedByDate: {
            "2026-10-12": { completedMinutes: 60, completedUnits: 0 },
          },
          completedMinutes: 60,
          completedUnits: 0,
          missedMinutes: 0,
          updatedAt: "2026-10-12T10:00:00Z",
        },
      ],
    };

    const base = scheduleWeek(input);
    assert.equal(base.ok, true);
    if (!base.ok) return;

    const historicalCompletedMirrored: ActivityScheduledSession = {
      id: "hist-comp-mirrored",
      weekStartDate: TEST_WEEK_START,
      date: "2026-10-12",
      dayOfWeek: 0,
      timeRange: { startMinute: 480, endMinute: 540 },
      durationMinutes: 60,
      title: "Mirrored Reading",
      sourceType: "activity",
      sourceId: "act-mirrored",
      category: "coursework",
      isLocked: false,
      status: "completed",
    };
    const historicalCompletedUnmirrored: ActivityScheduledSession = {
      id: "hist-comp-unmirrored",
      weekStartDate: TEST_WEEK_START,
      date: "2026-10-12",
      dayOfWeek: 0,
      timeRange: { startMinute: 555, endMinute: 615 },
      durationMinutes: 60,
      title: "Unmirrored Essay",
      sourceType: "activity",
      sourceId: "act-unmirrored",
      category: "assignment",
      isLocked: false,
      status: "completed",
    };
    const historicalMissed: ActivityScheduledSession = {
      id: "hist-missed",
      weekStartDate: TEST_WEEK_START,
      date: "2026-10-13",
      dayOfWeek: 1,
      timeRange: { startMinute: 480, endMinute: 540 },
      durationMinutes: 60,
      title: "Unmirrored Essay",
      sourceType: "activity",
      sourceId: "act-unmirrored",
      category: "assignment",
      isLocked: false,
      status: "missed",
    };
    const historicalCancelled: ActivityScheduledSession = {
      id: "hist-cancelled",
      weekStartDate: TEST_WEEK_START,
      date: "2026-10-13",
      dayOfWeek: 1,
      timeRange: { startMinute: 555, endMinute: 615 },
      durationMinutes: 60,
      title: "Mirrored Reading",
      sourceType: "activity",
      sourceId: "act-mirrored",
      category: "coursework",
      isLocked: false,
      status: "cancelled_by_student",
    };

    const currentSchedule = {
      ...base.schedule,
      sessions: [
        historicalCompletedMirrored,
        historicalCompletedUnmirrored,
        historicalMissed,
        historicalCancelled,
      ],
    };

    const rescued = generateRescueOptions({
      currentSchedule,
      schedulerInput: input,
      event: makeRescueEvent({
        id: "rsc-hist",
        effectiveDate: "2026-10-14",
        effectiveMinute: 480,
        blockedWindow: undefined,
      }),
    });
    assert.equal(rescued.ok, true);
    if (!rescued.ok) return;

    const opt = rescued.event.options[0];
    assert.ok(opt);
    const sessions = opt.resultingSchedule.sessions;

    // All 4 historical records preserved verbatim
    for (const id of [
      "hist-comp-mirrored",
      "hist-comp-unmirrored",
      "hist-missed",
      "hist-cancelled",
    ]) {
      assert.ok(
        sessions.some((s) => s.id === id),
        `Expected historical session ${id} to be preserved`
      );
    }

    // Both activities had 60m already completed (one mirrored, one unmirrored):
    // exactly 60m remaining each — never double-counted and never re-scheduled
    const mirroredSum = opt.resultingSchedule.activitySummaries.find(
      (s) => s.activityId === "act-mirrored"
    )!;
    const unmirroredSum = opt.resultingSchedule.activitySummaries.find(
      (s) => s.activityId === "act-unmirrored"
    )!;
    assert.equal(mirroredSum.completedMinutes, 60);
    assert.equal(mirroredSum.scheduledMinutes, 60);
    assert.equal(mirroredSum.shortfallMinutes, 0);
    assert.equal(unmirroredSum.completedMinutes, 60);
    assert.equal(unmirroredSum.scheduledMinutes, 60);
    assert.equal(unmirroredSum.shortfallMinutes, 0);
    assert.equal(opt.recoveryCost.fixedTargetShortfallMinutes, 0);
  });

  it("3. preserves unaffected future sessions and moves only the disrupted session", () => {
    const inputs = sampleInputs("2026-10-12");
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const beforeActs = plan.schedule.sessions.filter(
      (s): s is ActivityScheduledSession => s.sourceType === "activity"
    );
    // Pick Wednesday's Debate Society Prep (17:00–18:00) and block directly over it
    const wedDebate = beforeActs.find(
      (s) => s.date === "2026-10-14" && s.sourceId === "act-debate"
    )!;
    assert.ok(wedDebate);

    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs,
      event: makeRescueEvent({
        id: "rsc-overlap-one",
        weekStartDate: "2026-10-12",
        effectiveDate: "2026-10-14",
        effectiveMinute: 480,
        sourceScheduleVersion: plan.schedule.version,
        blockedWindow: {
          date: wedDebate.date,
          timeRange: { ...wedDebate.timeRange },
          reason: "Unexpected meeting overlapping debate prep",
        },
      }),
      generatedAt: "2026-10-14T08:00:00Z",
    });
    assert.equal(gen.ok, true);
    if (!gen.ok) return;

    const shift = gen.event.options.find((o) => o.strategy === "shift_within_week");
    assert.ok(shift);
    const afterActs = shift.resultingSchedule.sessions.filter(
      (s): s is ActivityScheduledSession => s.sourceType === "activity"
    );

    // Every session other than the single overlapped session stays identical
    for (const b of beforeActs) {
      if (b.id === wedDebate.id) continue;
      assert.deepEqual(
        afterActs.find((a) => a.id === b.id),
        b,
        `Unaffected session ${b.id} (${b.title} on ${b.date}) should remain unchanged`
      );
    }

    // Disrupted debate session moved out of the blocked range
    assert.equal(
      afterActs.some(
        (a) =>
          a.date === wedDebate.date &&
          a.timeRange.startMinute < wedDebate.timeRange.endMinute &&
          a.timeRange.endMinute > wedDebate.timeRange.startMinute
      ),
      false
    );
  });

  it("4. handles midday cutoff and preserves an in-progress session crossing the cutoff", () => {
    const input = {
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        defaultBreakMinutes: 15,
        maxWeeklyActivityMinutes: 1200,
        usableWindowsForDay: () => [{ startMinute: 480, endMinute: 960 }],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-mid",
          title: "Thesis Draft",
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 240 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 120,
            canSplit: true,
            preferredTimeOfDay: "afternoon",
            avoidRestDays: false,
          },
        }),
      ],
    };
    const base = scheduleWeek(input);
    assert.equal(base.ok, true);
    if (!base.ok) return;

    const inProgress: ActivityScheduledSession = {
      id: "act-in-progress-wed",
      weekStartDate: TEST_WEEK_START,
      date: "2026-10-14",
      dayOfWeek: 2,
      timeRange: { startMinute: 780, endMinute: 900 }, // 13:00–15:00 crosses 14:00
      durationMinutes: 120,
      title: "Thesis Draft",
      sourceType: "activity",
      sourceId: "act-mid",
      category: "project",
      isLocked: false,
      status: "scheduled",
    };

    const earlierWed: ActivityScheduledSession = {
      id: "act-earlier-wed",
      weekStartDate: TEST_WEEK_START,
      date: "2026-10-14",
      dayOfWeek: 2,
      timeRange: { startMinute: 540, endMinute: 600 }, // 09:00–10:00 strictly before 14:00
      durationMinutes: 60,
      title: "Thesis Draft",
      sourceType: "activity",
      sourceId: "act-mid",
      category: "project",
      isLocked: false,
      status: "scheduled",
    };

    const currentSchedule = {
      ...base.schedule,
      sessions: [earlierWed, inProgress],
    };

    const res = generateRescueOptions({
      currentSchedule,
      schedulerInput: input,
      event: makeRescueEvent({
        id: "rsc-midday",
        effectiveDate: "2026-10-14",
        effectiveMinute: 840, // 14:00
        blockedWindow: undefined,
      }),
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    const opt = res.event.options[0];
    assert.ok(opt);
    const acts = opt.resultingSchedule.sessions.filter(
      (s): s is ActivityScheduledSession => s.sourceType === "activity"
    );

    assert.deepEqual(acts.find((s) => s.id === "act-earlier-wed"), earlierWed);
    assert.deepEqual(acts.find((s) => s.id === "act-in-progress-wed"), inProgress);

    // Newly scheduled 60m block must not start before 14:00 or overlap 13:00–15:00 (+15m break)
    const newlyAdded = acts.filter(
      (s) => s.id !== "act-earlier-wed" && s.id !== "act-in-progress-wed"
    );
    assert.equal(newlyAdded.length, 1);
    assert.equal(newlyAdded[0].durationMinutes, 60);
    assert.ok(
      newlyAdded[0].date > "2026-10-14" || newlyAdded[0].timeRange.startMinute >= 915
    );
  });

  it("5. computes post-cutoff freeTimeReducedMinutes and costScore without counting elapsed Mon/Tue time", () => {
    const inputs = sampleInputs("2026-10-12");
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs,
      event: makeRescueEvent({
        id: "rsc-cost-exact",
        weekStartDate: "2026-10-12",
        effectiveDate: "2026-10-14",
        effectiveMinute: 480,
        sourceScheduleVersion: plan.schedule.version,
        blockedWindow: {
          date: "2026-10-14",
          timeRange: { startMinute: 660, endMinute: 840 }, // 11:00–14:00 (11:00–11:15 already lecture buffer)
          reason: "Clinic visit",
        },
      }),
      generatedAt: "2026-10-14T08:00:00Z",
    });
    assert.equal(gen.ok, true);
    if (!gen.ok) return;

    const shift = gen.event.options.find((o) => o.strategy === "shift_within_week");
    assert.ok(shift);
    // Only 11:15–14:00 (165m) is newly blocked; Mon (465m+120m) & Tue (480m+60m) must NOT be charged
    assert.equal(shift.recoveryCost.freeTimeReducedMinutes, 165);
    assert.equal(shift.recoveryCost.costScore, 165);
    assert.equal(shift.recoveryCost.costScore, calculateCostScore(shift.recoveryCost));
    assert.equal(shift.recoveryCost.severity, "low");
  });

  it("6. planWeekService() preserves past sessions when regenerating after Week Rescue", () => {
    const inputs = sampleInputs("2026-10-12");
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const monEssay = plan.schedule.sessions.find(
      (s): s is ActivityScheduledSession =>
        s.sourceType === "activity" && s.date === "2026-10-12" && s.sourceId === "act-essay"
    )!;
    const tueRun = plan.schedule.sessions.find(
      (s): s is ActivityScheduledSession =>
        s.sourceType === "activity" && s.date === "2026-10-13" && s.sourceId === "act-run"
    )!;

    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs,
      event: makeRescueEvent({
        id: "rsc-regen",
        weekStartDate: "2026-10-12",
        effectiveDate: "2026-10-14",
        effectiveMinute: 480,
        sourceScheduleVersion: plan.schedule.version,
        blockedWindow: {
          date: "2026-10-14",
          timeRange: { startMinute: 660, endMinute: 840 },
          reason: "Clinic visit",
        },
      }),
      generatedAt: "2026-10-14T08:00:00Z",
    });
    assert.equal(gen.ok, true);
    if (!gen.ok || !gen.recommendedOptionId) return;

    const applied = applyRescueService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      event: gen.event,
      selectedOptionId: gen.recommendedOptionId,
      resolvedAt: "2026-10-14T08:01:00Z",
    });
    assert.equal(applied.ok, true);
    if (!applied.ok) return;

    // Regenerate Plan after rescue with appliedCutoff active
    const regen = planWeekService({
      ...inputs,
      cutoff: applied.appliedCutoff,
      rescueEvents: applied.rescueEvents,
      previousSchedule: applied.schedule,
      previousHistory: applied.history,
      generatedBy: "recalculate",
      generatedAt: "2026-10-14T09:00:00Z",
    });
    assert.equal(regen.ok, true);
    if (!regen.ok) return;

    assert.equal(regen.schedule.version, applied.schedule.version + 1);
    assert.deepEqual(
      regen.schedule.sessions.find((s) => s.id === monEssay.id),
      monEssay
    );
    assert.deepEqual(
      regen.schedule.sessions.find((s) => s.id === tueRun.id),
      tueRun
    );
    assert.equal(regen.schedule.summary.totalShortfallMinutes, 0);
  });

  it("7. Undo/Re-apply round-trip preserves historical sessions, monotonic versions, and stale_constraints guards", () => {
    const inputs = sampleInputs("2026-10-12");
    const plan = planWeekService({ ...inputs, generatedAt: "2026-10-12T06:00:00Z" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const monEssay = plan.schedule.sessions.find(
      (s): s is ActivityScheduledSession =>
        s.sourceType === "activity" && s.date === "2026-10-12" && s.sourceId === "act-essay"
    )!;

    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs,
      event: makeRescueEvent({
        id: "rsc-roundtrip",
        weekStartDate: "2026-10-12",
        effectiveDate: "2026-10-14",
        effectiveMinute: 480,
        sourceScheduleVersion: 1,
        blockedWindow: {
          date: "2026-10-14",
          timeRange: { startMinute: 660, endMinute: 840 },
          reason: "Clinic visit",
        },
      }),
      generatedAt: "2026-10-14T08:00:00Z",
    });
    assert.equal(gen.ok, true);
    if (!gen.ok || !gen.recommendedOptionId) return;

    const applied = applyRescueService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs,
      event: gen.event,
      selectedOptionId: gen.recommendedOptionId,
      resolvedAt: "2026-10-14T08:01:00Z",
    });
    assert.equal(applied.ok, true);
    if (!applied.ok) return;
    assert.equal(applied.schedule.version, 2);

    const appliedInputs: PlannerInputsPayload = {
      ...inputs,
      cutoff: applied.appliedCutoff,
      rescueEvents: applied.rescueEvents,
    };

    const undone = undoScheduleService({
      history: applied.history,
      currentSchedule: applied.schedule,
      inputs: appliedInputs,
      expectedVersion: 2,
      previousCutoff: applied.previousCutoff,
    });
    assert.equal(undone.ok, true);
    if (!undone.ok) return;
    assert.equal(undone.schedule.version, 3);
    assert.deepEqual(
      undone.schedule.sessions.find((s) => s.id === monEssay.id),
      monEssay
    );

    const revertedInputs: PlannerInputsPayload = {
      ...inputs,
      cutoff: undone.nextCutoff ?? undefined,
      rescueEvents: undone.rescueEvents,
    };

    // Mutate activity target -> Re-apply must reject stale_constraints
    const staleInputs = structuredClone(revertedInputs);
    staleInputs.activities[0].target.targetValue = 420;
    const staleRedo = redoScheduleService({
      history: undone.history,
      currentSchedule: undone.schedule,
      inputs: staleInputs,
      expectedVersion: 3,
      previousCutoff: applied.previousCutoff,
    });
    assert.equal(staleRedo.ok, false);
    if (!staleRedo.ok) assert.equal(staleRedo.reason, "stale_constraints");

    // Clean Re-apply succeeds with monotonic version 4 and keeps Monday essay intact
    const redone = redoScheduleService({
      history: undone.history,
      currentSchedule: undone.schedule,
      inputs: revertedInputs,
      expectedVersion: 3,
      previousCutoff: applied.previousCutoff,
    });
    assert.equal(redone.ok, true);
    if (!redone.ok) return;
    assert.equal(redone.schedule.version, 4);
    assert.deepEqual(
      redone.schedule.sessions.find((s) => s.id === monEssay.id),
      monEssay
    );
  });
});
