import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  calculatePlacementScore,
  scheduleWeek,
  toTargetMinutes,
} from "../../src/lib/scheduler/engine";
import type { ActivityScheduledSession } from "../../src/lib/scheduler/types";
import {
  TEST_WEEK_START,
  makeActivity,
  makeAvailability,
  makeCommitment,
  makeProgress,
} from "./fixtures";

describe("engine.ts — target conversions and balanced scoring", () => {
  it("avoids floating-point overshoot on fractional count targets", () => {
    const countTarget = {
      mode: "flexible" as const,
      unit: "count" as const,
      period: "weekly" as const,
      targetValue: 1,
      estimatedMinutesPerUnit: 10,
    };
    assert.equal(toTargetMinutes(0.7 - 0.1, countTarget), 6);
    assert.equal(
      toTargetMinutes(2.5, { ...countTarget, estimatedMinutesPerUnit: 45 }),
      113
    );
  });

  it("computes deterministic placement scores with fairness and priority weights", () => {
    const essay = makeActivity({
      id: "act-a",
      title: "Policy Brief",
      priority: 1,
      isDeadlineBased: true,
      dueDate: "2026-10-25",
      target: { mode: "fixed", unit: "minutes", period: "total", targetValue: 360 },
    });
    const breakdown = calculatePlacementScore({
      activity: essay,
      effectiveDate: TEST_WEEK_START,
      weekEndDate: "2026-10-18",
      remainingMinutes: 120,
      targetMinutes: 360,
      completedMinutes: 120,
      alreadyPlacedMinutes: 0,
    });
    assert.equal(breakdown.priorityWeight, 40);
    assert.equal(breakdown.modeBonus, 20);
    assert.equal(breakdown.fairnessBoost, 20); // 1/3 done => 2/3 * 30 = 20
    assert.ok(breakdown.placementScore > 0);
  });
});

