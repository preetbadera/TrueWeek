import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildOptionTradeoffIndicators,
  formatDiffSummary,
  formatGoalAdjustmentBadge,
  getImpactLabel,
  getOptionDisplayTitle,
  getOtherShortfallMinutes,
  selectTopThreeOptions,
} from "../../src/lib/planner/rescue-display";
import type { DeadlineRiskSummary } from "../../src/lib/planner/types";
import type {
  ActivityScheduledSession,
  RecoveryOption,
  ScheduleDiff,
  WeeklySchedule,
} from "../../src/lib/scheduler/types";

function makeDiff(partial?: Partial<ScheduleDiff>): ScheduleDiff {
  return {
    addedSessions: [],
    removedSessionIds: [],
    movedSessions: [],
    shortenedSessions: [],
    ...partial,
  };
}

function makeOption(overrides: Partial<RecoveryOption> = {}): RecoveryOption {
  return {
    id: "opt-1",
    label: "Option label",
    summary: "First concise sentence. Fits fully with zero shortfalls.",
    strategy: "shift_within_week",
    isFullyFeasible: true,
    recoveryCost: {
      minutesAddedToRemainingWeek: 0,
      freeTimeReducedMinutes: 0,
      restDayMinutesAdded: 0,
      lateEveningMinutesAdded: 0,
      flexibleMinutesTrimmed: 0,
      minimumTargetShortfallMinutes: 0,
      fixedTargetShortfallMinutes: 0,
      unresolvedShortfallMinutes: 0,
      goalAdjustments: [],
      fixedCommitmentsTouched: 0,
      severity: "low",
      costScore: 0,
    },
    diff: makeDiff(),
    resultingSchedule: {} as WeeklySchedule,
    ...overrides,
  };
}

const dummySession: ActivityScheduledSession = {
  id: "s1",
  weekStartDate: "2026-10-12",
  date: "2026-10-14",
  dayOfWeek: 2,
  timeRange: { startMinute: 600, endMinute: 660 },
  durationMinutes: 60,
  title: "Essay",
  sourceType: "activity",
  sourceId: "a1",
  category: "assignment",
  isLocked: false,
  status: "scheduled",
};

