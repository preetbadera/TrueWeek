/**
 * Regression tests for forward 15-minute alignment of newly generated
 * flexible activity session start times.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scheduleWeek } from "../../src/lib/scheduler/engine";
import { generateRescueOptions } from "../../src/lib/scheduler/rescue";
import type {
  ActivityScheduledSession,
  LockedCommitmentSession,
  WeeklySchedule,
} from "../../src/lib/scheduler/types";
import {
  makeActivity,
  makeAvailability,
  makeCommitment,
  makeRescueEvent,
  TEST_WEEK_START,
} from "./fixtures";

function getActivitySessions(schedule: WeeklySchedule): ActivityScheduledSession[] {
  return schedule.sessions.filter(
    (s): s is ActivityScheduledSession => s.sourceType === "activity"
  );
}

describe("engine.ts — 15-minute forward start-time alignment", () => {
  it("rounds 1:16 PM forward to 1:30 PM, 1:37 PM to 1:45 PM, 2:08 PM to 2:15 PM, and keeps 1:30 PM unchanged", () => {
    const cases = [
      { label: "1:16 PM -> 1:30 PM", cutoffMin: 13 * 60 + 16, expectedStart: 13 * 60 + 30 },
      { label: "1:37 PM -> 1:45 PM", cutoffMin: 13 * 60 + 37, expectedStart: 13 * 60 + 45 },
      { label: "2:08 PM -> 2:15 PM", cutoffMin: 14 * 60 + 8, expectedStart: 14 * 60 + 15 },
      { label: "1:30 PM -> 1:30 PM (already aligned)", cutoffMin: 13 * 60 + 30, expectedStart: 13 * 60 + 30 },
    ];

    for (const c of cases) {
      const res = scheduleWeek({
        weekStartDate: TEST_WEEK_START,
        availability: makeAvailability({
          defaultBreakMinutes: 15,
          usableWindowsForDay: (day) =>
            day === 0 ? [{ startMinute: 480, endMinute: 1200 }] : [],
          protectedBreaks: [],
        }),
        fixedCommitments: [],
        activities: [
          makeActivity({
            id: "act-essay",
            title: "Policy Essay",
            target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 60 },
            preferences: {
              minSessionMinutes: 60,
              maxSessionMinutes: 60,
              canSplit: false,
              preferredTimeOfDay: "any",
              avoidRestDays: false,
            },
          }),
        ],
        cutoff: { effectiveDate: TEST_WEEK_START, effectiveMinute: c.cutoffMin },
      });

      assert.equal(res.ok, true, c.label);
      if (!res.ok) continue;
      const sessions = getActivitySessions(res.schedule);
      assert.equal(sessions.length, 1, c.label);
      assert.equal(sessions[0].timeRange.startMinute, c.expectedStart, c.label);
      assert.equal(sessions[0].timeRange.startMinute >= c.cutoffMin, true, c.label);
      assert.equal(sessions[0].timeRange.startMinute % 15, 0, c.label);
    }
  });

  it("keeps fixed commitments, breaks, buffers, and non-overlapping constraints valid after alignment", () => {
    const res = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        defaultBreakMinutes: 10, // creates unaligned gaps (e.g. 11:00 + 10m = 11:10 -> aligns to 11:15)
        usableWindowsForDay: (day) =>
          day === 0 ? [{ startMinute: 540, endMinute: 960 }] : [],
        protectedBreaks: [
          {
            id: "brk-lunch",
            label: "Lunch",
            recurrence: { pattern: "weekly", daysOfWeek: [0], startDate: TEST_WEEK_START },
            timeRange: { startMinute: 780, endMinute: 810 }, // 13:00–13:30
          },
        ],
      }),
      fixedCommitments: [
        makeCommitment({
          id: "fix-morning",
          title: "Seminar",
          recurrence: { pattern: "weekly", daysOfWeek: [0], startDate: TEST_WEEK_START },
          timeRange: { startMinute: 540, endMinute: 653 }, // ends at 10:53 (odd minute!)
          bufferAfterMinutes: 12, // buffer ends at 11:05 -> next activity aligns to 11:15
        }),
      ],
      activities: [
        makeActivity({
          id: "act-a",
          title: "Readings",
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 60 },
          preferences: {
            minSessionMinutes: 30,
            maxSessionMinutes: 60,
            canSplit: true,
            preferredTimeOfDay: "any",
            avoidRestDays: false,
          },
        }),
        makeActivity({
          id: "act-b",
          title: "Notes",
          target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 45 },
          preferences: {
            minSessionMinutes: 30,
            maxSessionMinutes: 45,
            canSplit: true,
            preferredTimeOfDay: "any",
            avoidRestDays: false,
          },
        }),
      ],
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;

    // Fixed commitment completely unchanged
    const locked = res.schedule.sessions.find(
      (s): s is LockedCommitmentSession => s.sourceType === "fixed_commitment"
    )!;
    assert.deepEqual(locked.timeRange, { startMinute: 540, endMinute: 653 });

    // Every generated activity starts on a 15-minute boundary, after buffer (665 -> 675), with no overlaps
    const acts = getActivitySessions(res.schedule);
    assert.ok(acts.length >= 2);
    assert.equal(
      acts.reduce((sum, a) => sum + a.durationMinutes, 0),
      105
    );
    for (const a of acts) {
      assert.equal(a.timeRange.startMinute % 15, 0);
      assert.ok(a.timeRange.startMinute >= 675, `Expected >= 675, got ${a.timeRange.startMinute}`);
    }
    for (let i = 1; i < acts.length; i += 1) {
      assert.ok(acts[i - 1].timeRange.endMinute + 10 <= acts[i].timeRange.startMinute);
    }

    // Verify no overlap across ALL sessions on Monday
    const sorted = res.schedule.sessions
      .slice()
      .sort((x, y) => x.timeRange.startMinute - y.timeRange.startMinute);
    for (let i = 1; i < sorted.length; i += 1) {
      assert.ok(
        sorted[i - 1].timeRange.endMinute <= sorted[i].timeRange.startMinute,
        "Expected zero session overlaps"
      );
    }
  });

  it("never modifies existing preserved sessions even if they started on an unaligned minute", () => {
    const preservedUnaligned: ActivityScheduledSession = {
      id: "act:preserved:unaligned",
      weekStartDate: TEST_WEEK_START,
      date: TEST_WEEK_START,
      dayOfWeek: 0,
      timeRange: { startMinute: 607, endMinute: 667 }, // 10:07–11:07
      durationMinutes: 60,
      title: "Preserved Session",
      sourceType: "activity",
      sourceId: "act-a",
      category: "coursework",
      isLocked: false,
      status: "scheduled",
    };

    const res = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        defaultBreakMinutes: 15,
        usableWindowsForDay: (day) =>
          day === 0 ? [{ startMinute: 480, endMinute: 1200 }] : [],
        protectedBreaks: [],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-a",
          title: "Preserved Session",
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 120 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 60,
            canSplit: true,
            preferredTimeOfDay: "any",
            avoidRestDays: false,
          },
        }),
      ],
      cutoff: { effectiveDate: TEST_WEEK_START, effectiveMinute: 736 }, // 12:16 PM
      preservedSessions: [preservedUnaligned],
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    const acts = getActivitySessions(res.schedule);
    assert.equal(acts.length, 2);
    // Existing preserved session untouched at 10:07
    assert.deepEqual(acts[0].timeRange, { startMinute: 607, endMinute: 667 });
    // New follow-up session forward-aligned from 12:16 PM -> 12:30 PM
    assert.deepEqual(acts[1].timeRange, { startMinute: 750, endMinute: 810 });
  });

  it("reports honest shortfall rather than forcing a session into an unaligned gap shorter than minSessionMinutes after rounding", () => {
    // Window is 13:16–14:15 (59m). Aligning forward to 13:30 leaves only 45m < 60m minSessionMinutes.
    const res = scheduleWeek({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        defaultBreakMinutes: 15,
        usableWindowsForDay: (day) =>
          day === 0 ? [{ startMinute: 480, endMinute: 14 * 60 + 15 }] : [],
        protectedBreaks: [],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-strict",
          title: "Strict 60m Block",
          target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 60 },
          preferences: {
            minSessionMinutes: 60,
            maxSessionMinutes: 60,
            canSplit: false,
            preferredTimeOfDay: "any",
            avoidRestDays: false,
          },
        }),
      ],
      cutoff: { effectiveDate: TEST_WEEK_START, effectiveMinute: 13 * 60 + 16 }, // 1:16 PM
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(getActivitySessions(res.schedule).length, 0);
    assert.equal(res.schedule.summary.totalShortfallMinutes, 60);
    assert.equal(res.schedule.summary.isFullyFeasible, false);
  });

  it("respects recovery cutoff and preserves unaffected sessions inside Week Rescue with aligned replacement starts", () => {
    const schedulerInput = {
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        defaultBreakMinutes: 15,
        usableWindowsForDay: (day) =>
          day === 0 || day === 1 ? [{ startMinute: 480, endMinute: 1200 }] : [],
        protectedBreaks: [],
      }),
      fixedCommitments: [],
      activities: [
        makeActivity({
          id: "act-essay",
          title: "Literature Essay",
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
    };

    const base = scheduleWeek(schedulerInput);
    assert.equal(base.ok, true);
    if (!base.ok) return;
    const baseActs = getActivitySessions(base.schedule);
    assert.equal(baseActs.length, 2);

    const rescue = generateRescueOptions({
      currentSchedule: base.schedule,
      schedulerInput,
      event: makeRescueEvent({
        id: "rsc-align",
        triggerType: "missed_session",
        triggerSummary: "Missed first session",
        effectiveDate: TEST_WEEK_START,
        effectiveMinute: 13 * 60 + 16, // 1:16 PM -> replacement starts >= 1:30 PM (810)
        affectedActivityIds: ["act-essay"],
        blockedWindow: undefined,
        sourceScheduleVersion: base.schedule.version,
      }),
      missedSessionIds: [baseActs[0].id],
    });

    assert.equal(rescue.ok, true);
    if (!rescue.ok || !rescue.recommendedOptionId) return;
    const opt = rescue.event.options.find((o) => o.id === rescue.recommendedOptionId)!;
    const afterActs = getActivitySessions(opt.resultingSchedule);
    // Original missed session kept intact; unaffected session kept; replacement aligned >= 1:30 PM
    assert.equal(afterActs.find((s) => s.id === baseActs[0].id)?.status, "missed");
    assert.equal(afterActs.find((s) => s.id === baseActs[1].id)?.status, "scheduled");
    const newSessions = opt.diff.addedSessions;
    assert.ok(newSessions.length > 0);
    for (const s of newSessions) {
      assert.equal(s.timeRange.startMinute % 15, 0);
      assert.ok(
        s.date > TEST_WEEK_START || s.timeRange.startMinute >= 13 * 60 + 30
      );
    }
  });
});
