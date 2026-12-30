/**
 * Regression tests for Step 8.9.35.1 — Remaining Open Free-Time Display
 *
 * Ensures `getRemainingFreeSlots()` and `computeRemainingFreeMinutes()`
 * exclude elapsed days and elapsed portions of the current day without
 * mutating stored schedule snapshots, summaries, fingerprints, history,
 * or Week Rescue recovery cost calculations.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSampleWeekWorkspace } from "../../src/lib/planner/format";
import {
  applyRescueService,
  generateRescueService,
  planWeekService,
} from "../../src/lib/planner/server-service";
import {
  computeRemainingFreeMinutes,
  getRemainingFreeSlots,
} from "../../src/lib/planner/session-status";
import type { PlannerInputsPayload } from "../../src/lib/planner/types";
import type { FreeSlot, WeekRescueEvent } from "../../src/lib/scheduler/types";

const WEEK_START = "2026-12-28"; // Monday
const TZ = "Asia/Kolkata";

function buildSampleInputs(): PlannerInputsPayload {
  const sample = createSampleWeekWorkspace(WEEK_START, TZ);
  return {
    weekStartDate: sample.weekStartDate,
    availability: sample.availability,
    fixedCommitments: sample.fixedCommitments,
    activities: sample.activities,
    progress: sample.progress,
    priorProgressTotals: sample.priorProgressTotals,
    temporaryBlockedIntervals: sample.temporaryBlockedIntervals,
    rescueEvents: sample.rescueEvents,
  };
}

function sumByDate(slots: readonly FreeSlot[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const slot of slots) {
    map[slot.date] = (map[slot.date] ?? 0) + slot.durationMinutes;
  }
  return map;
}

describe("session-status.ts — remaining open free-time display", () => {
  it("excludes elapsed Mon–Thu slots and elapsed Friday morning when evaluating a Monday-generated schedule at Friday 09:00", () => {
    const inputs = buildSampleInputs();
    const planned = planWeekService({
      ...inputs,
      now: { date: "2026-12-28", minute: 0 }, // Monday 00:00 -> full 55h 45m stored
      generatedBy: "initial_plan",
      generatedAt: "2026-12-28T00:00:00Z",
    });
    assert.equal(planned.ok, true);
    if (!planned.ok) return;

    // Sanity check: stored generation-time summary matches full sample week (3345m = 55h 45m)
    assert.equal(planned.schedule.summary.remainingFreeMinutes, 3345);

    const friday09 = { date: "2027-01-01", minute: 540 }; // Fri 09:00
    const remainingSlots = getRemainingFreeSlots(planned.schedule.freeSlots, friday09);
    const remainingMinutes = computeRemainingFreeMinutes(
      planned.schedule.freeSlots,
      friday09
    );
    const byDate = sumByDate(remainingSlots);

    // Elapsed Monday–Thursday days must be completely excluded
    for (const pastDate of ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"]) {
      assert.equal(byDate[pastDate] ?? 0, 0, `${pastDate} must have 0 remaining free minutes`);
    }

    // Expected Friday-onward remaining free minutes directly from original slots
    const expectedFromRaw = planned.schedule.freeSlots.reduce((acc, slot) => {
      if (slot.date > "2027-01-01") return acc + slot.durationMinutes;
      if (slot.date === "2027-01-01" && slot.timeRange.endMinute > 540) {
        return acc + (slot.timeRange.endMinute - Math.max(slot.timeRange.startMinute, 540));
      }
      return acc;
    }, 0);

    // No slot on Friday may start before 09:00 (540)
    for (const slot of remainingSlots) {
      if (slot.date === "2027-01-01") {
        assert.ok(slot.timeRange.startMinute >= 540);
      }
    }

    // Check exact delta on Friday vs full stored Friday free time
    const rawFriMinutes = sumByDate(planned.schedule.freeSlots)["2027-01-01"] ?? 0;
    assert.ok((byDate["2027-01-01"] ?? 0) < rawFriMinutes);
    assert.equal(remainingMinutes, expectedFromRaw);
    assert.equal(
      remainingMinutes,
      remainingSlots.reduce((acc, s) => acc + s.durationMinutes, 0)
    );
    assert.ok(remainingMinutes < planned.schedule.summary.remainingFreeMinutes);
  });

  it("excludes elapsed portions of Friday through 12:00 on a Monday-generated schedule", () => {
    const inputs = buildSampleInputs();
    const planned = planWeekService({
      ...inputs,
      now: { date: "2026-12-28", minute: 0 },
      generatedBy: "initial_plan",
      generatedAt: "2026-12-28T00:00:00Z",
    });
    assert.equal(planned.ok, true);
    if (!planned.ok) return;

    const at09 = computeRemainingFreeMinutes(planned.schedule.freeSlots, {
      date: "2027-01-01",
      minute: 540,
    });
    const slotsAt12 = getRemainingFreeSlots(planned.schedule.freeSlots, {
      date: "2027-01-01",
      minute: 720,
    });
    const at12 = computeRemainingFreeMinutes(planned.schedule.freeSlots, {
      date: "2027-01-01",
      minute: 720,
    });

    // Every slot on Friday starts at or after 12:00 (720)
    for (const slot of slotsAt12) {
      assert.ok(slot.date >= "2027-01-01");
      if (slot.date === "2027-01-01") {
        assert.ok(slot.timeRange.startMinute >= 720);
      }
    }

    // Saturday & Sunday remain completely unchanged from stored schedule
    const rawByDate = sumByDate(planned.schedule.freeSlots);
    const remByDate = sumByDate(slotsAt12);
    assert.equal(remByDate["2027-01-02"], rawByDate["2027-01-02"]);
    assert.equal(remByDate["2027-01-03"], rawByDate["2027-01-03"]);

    // 12:00 must be strictly less than or equal to 09:00 and match exact elapsed overlap
    const elapsedFri09To12 = getRemainingFreeSlots(planned.schedule.freeSlots, {
      date: "2027-01-01",
      minute: 540,
    })
      .filter((s) => s.date === "2027-01-01")
      .reduce((acc, s) => {
        const end = Math.min(s.timeRange.endMinute, 720);
        return end > s.timeRange.startMinute ? acc + (end - s.timeRange.startMinute) : acc;
      }, 0);
    assert.equal(at09 - at12, elapsedFri09To12);
    assert.ok(elapsedFri09To12 > 0);
  });

  it("preserves complete full-week free time for a future week and returns zero for a past week", () => {
    const inputs = buildSampleInputs();
    const planned = planWeekService({
      ...inputs,
      now: { date: "2026-12-20", minute: 600 }, // prior week -> future week
      generatedBy: "initial_plan",
      generatedAt: "2026-12-20T04:30:00Z",
    });
    assert.equal(planned.ok, true);
    if (!planned.ok) return;

    // Future week: now is before Monday 2026-12-28
    const futureNow = { date: "2026-12-25", minute: 900 };
    const futureSlots = getRemainingFreeSlots(planned.schedule.freeSlots, futureNow);
    const futureMinutes = computeRemainingFreeMinutes(
      planned.schedule.freeSlots,
      futureNow
    );
    assert.deepEqual(futureSlots, planned.schedule.freeSlots);
    assert.equal(futureMinutes, planned.schedule.summary.remainingFreeMinutes);
    assert.equal(futureMinutes, 3345);

    // Past week: now is after Sunday 2027-01-03
    const pastNow = { date: "2027-01-05", minute: 540 };
    const pastSlots = getRemainingFreeSlots(planned.schedule.freeSlots, pastNow);
    const pastMinutes = computeRemainingFreeMinutes(
      planned.schedule.freeSlots,
      pastNow
    );
    assert.deepEqual(pastSlots, []);
    assert.equal(pastMinutes, 0);
  });

  it("never mutates stored schedule.summary.remainingFreeMinutes, schedule.freeSlots, fingerprint, or history snapshots", () => {
    const inputs = buildSampleInputs();
    const planned = planWeekService({
      ...inputs,
      now: { date: "2026-12-28", minute: 0 },
      generatedBy: "initial_plan",
      generatedAt: "2026-12-28T00:00:00Z",
    });
    assert.equal(planned.ok, true);
    if (!planned.ok) return;

    const beforeScheduleJson = JSON.stringify(planned.schedule);
    const beforeHistoryJson = JSON.stringify(planned.history);
    const beforeSummary = planned.schedule.summary.remainingFreeMinutes;
    const beforeFp = planned.schedule.constraintsFingerprint;

    // Evaluate remaining free time at Friday 12:00 and mutate returned copy
    const returned = getRemainingFreeSlots(planned.schedule.freeSlots, {
      date: "2027-01-01",
      minute: 720,
    });
    assert.ok(returned.length > 0);
    returned[0].durationMinutes = 9999;
    returned[0].timeRange.startMinute = 0;
    const remaining = computeRemainingFreeMinutes(planned.schedule.freeSlots, {
      date: "2027-01-01",
      minute: 720,
    });
    assert.ok(remaining < beforeSummary);

    // Original stored schedule & history remain byte-for-byte identical
    assert.equal(JSON.stringify(planned.schedule), beforeScheduleJson);
    assert.equal(JSON.stringify(planned.history), beforeHistoryJson);
    assert.equal(planned.schedule.summary.remainingFreeMinutes, 3345);
    assert.equal(planned.schedule.constraintsFingerprint, beforeFp);
  });

  it("leaves Week Rescue cost calculations unchanged and consistent with the post-cutoff remaining free-time delta", () => {
    const inputs = buildSampleInputs();
    const planned = planWeekService({
      ...inputs,
      now: { date: "2026-12-28", minute: 540 }, // Monday 09:00
      generatedBy: "initial_plan",
      generatedAt: "2026-12-28T03:30:00Z",
    });
    assert.equal(planned.ok, true);
    if (!planned.ok) return;

    const rescueNow = { date: "2027-01-01", minute: 720 }; // Friday 12:00
    const preRescueDisplayedFree = computeRemainingFreeMinutes(
      planned.schedule.freeSlots,
      rescueNow
    );

    const rescueEvent: WeekRescueEvent = {
      id: "rsc-free-time-check",
      weekStartDate: WEEK_START,
      triggerType: "unplanned_commitment",
      triggerSummary: "Unexpected 3-hour Friday afternoon shift",
      effectiveDate: rescueNow.date,
      effectiveMinute: rescueNow.minute,
      affectedActivityIds: [],
      blockedWindow: {
        date: "2027-01-01",
        timeRange: { startMinute: 780, endMinute: 960 }, // 13:00–16:00
        reason: "Shift",
      },
      sourceScheduleVersion: planned.schedule.version,
      options: [],
      status: "pending",
      createdAt: "2027-01-01T06:30:00Z",
    };

    const generated = generateRescueService({
      currentSchedule: planned.schedule,
      inputs: { ...inputs, cutoff: planned.appliedCutoff },
      event: rescueEvent,
      generatedAt: "2027-01-01T06:30:00Z",
    });
    assert.equal(generated.ok, true);
    if (!generated.ok) return;

    const shiftOption = generated.event.options.find(
      (opt) => opt.strategy === "shift_within_week"
    );
    assert.ok(shiftOption, "expected shift_within_week recovery option");

    const postRescueDisplayedFree = computeRemainingFreeMinutes(
      shiftOption.resultingSchedule.freeSlots,
      rescueNow
    );

    // Week Rescue freeTimeReducedMinutes must match the same-horizon displayed delta
    assert.equal(shiftOption.recoveryCost.freeTimeReducedMinutes, 180);
    assert.equal(
      preRescueDisplayedFree - postRescueDisplayedFree,
      shiftOption.recoveryCost.freeTimeReducedMinutes
    );

    // Applying Week Rescue leaves Undo snapshot with original pre-rescue summary intact
    const applied = applyRescueService({
      currentSchedule: planned.schedule,
      history: planned.history,
      inputs: { ...inputs, cutoff: planned.appliedCutoff },
      event: generated.event,
      selectedOptionId: shiftOption.id,
      resolvedAt: "2027-01-01T06:31:00Z",
    });
    assert.equal(applied.ok, true);
    if (!applied.ok) return;

    const lastUndo = applied.history.undoStack[applied.history.undoStack.length - 1];
    assert.equal(
      lastUndo.beforeSnapshot.summary.remainingFreeMinutes,
      planned.schedule.summary.remainingFreeMinutes
    );
    assert.equal(
      lastUndo.beforeSnapshot.constraintsFingerprint,
      planned.schedule.constraintsFingerprint
    );
  });
});