describe("rescue-display.ts — plain-English Week Rescue trade-off helpers", () => {
  it("handles zero-move shift_within_week accurately", () => {
    const opt = makeOption({
      strategy: "shift_within_week",
      recoveryCost: {
        ...makeOption().recoveryCost,
        freeTimeReducedMinutes: 165,
        severity: "low",
        costScore: 165,
      },
      diff: makeDiff(),
    });

    assert.equal(getOptionDisplayTitle(opt), "Keep your current plan");
    assert.equal(formatDiffSummary(opt.diff), "Nothing moved");

    const { criticalWarnings, chips } = buildOptionTradeoffIndicators(opt, []);
    assert.equal(criticalWarnings.length, 0);
    assert.deepEqual(
      chips.map((c) => c.label),
      ["2h 45m less open time", "Nothing moved"]
    );
    // Raw Cost score never leaks into student-facing indicators
    for (const c of chips) {
      assert.equal(/cost score|165/i.test(c.label), false);
    }
  });

  it("keeps regular strategy title when shift_within_week actually moves sessions", () => {
    const opt = makeOption({
      strategy: "shift_within_week",
      diff: makeDiff({
        movedSessions: [
          {
            sessionId: "s1",
            title: "Essay",
            fromDate: "2026-10-14",
            fromRange: { startMinute: 600, endMinute: 660 },
            toDate: "2026-10-15",
            toRange: { startMinute: 600, endMinute: 660 },
          },
        ],
      }),
    });
    assert.equal(getOptionDisplayTitle(opt), "Move things around this week");
    assert.equal(formatDiffSummary(opt.diff), "1 moved");
  });

  it("shows balanced deadline risk directly without hiding critical warnings", () => {
    const opt = makeOption({
      id: "opt-balanced",
      strategy: "balanced",
      recoveryCost: {
        ...makeOption().recoveryCost,
        freeTimeReducedMinutes: 45,
        flexibleMinutesTrimmed: 120,
        goalAdjustments: [
          {
            activityId: "act-debate",
            activityTitle: "Debate Society Prep",
            targetMode: "flexible",
            beforeMinutes: 120,
            afterMinutes: 60,
            deltaMinutes: -60,
            deferredToNextWeekMinutes: 60,
            hitMinimum: true,
            explanation: "Reduced by 60m.",
          },
          {
            activityId: "act-intern",
            activityTitle: "Research Internship Application",
            targetMode: "flexible",
            beforeMinutes: 120,
            afterMinutes: 60,
            deltaMinutes: -60,
            deferredToNextWeekMinutes: 60,
            hitMinimum: true,
            explanation: "Reduced by 60m.",
          },
        ],
        costScore: 285,
      },
      diff: makeDiff({
        removedSessionIds: ["s1"],
        shortenedSessions: [
          { sessionId: "s2", title: "Essay", beforeMinutes: 120, afterMinutes: 60 },
        ],
      }),
    });
    const risks: DeadlineRiskSummary[] = [
      {
        optionId: "opt-balanced",
        activityId: "act-intern",
        activityTitle: "Research Internship Application",
        dueDate: "2026-10-17",
        shortfallMinutes: 60,
        targetMode: "flexible",
      },
    ];

    const { criticalWarnings, chips } = buildOptionTradeoffIndicators(opt, risks);
    assert.deepEqual(
      criticalWarnings.map((w) => w.label),
      ["Deadline affected: Research Internship Application — 1h short"]
    );
    // Deferred 120m covers full flexTrimmed 120m — must NOT double-count as "adjusted" + "pushed"
    assert.deepEqual(
      chips.map((c) => c.label),
      ["2h pushed to next week", "45m less open time", "1 shortened · 1 removed"]
    );
  });

  it("splits deferred and remaining flexible adjusted minutes without double-counting", () => {
    const opt = makeOption({
      strategy: "balanced",
      recoveryCost: {
        ...makeOption().recoveryCost,
        flexibleMinutesTrimmed: 150,
        goalAdjustments: [
          {
            activityId: "a1",
            activityTitle: "Reading",
            targetMode: "minimum",
            beforeMinutes: 180,
            afterMinutes: 90,
            deltaMinutes: -90,
            deferredToNextWeekMinutes: 90,
            hitMinimum: true,
            explanation: "Deferred 90m.",
          },
          {
            activityId: "a2",
            activityTitle: "Hobby",
            targetMode: "flexible",
            beforeMinutes: 180,
            afterMinutes: 120,
            deltaMinutes: -60,
            deferredToNextWeekMinutes: 0,
            hitMinimum: true,
            explanation: "Trimmed 60m.",
          },
        ],
      },
    });
    const { chips } = buildOptionTradeoffIndicators(opt, []);
    assert.ok(chips.some((c) => c.label === "1h 30m pushed to next week"));
    assert.ok(chips.some((c) => c.label === "1h flexible time adjusted"));
    assert.equal(formatGoalAdjustmentBadge(opt.recoveryCost.goalAdjustments[0]), "1h 30m pushed to next week");
    assert.equal(formatGoalAdjustmentBadge(opt.recoveryCost.goalAdjustments[1]), "1h adjusted");
  });

  it("surfaces minimum-target shortfall, late-evening spillover, and rest-day spillover", () => {
    const opt = makeOption({
      strategy: "shift_within_week",
      isFullyFeasible: false,
      recoveryCost: {
        ...makeOption().recoveryCost,
        minimumTargetShortfallMinutes: 30,
        lateEveningMinutesAdded: 60,
        restDayMinutesAdded: 45,
        unresolvedShortfallMinutes: 30,
        severity: "high",
        costScore: 720,
      },
      diff: makeDiff({ addedSessions: [dummySession] }),
    });
    const { criticalWarnings, chips } = buildOptionTradeoffIndicators(opt, []);
    assert.deepEqual(
      criticalWarnings.map((w) => w.label),
      ["Minimum target short by 30m"]
    );
    assert.ok(chips.some((c) => c.label === "1h added in late evenings"));
    assert.ok(chips.some((c) => c.label === "45m added on rest days"));
    assert.equal(getImpactLabel(opt.recoveryCost.severity), "High impact");
  });

  it("preserves all critical warnings for infeasible accept_shortfall and clamps otherShortfallMinutes", () => {
    const opt = makeOption({
      strategy: "accept_shortfall",
      isFullyFeasible: false,
      recoveryCost: {
        ...makeOption().recoveryCost,
        fixedTargetShortfallMinutes: 60,
        minimumTargetShortfallMinutes: 45,
        unresolvedShortfallMinutes: 90, // smaller than sum -> must clamp to 0
        severity: "high",
        costScore: 1950,
      },
    });
    assert.equal(getOtherShortfallMinutes(opt), 0);

    const risks: DeadlineRiskSummary[] = [
      {
        optionId: opt.id,
        activityId: "a1",
        activityTitle: "Policy Essay",
        dueDate: "2026-10-16",
        shortfallMinutes: 60,
        targetMode: "fixed",
      },
      {
        optionId: opt.id,
        activityId: "a2",
        activityTitle: "Lab Report",
        dueDate: "2026-10-17",
        shortfallMinutes: 30,
        targetMode: "minimum",
      },
    ];
    const { criticalWarnings } = buildOptionTradeoffIndicators(opt, risks);
    // All 4 critical warnings remain visible
    assert.equal(criticalWarnings.length, 4);
    assert.ok(criticalWarnings.some((w) => w.label === "Deadline affected: Policy Essay — 1h short"));
    assert.ok(criticalWarnings.some((w) => w.label === "Fixed target short by 1h"));
    assert.ok(criticalWarnings.some((w) => w.label === "Minimum target short by 45m"));
  });

  it("maps impact severity labels cleanly and never exposes Cost score", () => {
    assert.equal(getImpactLabel("low"), "Low impact");
    assert.equal(getImpactLabel("moderate"), "Moderate impact");
    assert.equal(getImpactLabel("high"), "High impact");
  });

  it("always keeps recommendedOptionId inside selectTopThreeOptions()", () => {
    const opts = [
      makeOption({ id: "opt-a" }),
      makeOption({ id: "opt-b" }),
      makeOption({ id: "opt-c" }),
      makeOption({ id: "opt-d" }),
    ];
    const picked = selectTopThreeOptions(opts, "opt-d");
    assert.equal(picked.length, 3);
    assert.equal(picked[0].id, "opt-d");
    assert.deepEqual(
      picked.map((o) => o.id),
      ["opt-d", "opt-a", "opt-b"]
    );
  });
});
