/**
 * Regression tests for Step 8.9.41.2 — Pure "Can I Say Yes?" Simulation Engine
 *
 * Exercises the real `simulateCommitment()` against `scheduleWeek()`,
 * `computeWeekAvailability()`, `validateFixedCommitments()`, and existing
 * Week Rescue diff/cost helpers. Zero mocks, zero persistence, zero mutation.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scheduleWeek } from "../../src/lib/scheduler/engine";
import {
  dedupeValidationErrors,
  simulateCommitment,
} from "../../src/lib/scheduler/what-if";
import type {
  Activity,
  SchedulerInput,
  WeeklySchedule,
} from "../../src/lib/scheduler/types";
import { addDaysToIsoDate } from "../../src/lib/scheduler/validate";
import {
  makeActivity,
  makeAvailability,
  makeCommitment,
  makeRescueEvent,
  TEST_WEEK_START,
} from "./fixtures";

function buildBaseline(
  input: SchedulerInput,
  version = 1
): WeeklySchedule {
  const res = scheduleWeek({
    ...input,
    scheduleId: `sched:${input.weekStartDate}`,
    version,
    generatedAt: "2026-10-12T06:00:00Z",
    generatedBy: "initial_plan",
  });
  assert.equal(res.ok, true, "expected valid baseline schedule");
  if (!res.ok) throw new Error("Baseline generation failed");
  return {
    ...res.schedule,
    constraintsFingerprint: `sha256:${"a".repeat(64)}`,
  };
}

function makeSimpleInput(overrides?: Partial<SchedulerInput>): SchedulerInput {
  return {
    weekStartDate: TEST_WEEK_START,
    availability: makeAvailability({
      usableWindowsForDay: () => [{ startMinute: 540, endMinute: 1200 }], // 09:00–20:00
      protectedBreaks: [
        {
          id: "brk-dinner",
          label: "Dinner",
          recurrence: { pattern: "once", startDate: TEST_WEEK_START },
          timeRange: { startMinute: 1110, endMinute: 1170 }, // Mon 18:30–19:30
        },
      ],
      lateEveningStartMinute: 1080, // 18:00
      defaultBreakMinutes: 15,
      maxWeeklyActivityMinutes: 2400,
    }),
    fixedCommitments: [
      makeCommitment({
        id: "fix-lecture",
        title: "Macroeconomics Lecture",
        recurrence: { pattern: "once", startDate: TEST_WEEK_START },
        timeRange: { startMinute: 600, endMinute: 720 }, // Mon 10:00–12:00
      }),
    ],
    activities: [
      makeActivity({
        id: "act-flex",
        title: "Reading Club",
        target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 120 },
        preferences: {
          minSessionMinutes: 60,
          maxSessionMinutes: 120,
          canSplit: true,
          preferredTimeOfDay: "morning",
          avoidRestDays: true,
        },
      }),
    ],
    progress: [],
    priorProgressTotals: [],
    temporaryBlockedIntervals: [],
    ...overrides,
  };
}

describe("what-if.ts — pure simulateCommitment()", () => {
  it("returns 'Yes, it fits' with zero conflicts and zero shortfalls for an open conflict-free slot", () => {
    const input = makeSimpleInput();
    const baseline = buildBaseline(input);
    const saturday = addDaysToIsoDate(TEST_WEEK_START, 5);

    const res = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Library shift",
        type: "work_shift",
        date: saturday,
        timeRange: { startMinute: 780, endMinute: 1020 }, // Sat 13:00–17:00
      },
      now: { date: TEST_WEEK_START, minute: 480 },
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.fits, true);
    assert.equal(res.verdict, "fits");
    assert.equal(res.verdictLabel, "Yes, it fits");
    assert.equal(res.conflicts.length, 0);
    assert.equal(res.newShortfalls.length, 0);
    assert.equal(res.increasedShortfalls.length, 0);
    assert.equal(res.deadlineRisks.length, 0);
    assert.equal(res.flexibleMinutesReduced, 0);
    assert.equal(res.freeTimeReducedMinutes, 240);
    assert.equal(res.proposed.durationMinutes, 240);
    assert.ok(!/costScore|severity/i.test(res.summary));
  });

  it("treats overlap with a confirmed FixedCommitment as a hard conflict", () => {
    const input = makeSimpleInput();
    const baseline = buildBaseline(input);

    const res = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Part-time Shift",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 660, endMinute: 840 }, // Mon 11:00–14:00 (hits 10:00–12:00)
      },
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.fits, false);
    assert.equal(res.verdict, "cant_fit");
    assert.equal(res.verdictLabel, "Can't fit cleanly");
    assert.equal(res.conflicts.length, 1);
    assert.equal(res.conflicts[0].kind, "fixed_commitment");
    assert.equal(res.conflicts[0].title, "Macroeconomics Lecture");
    assert.match(res.summary, /Macroeconomics Lecture/);
  });

  it("treats overlap with a ProtectedBreak as a hard conflict", () => {
    const input = makeSimpleInput();
    const baseline = buildBaseline(input);

    const res = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Evening Study Group",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 1080, endMinute: 1140 }, // Mon 18:00–19:00 (hits Dinner 18:30–19:30)
      },
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.fits, false);
    assert.equal(res.verdict, "cant_fit");
    assert.equal(res.conflicts.length, 1);
    assert.equal(res.conflicts[0].kind, "protected_break");
    assert.equal(res.conflicts[0].title, "Dinner");
  });

  it("detects a new goal shortfall, deadline risk, and fixed/minimum shortfall cleanly", () => {
    const wed = addDaysToIsoDate(TEST_WEEK_START, 2);
    const input = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: (day) =>
          day === 0 ? [{ startMinute: 540, endMinute: 780 }] : [], // Mon 09:00–13:00 (4h total)
        protectedBreaks: [],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-essay",
          title: "Policy Essay",
          isDeadlineBased: true,
          dueDate: wed,
          target: { mode: "fixed", unit: "minutes", period: "total", targetValue: 180 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 180,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
      ],
    });
    const baseline = buildBaseline(input);
    assert.equal(baseline.shortfalls.length, 0);

    // Block Mon 09:00–11:00 (plus defaultBreakMinutes=15 gap -> 11:15–13:00 = 105m left for 180m fixed essay)
    const res = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Clinic Appointment",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 540, endMinute: 660 },
      },
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.fits, false);
    assert.equal(res.verdict, "cant_fit");
    assert.equal(res.newShortfalls.length, 1);
    assert.equal(res.newShortfalls[0].addedShortfallMinutes, 75);
    assert.equal(res.fixedShortfallAddedMinutes, 75);
    assert.equal(res.deadlineRisks.length, 1);
    assert.equal(res.deadlineRisks[0].activityTitle, "Policy Essay");
    assert.equal(res.deadlineRisks[0].addedShortfallMinutes, 75);
  });

  it("detects increased existing shortfall when baseline already had a shortfall", () => {
    const input = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: (day) =>
          day === 0 ? [{ startMinute: 540, endMinute: 720 }] : [], // Mon 3h
        protectedBreaks: [],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-min",
          title: "Lab Prep",
          target: {
            mode: "minimum",
            unit: "minutes",
            period: "weekly",
            targetValue: 240,
            minimumValue: 180,
          },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 180,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
      ],
    });
    const baseline = buildBaseline(input);
    assert.equal(baseline.shortfalls[0]?.shortfallMinutes, 60);

    // Block 1h on Monday (09:00–10:00 + 15m break -> 105m left -> shortfall 60m -> 135m, +75m)
    const res = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Meeting",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 540, endMinute: 600 },
      },
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.verdict, "cant_fit");
    assert.equal(res.newShortfalls.length, 0);
    assert.equal(res.increasedShortfalls.length, 1);
    assert.equal(res.increasedShortfalls[0].previousShortfallMinutes, 60);
    assert.equal(res.increasedShortfalls[0].simulatedShortfallMinutes, 135);
    assert.equal(res.increasedShortfalls[0].addedShortfallMinutes, 75);
    assert.equal(res.minimumShortfallAddedMinutes, 75);
  });

  it("reports 'Yes, with trade-offs' when flexible work is reduced or pushed to late evening / rest day", () => {
    // 1. Flexible reduction (no fixed/min/deadline issue)
    const flexInput = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: (day) =>
          day === 0 ? [{ startMinute: 540, endMinute: 720 }] : [], // Mon 3h
        protectedBreaks: [],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-hobby",
          title: "Sketching",
          target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 180 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 180,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
      ],
    });
    const flexBase = buildBaseline(flexInput);
    const flexSim = simulateCommitment({
      baselineSchedule: flexBase,
      schedulerInput: flexInput,
      proposed: {
        title: "Errand",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 540, endMinute: 600 },
      },
    });
    assert.equal(flexSim.ok, true);
    if (!flexSim.ok) return;
    assert.equal(flexSim.fits, true);
    assert.equal(flexSim.verdict, "fits_with_tradeoffs");
    assert.equal(flexSim.verdictLabel, "Yes, with trade-offs");
    // 09:00–10:00 + 15m defaultBreakMinutes leaves 10:15–12:00 (105m) -> 75m reduced
    assert.equal(flexSim.flexibleMinutesReduced, 75);
    assert.equal(flexSim.flexibleShortfallAddedMinutes, 75);
    assert.equal(flexSim.flexibleReductions[0].activityTitle, "Sketching");

    // 2. Late-evening & rest-day spillover without dropping minutes
    const spillInput = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: (day) => {
          if (day === 0) return [{ startMinute: 960, endMinute: 1155 }]; // Mon 16:00–19:15 (15m break after 18:00 -> 18:15–19:15 = 60m late evening)
          if (day === 6) return [{ startMinute: 600, endMinute: 720 }]; // Sun 10:00–12:00 (rest day)
          return [];
        },
        protectedBreaks: [],
        lateEveningStartMinute: 1080, // 18:00
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-study",
          title: "Seminar Reading",
          target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 120 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 120,
            canSplit: true,
            preferredTimeOfDay: "afternoon",
            avoidRestDays: true,
          },
        }),
      ],
    });
    const spillBase = buildBaseline(spillInput);
    const spillSim = simulateCommitment({
      baselineSchedule: spillBase,
      schedulerInput: spillInput,
      proposed: {
        title: "Club Shift",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 960, endMinute: 1080 }, // Mon 16:00–18:00 -> pushes work to 18:00–19:00 & Sunday
      },
    });
    assert.equal(spillSim.ok, true);
    if (!spillSim.ok) return;
    assert.equal(spillSim.fits, true);
    assert.equal(spillSim.verdict, "fits_with_tradeoffs");
    assert.equal(spillSim.lateEveningMinutesAdded, 60);
    assert.equal(spillSim.restDayMinutesAdded, 60);
    assert.equal(spillSim.flexibleMinutesReduced, 0);
  });

  it("rejects invalid dates, out-of-week dates, invalid time ranges, elapsed slots, and stale/missing baselines", () => {
    const input = makeSimpleInput();
    const baseline = buildBaseline(input);
    const nextWeekDate = addDaysToIsoDate(TEST_WEEK_START, 7);

    // Invalid date
    const badDate = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: { date: "2026-02-30", timeRange: { startMinute: 600, endMinute: 660 } },
    });
    assert.equal(badDate.ok, false);
    if (!badDate.ok) assert.equal(badDate.validation.errors[0].code, "INVALID_DATE");

    // Outside active week
    const outWeek = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: { date: nextWeekDate, timeRange: { startMinute: 600, endMinute: 660 } },
    });
    assert.equal(outWeek.ok, false);
    if (!outWeek.ok) assert.equal(outWeek.validation.errors[0].code, "DATE_OUTSIDE_WEEK");

    // Invalid time range (end <= start)
    const badRange = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: { date: TEST_WEEK_START, timeRange: { startMinute: 800, endMinute: 700 } },
    });
    assert.equal(badRange.ok, false);

    // Elapsed time relative to `now`
    const inPast = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: { date: TEST_WEEK_START, timeRange: { startMinute: 540, endMinute: 600 } },
      now: { date: TEST_WEEK_START, minute: 600 },
    });
    assert.equal(inPast.ok, false);
    if (!inPast.ok) assert.equal(inPast.validation.errors[0].code, "COMMITMENT_IN_PAST");

    // Stale flag
    const staleFlag = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      isBaselineStale: true,
      proposed: { date: TEST_WEEK_START, timeRange: { startMinute: 780, endMinute: 840 } },
    });
    assert.equal(staleFlag.ok, false);
    if (!staleFlag.ok) assert.equal(staleFlag.validation.errors[0].code, "STALE_BASELINE");

    // Fingerprint mismatch
    const staleFp = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      expectedFingerprint: `sha256:${"b".repeat(64)}`,
      proposed: { date: TEST_WEEK_START, timeRange: { startMinute: 780, endMinute: 840 } },
    });
    assert.equal(staleFp.ok, false);
    if (!staleFp.ok) assert.equal(staleFp.validation.errors[0].code, "STALE_BASELINE");

    // Missing baseline
    const missing = simulateCommitment({
      baselineSchedule: null as unknown as WeeklySchedule,
      schedulerInput: input,
      proposed: { date: TEST_WEEK_START, timeRange: { startMinute: 780, endMinute: 840 } },
    });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.validation.errors[0].code, "MISSING_BASELINE");
  });

  it("never mutates inputs or baseline schedule, stays deterministic, and performs no persistence side effects", () => {
    const input = makeSimpleInput();
    const baseline = buildBaseline(input);
    const inputBefore = JSON.stringify(input);
    const baselineBefore = JSON.stringify(baseline);
    const saturday = addDaysToIsoDate(TEST_WEEK_START, 5);

    const run1 = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Volunteer Shift",
        date: saturday,
        timeRange: { startMinute: 780, endMinute: 960 },
      },
      now: { date: TEST_WEEK_START, minute: 480 },
    });
    const run2 = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Volunteer Shift",
        date: saturday,
        timeRange: { startMinute: 780, endMinute: 960 },
      },
      now: { date: TEST_WEEK_START, minute: 480 },
    });

    assert.deepEqual(run1, run2);
    assert.equal(JSON.stringify(input), inputBefore);
    assert.equal(JSON.stringify(baseline), baselineBefore);

    // Mutate returned result object and verify baseline stays untouched
    assert.equal(run1.ok, true);
    if (run1.ok) {
      run1.proposed.timeRange.startMinute = 0;
      run1.diff.addedSessions.push({
        id: "mutated",
        weekStartDate: TEST_WEEK_START,
        date: saturday,
        dayOfWeek: 5,
        timeRange: { startMinute: 0, endMinute: 60 },
        durationMinutes: 60,
        title: "Mutated",
        sourceType: "activity",
        sourceId: "x",
        category: "other",
        isLocked: false,
        status: "scheduled",
      } as Activity["target"] extends never ? never : typeof run1.diff.addedSessions[number]);
    }
    assert.equal(JSON.stringify(baseline), baselineBefore);
    assert.equal(JSON.stringify(input), inputBefore);

    // Result must be cleanly JSON-serializable
    const reparsed = JSON.parse(JSON.stringify(run2));
    assert.deepEqual(reparsed, run2);
  });

  it("flags proposed commitments outside usableWindows (including empty days and partial overhang) without affecting valid in-window slots", () => {
    const saturday = addDaysToIsoDate(TEST_WEEK_START, 5);
    const input = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: (day) =>
          day === 5 ? [] : [{ startMinute: 540, endMinute: 1200 }], // Sat empty, others 09:00–20:00
        protectedBreaks: [],
      }),
      fixedCommitments: [],
    });
    const baseline = buildBaseline(input);

    // 1. Completely outside Mon usableWindows (22:00–23:30) — Option C: soft trade-off with conflict & warning preserved
    const lateNight = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Night Shift",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 1320, endMinute: 1410 },
      },
    });
    assert.equal(lateNight.ok, true);
    if (!lateNight.ok) return;
    assert.equal(lateNight.fits, true);
    assert.equal(lateNight.verdict, "fits_with_tradeoffs");
    assert.equal(lateNight.verdictLabel, "Yes, with trade-offs");
    assert.equal(lateNight.outsideAvailabilityMinutes, 90);
    assert.equal(lateNight.conflicts.length, 1);
    assert.equal(lateNight.conflicts[0].kind, "outside_availability");
    assert.ok(lateNight.warnings.some((w) => w.code === "OUTSIDE_AVAILABILITY"));
    assert.match(lateNight.summary, /1 hour 30 minutes beyond your usual available time/i);

    // 2. Partial overhang on Mon (19:00–21:00 vs 09:00–20:00 -> 20:00–21:00 uncovered)
    const partial = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Evening Shift",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 1140, endMinute: 1260 },
      },
    });
    assert.equal(partial.ok, true);
    if (!partial.ok) return;
    assert.equal(partial.fits, true);
    assert.equal(partial.verdict, "fits_with_tradeoffs");
    assert.equal(partial.outsideAvailabilityMinutes, 60);
    assert.equal(partial.conflicts.length, 1);
    assert.equal(partial.conflicts[0].kind, "outside_availability");
    assert.deepEqual(partial.conflicts[0].timeRange, {
      startMinute: 1200,
      endMinute: 1260,
    });
    assert.ok(partial.warnings.some((w) => w.code === "OUTSIDE_AVAILABILITY"));
    assert.match(partial.summary, /1 hour beyond your usual available time/i);

    // 3. Empty usableWindows day (Saturday) — Option C trade-off with conflict & warning preserved
    const emptyDay = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Weekend Event",
        date: saturday,
        timeRange: { startMinute: 600, endMinute: 720 },
      },
    });
    assert.equal(emptyDay.ok, true);
    if (!emptyDay.ok) return;
    assert.equal(emptyDay.fits, true);
    assert.equal(emptyDay.verdict, "fits_with_tradeoffs");
    assert.equal(emptyDay.outsideAvailabilityMinutes, 120);
    assert.equal(emptyDay.conflicts[0].kind, "outside_availability");
    assert.ok(emptyDay.warnings.some((w) => w.code === "OUTSIDE_AVAILABILITY"));

    // 4. Fully inside usableWindows on Tuesday (unaffected by empty Saturday)
    const tuesday = addDaysToIsoDate(TEST_WEEK_START, 1);
    const inside = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Study Club",
        date: tuesday,
        timeRange: { startMinute: 780, endMinute: 900 },
      },
    });
    assert.equal(inside.ok, true);
    if (!inside.ok) return;
    assert.equal(inside.fits, true);
    assert.equal(inside.verdict, "fits");
    assert.equal(inside.outsideAvailabilityMinutes, 0);
    assert.equal(inside.conflicts.length, 0);
  });

  it("flags overlaps with active temporaryBlockedIntervals and applied rescue blockedWindows only (ignores inactive/pending/dismissed/reverted)", () => {
    const tuesday = addDaysToIsoDate(TEST_WEEK_START, 1);
    const wednesday = addDaysToIsoDate(TEST_WEEK_START, 2);
    const input = makeSimpleInput({
      temporaryBlockedIntervals: [
        {
          date: tuesday,
          timeRange: { startMinute: 780, endMinute: 900 }, // Tue 13:00–15:00 active
          active: true,
          reason: "Dentist visit",
        },
        {
          date: tuesday,
          timeRange: { startMinute: 960, endMinute: 1080 }, // Tue 16:00–18:00 inactive
          active: false,
          reason: "Cancelled hold",
        },
      ],
    });
    const rescueEvents = [
      makeRescueEvent({
        id: "rsc-applied",
        status: "applied",
        blockedWindow: {
          date: wednesday,
          timeRange: { startMinute: 600, endMinute: 720 }, // Wed 10:00–12:00
          reason: "Family errand",
        },
      }),
      makeRescueEvent({
        id: "rsc-pending",
        status: "pending",
        blockedWindow: {
          date: wednesday,
          timeRange: { startMinute: 780, endMinute: 900 },
          reason: "Pending hold",
        },
      }),
      makeRescueEvent({
        id: "rsc-dismissed",
        status: "dismissed",
        blockedWindow: {
          date: wednesday,
          timeRange: { startMinute: 900, endMinute: 1020 },
          reason: "Dismissed hold",
        },
      }),
      makeRescueEvent({
        id: "rsc-reverted",
        status: "reverted",
        blockedWindow: {
          date: wednesday,
          timeRange: { startMinute: 1020, endMinute: 1140 },
          reason: "Reverted hold",
        },
      }),
    ];
    const baseline = buildBaseline(input);
    const rescueBefore = JSON.stringify(rescueEvents);
    const inputBefore = JSON.stringify(input);

    // Hits active temporary block
    const tempHit = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      rescueEvents,
      proposed: {
        title: "Shift",
        date: tuesday,
        timeRange: { startMinute: 840, endMinute: 960 },
      },
    });
    assert.equal(tempHit.ok, true);
    if (!tempHit.ok) return;
    assert.equal(tempHit.fits, false);
    assert.equal(tempHit.verdict, "cant_fit");
    assert.equal(tempHit.conflicts.length, 1);
    assert.equal(tempHit.conflicts[0].kind, "blocked_window");
    assert.equal(tempHit.conflicts[0].title, "Dentist visit");

    // Inactive temporary block -> no conflict
    const tempInactive = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      rescueEvents,
      proposed: {
        title: "Shift",
        date: tuesday,
        timeRange: { startMinute: 960, endMinute: 1080 },
      },
    });
    assert.equal(tempInactive.ok, true);
    if (!tempInactive.ok) return;
    assert.equal(tempInactive.conflicts.length, 0);
    assert.equal(tempInactive.fits, true);

    // Hits applied rescue blockedWindow
    const appliedHit = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      rescueEvents,
      proposed: {
        title: "Shift",
        date: wednesday,
        timeRange: { startMinute: 660, endMinute: 780 },
      },
    });
    assert.equal(appliedHit.ok, true);
    if (!appliedHit.ok) return;
    assert.equal(appliedHit.fits, false);
    assert.equal(appliedHit.conflicts.length, 1);
    assert.equal(appliedHit.conflicts[0].kind, "blocked_window");
    assert.equal(appliedHit.conflicts[0].title, "Family errand");

    // Overlaps pending/dismissed/reverted rescue events -> zero conflict
    for (const range of [
      { startMinute: 780, endMinute: 900 },
      { startMinute: 900, endMinute: 1020 },
      { startMinute: 1020, endMinute: 1140 },
    ]) {
      const res = simulateCommitment({
        baselineSchedule: baseline,
        schedulerInput: input,
        rescueEvents,
        proposed: { title: "Shift", date: wednesday, timeRange: range },
      });
      assert.equal(res.ok, true);
      if (!res.ok) return;
      assert.equal(res.conflicts.length, 0);
      assert.equal(res.fits, true);
    }

    assert.equal(JSON.stringify(rescueEvents), rescueBefore);
    assert.equal(JSON.stringify(input), inputBefore);
  });

  it("respects proposed bufferBeforeMinutes and bufferAfterMinutes without double-stacking", () => {
    const input = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: (day) =>
          day === 0 ? [{ startMinute: 540, endMinute: 900 }] : [], // Mon 09:00–15:00 (360m)
        protectedBreaks: [],
        defaultBreakMinutes: 15,
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-buf-test",
          title: "Seminar Notes",
          target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 180 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 180,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
      ],
    });
    const baseline = buildBaseline(input);

    // Proposed Mon 11:00–12:00 with 30m buffer before (10:30) and 30m buffer after (12:30)
    // Open slots left: 09:00–10:30 (90m) + 12:30–15:00 (150m) = 240m -> 180m still fits, 120m free time reduced
    const res = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Off-campus Shift",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 660, endMinute: 720 },
        bufferBeforeMinutes: 30,
        bufferAfterMinutes: 30,
      },
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.fits, true);
    assert.equal(res.conflicts.length, 0);
    // Remaining open time went from 180m (360 - 180) to 60m (240 - 180) => 120m lost
    assert.equal(res.freeTimeReducedMinutes, 120);
  });

  it("separates above-minimum stretch reduction from minimum shortfall on minimum-mode activities", () => {
    // Case A: Trimmed strictly ABOVE minimumValue -> 'Yes, with trade-offs', zero minimum shortfall
    const aboveMinInput = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: (day) =>
          day === 0 ? [{ startMinute: 540, endMinute: 795 }] : [], // Mon 09:00–13:15 (fits 120m + 15m + 120m = 240m)
        protectedBreaks: [],
        defaultBreakMinutes: 15,
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-min-stretch",
          title: "Media Readings",
          target: {
            mode: "minimum",
            unit: "minutes",
            period: "weekly",
            targetValue: 240,
            minimumValue: 120,
          },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 240,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
      ],
    });
    const aboveBase = buildBaseline(aboveMinInput);
    assert.equal(aboveBase.shortfalls.length, 0);
    // Block 09:00–10:00 (+15m break -> 10:15–13:15 = 180m left; Pass 2 places 120m at 10:15–12:15,
    // leaving 12:30–13:15 = 45m < minSessionMinutes 60 -> 120m stretch cut, minimum STILL met!)
    const aboveRes = simulateCommitment({
      baselineSchedule: aboveBase,
      schedulerInput: aboveMinInput,
      proposed: {
        title: "Errand",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 540, endMinute: 600 },
      },
    });
    assert.equal(aboveRes.ok, true);
    if (!aboveRes.ok) return;
    assert.equal(aboveRes.fits, true);
    assert.equal(aboveRes.verdict, "fits_with_tradeoffs");
    assert.equal(aboveRes.minimumShortfallAddedMinutes, 0);
    assert.equal(aboveRes.flexibleShortfallAddedMinutes, 120);
    assert.equal(aboveRes.flexibleMinutesReduced, 120);

    // Case B: Dropped BELOW minimumValue (180m -> 60m with min = 120m -> 60m min shortfall + 60m stretch).
    // Note: unaffected future block 11:15–12:15 (60m) is preserved; gap 10:30–11:00 (30m) is < minSessionMinutes 45.
    const belowMinInput = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: (day) =>
          day === 0 ? [{ startMinute: 540, endMinute: 735 }] : [], // Mon 09:00–12:15 (fits 120m + 15m + 60m = 180m)
        protectedBreaks: [],
        defaultBreakMinutes: 15,
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-min-drop",
          title: "Lab Review",
          target: {
            mode: "minimum",
            unit: "minutes",
            period: "weekly",
            targetValue: 180,
            minimumValue: 120,
          },
          preferences: {
            minSessionMinutes: 45,
            maxSessionMinutes: 180,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
      ],
    });
    const belowBase = buildBaseline(belowMinInput);
    assert.equal(belowBase.shortfalls.length, 0);
    // Block 09:00–10:15 -> drops 09:00–11:00, preserves 11:15–12:15 (60m) => 60m below-min shortfall + 60m stretch
    const belowRes = simulateCommitment({
      baselineSchedule: belowBase,
      schedulerInput: belowMinInput,
      proposed: {
        title: "Shift",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 540, endMinute: 615 },
      },
    });
    assert.equal(belowRes.ok, true);
    if (!belowRes.ok) return;
    assert.equal(belowRes.fits, false);
    assert.equal(belowRes.verdict, "cant_fit");
    assert.equal(belowRes.minimumShortfallAddedMinutes, 60);
    assert.equal(belowRes.flexibleShortfallAddedMinutes, 60);
    assert.equal(belowRes.flexibleMinutesReduced, 60);
  });

  it("handles matching expectedFingerprint, weekStartDate mismatch, and cutoff-vs-now precedence", () => {
    const input = makeSimpleInput();
    const baseline = buildBaseline(input);
    const tuesday = addDaysToIsoDate(TEST_WEEK_START, 1);

    // Matching expectedFingerprint succeeds
    const fpOk = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      expectedFingerprint: baseline.constraintsFingerprint,
      proposed: {
        title: "Coffee Chat",
        date: tuesday,
        timeRange: { startMinute: 780, endMinute: 840 },
      },
    });
    assert.equal(fpOk.ok, true);

    // weekStartDate mismatch rejected
    const weekMismatch = simulateCommitment({
      baselineSchedule: {
        ...baseline,
        weekStartDate: addDaysToIsoDate(TEST_WEEK_START, 7),
      },
      schedulerInput: input,
      proposed: {
        title: "Coffee Chat",
        date: tuesday,
        timeRange: { startMinute: 780, endMinute: 840 },
      },
    });
    assert.equal(weekMismatch.ok, false);
    if (!weekMismatch.ok) {
      assert.equal(weekMismatch.validation.errors[0].code, "WEEK_MISMATCH");
    }

    // Existing cutoff LATER than `now` wins (rejects slot before existing cutoff)
    const laterCutoffRes = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: {
        ...input,
        cutoff: { effectiveDate: tuesday, effectiveMinute: 900 }, // Tue 15:00
      },
      now: { date: TEST_WEEK_START, minute: 540 }, // Mon 09:00 (earlier)
      proposed: {
        title: "Early Slot",
        date: tuesday,
        timeRange: { startMinute: 780, endMinute: 840 }, // Tue 13:00–14:00 < 15:00
      },
    });
    assert.equal(laterCutoffRes.ok, false);
    if (!laterCutoffRes.ok) {
      assert.equal(laterCutoffRes.validation.errors[0].code, "COMMITMENT_IN_PAST");
    }

    // `now` LATER than existing cutoff wins (rejects slot before `now`)
    const laterNowRes = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: {
        ...input,
        cutoff: { effectiveDate: TEST_WEEK_START, effectiveMinute: 540 }, // Mon 09:00 (earlier)
      },
      now: { date: tuesday, minute: 900 }, // Tue 15:00 (later)
      proposed: {
        title: "Elapsed Slot",
        date: tuesday,
        timeRange: { startMinute: 780, endMinute: 840 }, // Tue 13:00–14:00 < 15:00
      },
    });
    assert.equal(laterNowRes.ok, false);
    if (!laterNowRes.ok) {
      assert.equal(laterNowRes.validation.errors[0].code, "COMMITMENT_IN_PAST");
    }
  });

  it("handles Saturday 6–10 PM evening shift as a trade-off while keeping ProtectedBreak and fixed lectures hard conflicts", () => {
    const saturday = addDaysToIsoDate(TEST_WEEK_START, 5);
    const input = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: () => [{ startMinute: 540, endMinute: 1200 }], // 09:00–20:00
        protectedBreaks: [
          {
            id: "brk-sat-dinner",
            label: "Dinner & unwind",
            recurrence: { pattern: "once", startDate: saturday },
            timeRange: { startMinute: 1170, endMinute: 1230 }, // Sat 19:30–20:30
          },
        ],
      }),
      fixedCommitments: [
        makeCommitment({
          id: "fix-sat-lecture",
          title: "Weekend Lab Review",
          recurrence: { pattern: "once", startDate: saturday },
          timeRange: { startMinute: 1080, endMinute: 1140 }, // Sat 18:00–19:00
        }),
      ],
    });
    const baseline = buildBaseline(input);

    // 1. Saturday 6–10 PM overlapping BOTH fixed lecture and ProtectedBreak -> cant_fit
    const hardRes = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Evening Shift",
        type: "work_shift",
        date: saturday,
        timeRange: { startMinute: 1080, endMinute: 1320 }, // 18:00–22:00
      },
    });
    assert.equal(hardRes.ok, true);
    if (!hardRes.ok) return;
    assert.equal(hardRes.fits, false);
    assert.equal(hardRes.verdict, "cant_fit");
    assert.ok(hardRes.conflicts.some((c) => c.kind === "fixed_commitment"));
    assert.ok(hardRes.conflicts.some((c) => c.kind === "protected_break"));
    assert.ok(hardRes.conflicts.some((c) => c.kind === "outside_availability"));

    // 2. Without the lecture or ProtectedBreak, Saturday 6–10 PM extends 2h past 8 PM -> fits_with_tradeoffs
    const softOnlyInput = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: () => [{ startMinute: 540, endMinute: 1200 }], // 09:00–20:00
        protectedBreaks: [],
      }),
      fixedCommitments: [],
    });
    const softBase = buildBaseline(softOnlyInput);
    const softRes = simulateCommitment({
      baselineSchedule: softBase,
      schedulerInput: softOnlyInput,
      proposed: {
        title: "Evening Shift",
        type: "work_shift",
        date: saturday,
        timeRange: { startMinute: 1080, endMinute: 1320 }, // 18:00–22:00
      },
    });
    assert.equal(softRes.ok, true);
    if (!softRes.ok) return;
    assert.equal(softRes.fits, true);
    assert.equal(softRes.verdict, "fits_with_tradeoffs");
    assert.equal(softRes.outsideAvailabilityMinutes, 120);
    assert.equal(softRes.conflicts[0]?.kind, "outside_availability");
    assert.ok(softRes.warnings.some((w) => w.code === "OUTSIDE_AVAILABILITY"));
    assert.match(softRes.summary, /2 hours beyond your usual available time/i);
    assert.ok(!/dinner/i.test(softRes.summary));
  });

  it("reports exact moved session titles/times, supports multiple moved sessions, and reports zero moves cleanly", () => {
    const tuesday = addDaysToIsoDate(TEST_WEEK_START, 1);
    const input = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: (day) => {
          if (day === 0) return [{ startMinute: 540, endMinute: 840 }]; // Mon 09:00–14:00 (both morning sessions)
          if (day === 1) return [{ startMinute: 780, endMinute: 1020 }]; // Tue 13:00–17:00 (afternoon fallback)
          return [];
        },
        protectedBreaks: [],
        defaultBreakMinutes: 15,
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-media",
          title: "Media readings",
          target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 60 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 60,
            canSplit: false,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
        makeActivity({
          id: "act-journal",
          title: "Reflection journal",
          target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 60 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 60,
            canSplit: false,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
      ],
    });
    const baseline = buildBaseline(input);
    const monSessions = baseline.sessions.filter(
      (s) => s.sourceType === "activity" && s.date === TEST_WEEK_START
    );
    assert.equal(monSessions.length, 2);

    // Block all of Monday morning -> both sessions move cleanly to Tuesday afternoon
    const multiMove = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Workshop",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 540, endMinute: 840 },
      },
    });
    assert.equal(multiMove.ok, true);
    if (!multiMove.ok) return;
    assert.equal(multiMove.diff.movedSessions.length, 2);
    const movedTitles = multiMove.diff.movedSessions.map((m) => m.title).sort();
    assert.deepEqual(movedTitles, ["Media readings", "Reflection journal"]);
    for (const m of multiMove.diff.movedSessions) {
      assert.equal(m.fromDate, TEST_WEEK_START);
      assert.equal(m.toDate, tuesday);
    }

    // Open Tuesday evening-end slot (16:00–17:00) -> moves nothing
    const noMove = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Coffee chat",
        date: tuesday,
        timeRange: { startMinute: 960, endMinute: 1020 },
      },
    });
    assert.equal(noMove.ok, true);
    if (!noMove.ok) return;
    assert.equal(noMove.diff.movedSessions.length, 0);
  });

  it("suggests a verified zero-move better time respecting breaks, fixed commitments, buffers, deadlines, and cutoff", () => {
    const wednesday = addDaysToIsoDate(TEST_WEEK_START, 2);
    const input = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: (day) => {
          if (day === 0) return [{ startMinute: 540, endMinute: 780 }]; // Mon 09:00–13:00
          if (day === 1) return [{ startMinute: 540, endMinute: 780 }]; // Tue 09:00–13:00
          if (day === 2) return [{ startMinute: 540, endMinute: 900 }]; // Wed 09:00–15:00
          return [];
        },
        protectedBreaks: [
          {
            id: "brk-tue-lunch",
            label: "Lunch",
            recurrence: { pattern: "once", startDate: addDaysToIsoDate(TEST_WEEK_START, 1) },
            timeRange: { startMinute: 660, endMinute: 720 }, // Tue 11:00–12:00
          },
        ],
        defaultBreakMinutes: 15,
      }),
      fixedCommitments: [
        makeCommitment({
          id: "fix-mon-class",
          title: "History Seminar",
          recurrence: { pattern: "once", startDate: TEST_WEEK_START },
          timeRange: { startMinute: 600, endMinute: 720 }, // Mon 10:00–12:00
        }),
      ],
      activities: [
        makeActivity({
          id: "act-due",
          title: "Policy Brief",
          isDeadlineBased: true,
          dueDate: wednesday,
          target: { mode: "fixed", unit: "minutes", period: "total", targetValue: 60 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 60,
            canSplit: false,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
      ],
    });
    const baseline = buildBaseline(input);

    // Propose conflicting Monday slot (hits History Seminar) with 15m buffers and cutoff Mon 10:00
    const res = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Shift",
        type: "work_shift",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 600, endMinute: 720 }, // 2h
        bufferBeforeMinutes: 15,
        bufferAfterMinutes: 15,
      },
      now: { date: TEST_WEEK_START, minute: 600 },
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.verdict, "cant_fit");
    assert.ok(res.suggestedAlternative !== null, "expected a verified better time");
    if (!res.suggestedAlternative) return;
    assert.equal(res.suggestedAlternative.verdict, "fits");
    assert.equal(res.suggestedAlternative.movedSessionCount, 0);
    assert.equal(res.suggestedAlternative.durationMinutes, 120);
    // Must strictly respect cutoff and avoid ProtectedBreak on Tuesday
    assert.ok(
      res.suggestedAlternative.date > TEST_WEEK_START ||
        res.suggestedAlternative.timeRange.startMinute >= 600
    );

    // Independently re-verify the suggested alternative passes simulateCommitment()
    const verifyAlt = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Shift",
        type: "work_shift",
        date: res.suggestedAlternative.date,
        timeRange: res.suggestedAlternative.timeRange,
        bufferBeforeMinutes: 15,
        bufferAfterMinutes: 15,
      },
      now: { date: TEST_WEEK_START, minute: 600 },
    });
    assert.equal(verifyAlt.ok, true);
    if (!verifyAlt.ok) return;
    assert.equal(verifyAlt.verdict, "fits");
    assert.equal(verifyAlt.conflicts.length, 0);
    assert.equal(verifyAlt.deadlineRisks.length, 0);
    assert.equal(verifyAlt.minimumShortfallAddedMinutes, 0);
    assert.equal(verifyAlt.diff.movedSessions.length, 0);
  });

  it("returns no suggestedAlternative when no valid alternative exists in the active week", () => {
    const input = makeSimpleInput({
      availability: makeAvailability({
        usableWindowsForDay: (day) =>
          day === 0 ? [{ startMinute: 540, endMinute: 660 }] : [], // Only Mon 09:00–11:00
        protectedBreaks: [],
      }),
      fixedCommitments: [
        makeCommitment({
          id: "fix-mon-full",
          title: "All-Morning Lab",
          recurrence: { pattern: "once", startDate: TEST_WEEK_START },
          timeRange: { startMinute: 540, endMinute: 660 },
        }),
      ],
      activities: [],
    });
    const baseline = buildBaseline(input);

    const res = simulateCommitment({
      baselineSchedule: baseline,
      schedulerInput: input,
      proposed: {
        title: "Long Shift",
        date: TEST_WEEK_START,
        timeRange: { startMinute: 540, endMinute: 780 }, // 4h; no 4h window exists
      },
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.verdict, "cant_fit");
    assert.equal(res.suggestedAlternative, null);
  });

  it("deduplicates duplicate past-time validation messages while preserving unrelated errors", () => {
    const pastErr = {
      severity: "error" as const,
      code: "COMMITMENT_IN_PAST",
      field: "proposed",
      message:
        "Cannot simulate a commitment starting in elapsed time. Choose an upcoming slot.",
    };
    const otherErr = {
      severity: "error" as const,
      code: "INVALID_BUFFER",
      field: "proposed.bufferBeforeMinutes",
      message: "bufferBeforeMinutes must be a non-negative integer.",
    };

    // Guest format (identical primary + single validation issue) -> shown once
    const guestDedup = dedupeValidationErrors(pastErr.message, [pastErr]);
    assert.equal(guestDedup.message, pastErr.message);
    assert.equal(guestDedup.extras.length, 0);

    // Cloud format ("proposed: ..." prefix + single validation issue) -> shown once cleanly
    const cloudDedup = dedupeValidationErrors(
      `${pastErr.field}: ${pastErr.message}`,
      [pastErr]
    );
    assert.equal(cloudDedup.message, pastErr.message);
    assert.equal(cloudDedup.extras.length, 0);

    // Unrelated validation error is NEVER suppressed
    const multiDedup = dedupeValidationErrors(pastErr.message, [pastErr, otherErr]);
    assert.equal(multiDedup.extras.length, 1);
    assert.equal(multiDedup.extras[0].code, "INVALID_BUFFER");
  });
});
