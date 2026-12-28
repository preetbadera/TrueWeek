import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scheduleWeek } from "../../src/lib/scheduler/engine";
import {
  calculateCostScore,
  classifySeverity,
  generateRescueOptions,
} from "../../src/lib/scheduler/rescue";
import type { RecoveryCost } from "../../src/lib/scheduler/types";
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

    // Heavy applied blocks make week infeasible
    const heavyApplied = [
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
    // Baseline uses Mon & Tue morning (0 late evening, 0 rest day)
    const baseline = scheduleWeek({
      ...spillInput,
      availability: {
        ...spillInput.availability,
        dailyWindows: spillInput.availability.dailyWindows.map((w) => ({
          ...w,
          usableWindows: w.dayOfWeek < 2 ? [{ startMinute: 480, endMinute: 600 }] : [],
        })),
      },
    });
    assert.equal(baseline.ok, true);
    if (!baseline.ok) return;

    // Cutoff at Saturday 20:00 excludes Mon–Fri and earlier Saturday slots,
    // forcing 60m Sat late evening + 60m Sun rest day
    const spillRes = generateRescueOptions({
      currentSchedule: baseline.schedule,
      schedulerInput: spillInput,
      event: makeRescueEvent({
        id: "rsc-spill",
        effectiveDate: "2026-10-17", // Saturday
        effectiveMinute: 1200,
        blockedWindow: undefined,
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