describe("engine.ts — three-pass allocation, constraints, and shortfalls", () => {
  it("protects fixed commitments, enforces breaks, non-stacking buffers, and stays deterministic", () => {
    const input = {
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({ defaultBreakMinutes: 15, protectedBreaks: [] }),
      fixedCommitments: [
        makeCommitment({
          id: "fix-law",
          title: "Constitutional Law Seminar",
          recurrence: { pattern: "weekly", daysOfWeek: [0, 2], startDate: "2026-10-05" },
          timeRange: { startMinute: 540, endMinute: 660 },
          bufferAfterMinutes: 25,
        }),
      ],
      activities: [
        makeActivity({
          id: "act-essay",
          title: "History Essay",
          category: "assignment",
          priority: 1,
          isDeadlineBased: true,
          dueDate: "2026-10-16",
          dueMinute: 1020,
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
          id: "act-read",
          title: "Biology Readings",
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
      ],
      progress: [
        makeProgress({
          activityId: "act-read",
          completedByDate: { "2026-10-12": { completedMinutes: 68, completedUnits: 1.5 } },
        }),
      ],
    };

    const snapshot = JSON.stringify(input);
    const r1 = scheduleWeek(input);
    const r2 = scheduleWeek(input);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    if (!r1.ok || !r2.ok) return;

    assert.equal(JSON.stringify(r1.schedule), JSON.stringify(r2.schedule));
    assert.equal(JSON.stringify(input), snapshot); // zero input mutation

    // Partial count progress: 4 - 1.5 = 2.5 units * 45m = 113m remaining
    assert.equal(
      r1.schedule.activitySummaries.find((s) => s.activityId === "act-read")?.scheduledMinutes,
      113
    );

    // Check dueMinute on Friday, bounds, no overlaps, breaks, and non-stacking buffers
    const sessionsByDate = new Map<string, typeof r1.schedule.sessions>();
    for (const s of r1.schedule.sessions) {
      assert.ok(s.timeRange.startMinute >= 0 && s.timeRange.endMinute <= 1440);
      if (s.sourceId === "act-essay" && s.date === "2026-10-16") {
        assert.ok(s.timeRange.endMinute <= 1020);
      }
      const list = sessionsByDate.get(s.date) ?? [];
      list.push(s);
      sessionsByDate.set(s.date, list);
    }

    for (const [, list] of sessionsByDate) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i];
          const b = list[j];
          assert.ok(
            a.timeRange.endMinute <= b.timeRange.startMinute ||
              b.timeRange.endMinute <= a.timeRange.startMinute
          );
          if (a.sourceType === "activity" && b.sourceType === "activity") {
            const gap = Math.max(
              b.timeRange.startMinute - a.timeRange.endMinute,
              a.timeRange.startMinute - b.timeRange.endMinute
            );
            assert.ok(gap >= 15);
          }
          if (a.sourceType === "fixed_commitment" && b.sourceType === "activity") {
            const after = b.timeRange.startMinute - a.timeRange.endMinute;
            if (after >= 0) assert.ok(after >= 25); // bufferAfter 25 > defaultBreak 15
          }
        }
      }
    }
  });

  it("uses true round-robin so urgent projects do not starve ongoing goals", () => {
    const res = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        maxWeeklyActivityMinutes: 240,
        usableWindowsForDay: (d) =>
          d === 0 ? [{ startMinute: 480, endMinute: 735 }] : [],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-urgent",
          title: "Capstone Draft",
          priority: 1,
          isDeadlineBased: true,
          dueDate: "2026-10-13",
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 360 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 120,
            canSplit: true,
            preferredTimeOfDay: "any",
            avoidRestDays: false,
          },
        }),
        makeActivity({
          id: "act-ongoing",
          title: "Seminar Reading",
          priority: 2,
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 180 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 120,
            canSplit: true,
            preferredTimeOfDay: "any",
            avoidRestDays: false,
          },
        }),
      ],
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(
      res.schedule.activitySummaries.find((s) => s.activityId === "act-urgent")?.scheduledMinutes,
      120
    );
    assert.equal(
      res.schedule.activitySummaries.find((s) => s.activityId === "act-ongoing")?.scheduledMinutes,
      120
    );
  });

  it("enforces canSplit: false, daily/weekly caps, and honest shortfall classification", () => {
    // canSplit: false with minimum mode must never create two separate sessions
    const noSplit = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        usableWindowsForDay: (d) => (d === 0 ? [{ startMinute: 480, endMinute: 720 }] : []),
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-ns",
          title: "Studio Critique Prep",
          category: "project",
          priority: 1,
          target: { mode: "minimum", unit: "minutes", period: "weekly", targetValue: 120, minimumValue: 60 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 120,
            canSplit: false,
            preferredTimeOfDay: "any",
            avoidRestDays: false,
          },
        }),
      ],
    });
    assert.equal(noSplit.ok, true);
    if (!noSplit.ok) return;
    const nsSessions = noSplit.schedule.sessions.filter(
      (s): s is ActivityScheduledSession => s.sourceType === "activity"
    );
    assert.equal(nsSessions.length, 1);
    assert.equal(noSplit.schedule.activitySummaries[0].hitMinimum, true);
    assert.equal(noSplit.schedule.activitySummaries[0].shortfallMinutes, 60);

    // Daily cap enforcement
    const capped = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        maxActivityMinutesForDay: () => 60,
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-cap",
          title: "Language Practice",
          target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 600 },
        }),
      ],
    });
    assert.equal(capped.ok, true);
    if (!capped.ok) return;
    assert.equal(capped.schedule.summary.scheduledActivityMinutes, 420);
    assert.equal(capped.schedule.shortfalls[0].shortfallMinutes, 180);

    // Free time only AFTER Wednesday deadline => deadline_too_close (regression test)
    const wed = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        usableWindowsForDay: (d) => (d >= 3 ? [{ startMinute: 480, endMinute: 900 }] : []),
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-wed",
          title: "Wednesday Presentation",
          isDeadlineBased: true,
          dueDate: "2026-10-14",
          target: { mode: "fixed", unit: "minutes", period: "total", targetValue: 120 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 120,
            canSplit: true,
            preferredTimeOfDay: "any",
            avoidRestDays: false,
          },
        }),
      ],
    });
    assert.equal(wed.ok, true);
    if (!wed.ok) return;
    assert.equal(wed.schedule.shortfalls[0].reason, "deadline_too_close");

    // Fragmented gaps shorter than minSessionMinutes => gap_too_small
    const gap = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        usableWindowsForDay: (d) =>
          d === 0
            ? [
                { startMinute: 480, endMinute: 510 },
                { startMinute: 540, endMinute: 570 },
              ]
            : [],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-gap",
          title: "Lab Write-up",
          target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 60 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 90,
            canSplit: true,
            preferredTimeOfDay: "any",
            avoidRestDays: false,
          },
        }),
      ],
    });
    assert.equal(gap.ok, true);
    if (!gap.ok) return;
    assert.equal(gap.schedule.shortfalls[0].reason, "gap_too_small");
  });

  it("handles invalid input with structured errors without throwing", () => {
    const res = scheduleWeek(null as never);
    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.ok(res.validation.errors.length > 0);
  });

  it("handles daily non-doubling, multi-week even pacing, fixed conflicts, overdue deadlines, and avoidRestDays fallback", () => {
    // 1. Daily target: missed Monday must NOT double Tuesday's target
    const dailyRes = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        usableWindowsForDay: (d) => (d === 1 ? [{ startMinute: 480, endMinute: 720 }] : []),
      }),
      fixedCommitments: [],
      cutoff: { effectiveDate: "2026-10-13", effectiveMinute: 480 }, // Tuesday
      activities: [
        makeActivity({
          id: "act-daily",
          title: "Daily Language Review",
          target: {
            mode: "minimum",
            unit: "count",
            period: "daily",
            targetValue: 4,
            minimumValue: 2,
            estimatedMinutesPerUnit: 15,
            activeDays: [0, 1],
          },
          preferences: {
            minSessionMinutes: 15,
            maxSessionMinutes: 60,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: false,
          },
        }),
      ],
    });
    assert.equal(dailyRes.ok, true);
    if (!dailyRes.ok) return;
    // Only Tuesday's 4 * 15 = 60m scheduled, never doubled with Monday's missed 60m
    assert.equal(dailyRes.schedule.activitySummaries[0].scheduledMinutes, 60);

    // 2. Multi-week total target even pacing (3 weeks remaining => ceil(360 / 3) = 120m/wk)
    const paced = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({ protectedBreaks: [] }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-thesis",
          title: "Senior Thesis Draft",
          category: "project",
          isDeadlineBased: true,
          dueDate: "2026-10-30", // 19 days inclusive from Oct 12 => ceil(19/7) = 3 weeks
          target: { mode: "fixed", unit: "minutes", period: "total", targetValue: 360 },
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
    assert.equal(paced.ok, true);
    if (!paced.ok) return;
    assert.equal(paced.schedule.activitySummaries[0].scheduledMinutes, 120);

    // 3. Competing fixed targets => fixed_target_conflict
    const conflict = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        usableWindowsForDay: (d) => (d === 0 ? [{ startMinute: 480, endMinute: 540 }] : []),
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-f1",
          title: "Economics Brief",
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 60 },
        }),
        makeActivity({
          id: "act-f2",
          title: "Biology Lab Report",
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 60 },
        }),
      ],
    });
    assert.equal(conflict.ok, true);
    if (!conflict.ok) return;
    assert.equal(conflict.schedule.shortfalls.length, 1);
    assert.equal(conflict.schedule.shortfalls[0].reason, "fixed_target_conflict");

    // 4. Overdue activity (dueDate < cutoff.effectiveDate) => 0m scheduled, deadline_too_close
    const overdue = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({ protectedBreaks: [] }),
      fixedCommitments: [],
      cutoff: { effectiveDate: "2026-10-15", effectiveMinute: 480 },
      activities: [
        makeActivity({
          id: "act-overdue",
          title: "Past Due Reflection",
          isDeadlineBased: true,
          dueDate: "2026-10-13",
          target: { mode: "fixed", unit: "minutes", period: "total", targetValue: 90 },
        }),
      ],
    });
    assert.equal(overdue.ok, true);
    if (!overdue.ok) return;
    assert.equal(overdue.schedule.summary.scheduledActivityMinutes, 0);
    assert.equal(overdue.schedule.shortfalls[0].reason, "deadline_too_close");

    // 5. avoidRestDays falls back to rest day (Sunday) when no weekday slot is open
    const restFallback = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        restDays: [6],
        usableWindowsForDay: (d) => (d === 6 ? [{ startMinute: 600, endMinute: 720 }] : []),
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-sun",
          title: "Exam Prep",
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 60 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 60,
            canSplit: true,
            preferredTimeOfDay: "morning",
            avoidRestDays: true,
          },
        }),
      ],
    });
    assert.equal(restFallback.ok, true);
    if (!restFallback.ok) return;
    assert.equal(restFallback.schedule.summary.scheduledActivityMinutes, 60);
    assert.equal(
      restFallback.schedule.sessions.find((s) => s.sourceId === "act-sun")?.dayOfWeek,
      6
    );
  });
});
