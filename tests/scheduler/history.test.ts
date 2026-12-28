import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scheduleWeek } from "../../src/lib/scheduler/engine";
import { generateRescueOptions } from "../../src/lib/scheduler/rescue";
import {
  computeConstraintsFingerprint,
  createHistoryState,
  isValidConstraintsFingerprint,
  recordScheduleChange,
  redoScheduleChange,
  resetHistoryOnConstraintsChange,
  safeComputeConstraintsFingerprint,
  stampScheduleWithFingerprint,
  undoScheduleChange,
} from "../../src/lib/scheduler/history";
import { makeRescueEvent, makeStudentWeekFixture } from "./fixtures";

describe("history.ts — canonical ConstraintsFingerprint", () => {
  it("produces stable sha256 fingerprints independent of ordering and presentation fields", () => {
    const base = makeStudentWeekFixture();
    const fp0 = computeConstraintsFingerprint(base);
    assert.equal(isValidConstraintsFingerprint(fp0), true);
    assert.equal(isValidConstraintsFingerprint(""), false);
    assert.equal(computeConstraintsFingerprint(makeStudentWeekFixture()), fp0);

    // Reorder arrays and weekdays
    const reordered = makeStudentWeekFixture();
    reordered.fixedCommitments.reverse();
    reordered.availability.dailyWindows.reverse();
    reordered.activities.reverse();
    if (reordered.fixedCommitments[0].recurrence.pattern === "weekly") {
      reordered.fixedCommitments[0].recurrence.daysOfWeek.reverse();
    }
    assert.equal(computeConstraintsFingerprint(reordered), fp0);

    // Change presentation-only fields
    const presOnly = makeStudentWeekFixture();
    presOnly.fixedCommitments[0].title = "Renamed Lecture";
    presOnly.fixedCommitments[0].location = "Room 999";
    presOnly.availability.protectedBreaks[0].label = "Supper";
    presOnly.availability.updatedAt = "2026-12-31T00:00:00Z";
    presOnly.activities[0].title = "Updated Essay Title";
    presOnly.activities[0].description = "New notes";
    assert.equal(computeConstraintsFingerprint(presOnly), fp0);

    // Omitted activeDays === explicit [0,1,2,3,4,5,6]
    const allDays = makeStudentWeekFixture();
    allDays.activities[0].target.activeDays = [0, 1, 2, 3, 4, 5, 6];
    assert.equal(computeConstraintsFingerprint(allDays), fp0);
  });

  it("changes fingerprint on every meaningful scheduling input mutation", () => {
    const base = makeStudentWeekFixture();
    const fp0 = computeConstraintsFingerprint(base);

    const mutations: [string, (x: ReturnType<typeof makeStudentWeekFixture>) => void][] = [
      ["commitment time", (x) => { x.fixedCommitments[0].timeRange.endMinute = 690; }],
      ["commitment buffer", (x) => { x.fixedCommitments[0].bufferAfterMinutes = 30; }],
      ["availability window", (x) => { x.availability.dailyWindows[0].usableWindows[0].endMinute = 1200; }],
      ["protected break", (x) => { x.availability.protectedBreaks[0].timeRange.startMinute = 1160; }],
      ["activity target", (x) => { x.activities[0].target.targetValue = 420; }],
      ["activity deadline", (x) => { x.activities[0].dueDate = "2026-10-17"; }],
      ["activity priority", (x) => { x.activities[0].priority = 3; }],
      ["activity activeDays", (x) => { x.activities[0].target.activeDays = [0, 1, 2, 3, 4]; }],
      ["progress", (x) => {
        x.progress[0].completedByDate["2026-10-12"].completedMinutes = 90;
        x.progress[0].completedByDate["2026-10-12"].completedUnits = 2;
        x.progress[0].completedMinutes = 90;
        x.progress[0].completedUnits = 2;
      }],
      ["prior totals", (x) => { x.priorProgressTotals[0].priorCompletedMinutes = 120; }],
      ["timezone", (x) => { x.availability.timezone = "UTC"; }],
      ["missedMinutes", (x) => { x.progress[0].missedMinutes = 45; }],
      ["weekStartDate", (x) => {
        x.weekStartDate = "2026-10-19";
        x.progress[0].weekStartDate = "2026-10-19";
        x.progress[0].completedByDate = {
          "2026-10-19": { completedMinutes: 45, completedUnits: 1 },
        };
      }],
    ];

    for (const [label, mutate] of mutations) {
      const copy = makeStudentWeekFixture();
      mutate(copy);
      assert.notEqual(
        computeConstraintsFingerprint(copy),
        fp0,
        `Expected fingerprint change for ${label}`
      );
    }

    // Cutoff, temporary blocked interval activation, and rescue event status toggle
    const withCutoff = {
      ...makeStudentWeekFixture(),
      cutoff: { effectiveDate: "2026-10-13", effectiveMinute: 540 },
    };
    assert.notEqual(computeConstraintsFingerprint(withCutoff), fp0);

    const withActiveBlock = {
      ...makeStudentWeekFixture(),
      temporaryBlockedIntervals: [
        {
          date: "2026-10-14",
          timeRange: { startMinute: 660, endMinute: 720 },
          active: true,
          reason: "Errand",
        },
      ],
    };
    const withInactiveBlock = {
      ...makeStudentWeekFixture(),
      temporaryBlockedIntervals: [
        {
          date: "2026-10-14",
          timeRange: { startMinute: 660, endMinute: 720 },
          active: false,
          reason: "Errand",
        },
      ],
    };
    assert.notEqual(computeConstraintsFingerprint(withActiveBlock), fp0);
    assert.equal(computeConstraintsFingerprint(withInactiveBlock), fp0);

    const withAppliedRescue = {
      ...makeStudentWeekFixture(),
      rescueEvents: [makeRescueEvent({ id: "r-fp", status: "applied" })],
    };
    const withRevertedRescue = {
      ...makeStudentWeekFixture(),
      rescueEvents: [makeRescueEvent({ id: "r-fp", status: "reverted" })],
    };
    assert.notEqual(computeConstraintsFingerprint(withAppliedRescue), fp0);
    assert.equal(computeConstraintsFingerprint(withRevertedRescue), fp0);

    assert.equal(safeComputeConstraintsFingerprint(null as never).ok, false);
    assert.throws(() => computeConstraintsFingerprint(null as never), TypeError);
  });
});

describe("history.ts — Week Rescue lifecycle, beforeInputs, and stale-constraint guards", () => {
  it("supports apply -> undo -> re-apply -> undo while preserving pre/post fingerprints and monotonic versions", () => {
    const base = makeStudentWeekFixture();
    const fpBefore = computeConstraintsFingerprint(base);
    const rawS1 = scheduleWeek(base);
    assert.equal(rawS1.ok, true);
    if (!rawS1.ok) return;
    const s1 = stampScheduleWithFingerprint(rawS1.schedule, fpBefore);

    const evt = makeRescueEvent({ id: "rsc-hist" });
    const gen = generateRescueOptions({
      currentSchedule: s1,
      schedulerInput: base,
      event: evt,
    });
    assert.equal(gen.ok, true);
    if (!gen.ok) return;

    const chosen = gen.event.options[0];
    const appliedEvt = { ...evt, status: "applied" as const, appliedOptionId: chosen.id };
    const appliedIn = {
      ...base,
      cutoff: { effectiveDate: evt.effectiveDate, effectiveMinute: evt.effectiveMinute },
      rescueEvents: [appliedEvt],
    };
    const revertedIn = {
      ...base,
      rescueEvents: [{ ...appliedEvt, status: "reverted" as const }],
    };
    const fpAfter = computeConstraintsFingerprint(appliedIn);

    const hist = createHistoryState(s1.id, 2);

    // Unstamped rescue snapshot without beforeInputs must fail
    const unstamped = recordScheduleChange({
      history: hist,
      beforeSnapshot: rawS1.schedule,
      afterSnapshot: chosen.resultingSchedule,
      actionType: "apply_week_rescue",
      summary: "Missing beforeInputs",
      diff: chosen.diff,
      currentInputs: appliedIn,
      expectedVersion: 1,
      rescueEventId: evt.id,
      createdAt: "2026-10-13T17:00:00Z",
    });
    assert.equal(unstamped.ok, false);
    if (!unstamped.ok) assert.equal(unstamped.reason, "stale_constraints");

    // Mismatched beforeInputs versus already-stamped beforeSnapshot must fail
    const mismatchedBefore = recordScheduleChange({
      history: hist,
      beforeSnapshot: s1,
      afterSnapshot: chosen.resultingSchedule,
      actionType: "apply_week_rescue",
      summary: "Mismatched beforeInputs",
      diff: chosen.diff,
      beforeInputs: appliedIn, // does not match s1's fpBefore
      currentInputs: appliedIn,
      expectedVersion: 1,
      rescueEventId: evt.id,
      createdAt: "2026-10-13T17:00:00Z",
    });
    assert.equal(mismatchedBefore.ok, false);
    if (!mismatchedBefore.ok) assert.equal(mismatchedBefore.reason, "stale_constraints");

    // Valid record with beforeInputs preserves both fingerprints
    const rec = recordScheduleChange({
      history: hist,
      beforeSnapshot: s1,
      afterSnapshot: chosen.resultingSchedule,
      actionType: "apply_week_rescue",
      summary: "Applied rescue",
      diff: chosen.diff,
      beforeInputs: base,
      currentInputs: appliedIn,
      expectedVersion: 1,
      rescueEventId: evt.id,
      appliedOptionId: chosen.id,
      createdAt: "2026-10-13T17:00:00Z",
    });
    assert.equal(rec.ok, true);
    if (!rec.ok) return;
    assert.equal(rec.entry.beforeSnapshot.constraintsFingerprint, fpBefore);
    assert.equal(rec.entry.afterSnapshot.constraintsFingerprint, fpAfter);

    // Undo (v2 -> v3)
    const u1 = undoScheduleChange({
      history: rec.history,
      currentSchedule: rec.schedule,
      currentInputs: appliedIn,
      expectedVersion: 2,
    });
    assert.equal(u1.ok, true);
    if (!u1.ok) return;
    assert.equal(u1.schedule.version, 3);
    assert.equal(u1.schedule.generatedBy, "undo");
    assert.equal(u1.schedule.restoredFromVersion, 1);
    assert.equal(u1.schedule.constraintsFingerprint, fpBefore);
    assert.equal(u1.updatedRescueEventStatus?.status, "reverted");

    // Duplicate Undo rejected
    const dupUndo = undoScheduleChange({
      history: u1.history,
      currentSchedule: u1.schedule,
      currentInputs: revertedIn,
      expectedVersion: 3,
    });
    assert.equal(dupUndo.ok, false);
    if (!dupUndo.ok) assert.equal(dupUndo.reason, "stack_empty");

    // Re-apply (v3 -> v4)
    const rd1 = redoScheduleChange({
      history: u1.history,
      currentSchedule: u1.schedule,
      currentInputs: revertedIn,
      expectedVersion: 3,
    });
    assert.equal(rd1.ok, true);
    if (!rd1.ok) return;
    assert.equal(rd1.schedule.version, 4);
    assert.equal(rd1.schedule.generatedBy, "redo");
    assert.equal(rd1.schedule.restoredFromVersion, 2);
    assert.equal(rd1.schedule.constraintsFingerprint, fpAfter);
    assert.equal(rd1.updatedRescueEventStatus?.status, "applied");

    // Duplicate Redo rejected
    const dupRedo = redoScheduleChange({
      history: rd1.history,
      currentSchedule: rd1.schedule,
      currentInputs: appliedIn,
      expectedVersion: 4,
    });
    assert.equal(dupRedo.ok, false);
    if (!dupRedo.ok) assert.equal(dupRedo.reason, "stack_empty");

    // Malformed history stack entry rejected safely
    const malformedStack = undoScheduleChange({
      history: { ...rd1.history, undoStack: [null as never] },
      currentSchedule: rd1.schedule,
      currentInputs: appliedIn,
      expectedVersion: 4,
    });
    assert.equal(malformedStack.ok, false);
    if (!malformedStack.ok) assert.equal(malformedStack.reason, "stale_constraints");

    // Undo again (v4 -> v5)
    const u2 = undoScheduleChange({
      history: rd1.history,
      currentSchedule: rd1.schedule,
      currentInputs: appliedIn,
      expectedVersion: 4,
    });
    assert.equal(u2.ok, true);
    if (!u2.ok) return;
    assert.equal(u2.schedule.version, 5);

    // Stale constraints rejected on Undo & Re-apply
    const staleAvail = structuredClone(appliedIn);
    staleAvail.availability.defaultBreakMinutes = 30;
    const staleUndo = undoScheduleChange({
      history: rd1.history,
      currentSchedule: rd1.schedule,
      currentInputs: staleAvail,
      expectedVersion: 4,
    });
    assert.equal(staleUndo.ok, false);
    if (!staleUndo.ok) assert.equal(staleUndo.reason, "stale_constraints");

    const staleDeadline = structuredClone(revertedIn);
    staleDeadline.activities[0].dueDate = "2026-10-15";
    const staleRedo = redoScheduleChange({
      history: u1.history,
      currentSchedule: u1.schedule,
      currentInputs: staleDeadline,
      expectedVersion: 3,
    });
    assert.equal(staleRedo.ok, false);
    if (!staleRedo.ok) assert.equal(staleRedo.reason, "stale_constraints");

    // Version conflict
    const conflict = undoScheduleChange({
      history: rd1.history,
      currentSchedule: rd1.schedule,
      currentInputs: appliedIn,
      expectedVersion: 99,
    });
    assert.equal(conflict.ok, false);
    if (!conflict.ok) assert.equal(conflict.reason, "version_conflict");

    // Snapshot isolation
    rd1.schedule.sessions[0].title = "MUTATED";
    assert.notEqual(
      rd1.history.undoStack[0].afterSnapshot.sessions[0].title,
      "MUTATED"
    );

    // Reset clears both stacks
    const cleared = resetHistoryOnConstraintsChange(u1.history);
    assert.equal(cleared.undoStack.length, 0);
    assert.equal(cleared.redoStack.length, 0);
  });

  it("enforces maxEntries truncation and rejects mismatched non-rescue transitions", () => {
    const base = makeStudentWeekFixture();
    const fp = computeConstraintsFingerprint(base);
    const raw = scheduleWeek(base);
    assert.equal(raw.ok, true);
    if (!raw.ok) return;
    const s1 = stampScheduleWithFingerprint(raw.schedule, fp);
    const emptyDiff = {
      addedSessions: [],
      removedSessionIds: [],
      movedSessions: [],
      shortenedSessions: [],
    };
    const hist = createHistoryState(s1.id, 2);

    const changed = makeStudentWeekFixture();
    changed.availability.defaultBreakMinutes = 25;
    const mismatch = recordScheduleChange({
      history: hist,
      beforeSnapshot: s1,
      afterSnapshot: { ...structuredClone(s1), version: 2, generatedBy: "manual_edit" },
      actionType: "manual_edit",
      summary: "Mismatch",
      diff: emptyDiff,
      currentInputs: changed,
      expectedVersion: 1,
      createdAt: "2026-10-12T08:00:00Z",
    });
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.equal(mismatch.reason, "stale_constraints");

    let cur = s1;
    let curHist = hist;
    for (let v = 1; v <= 3; v++) {
      const next = { ...structuredClone(cur), version: v + 1, generatedBy: "manual_edit" as const };
      const rec = recordScheduleChange({
        history: curHist,
        beforeSnapshot: cur,
        afterSnapshot: next,
        actionType: "manual_edit",
        summary: `Edit ${v}`,
        diff: emptyDiff,
        currentInputs: base,
        expectedVersion: v,
        createdAt: "2026-10-12T08:00:00Z",
      });
      assert.equal(rec.ok, true);
      if (!rec.ok) return;
      cur = rec.schedule;
      curHist = rec.history;
    }
    assert.equal(curHist.undoStack.length, 2);
    assert.equal(curHist.undoStack[0].fromVersion, 2);
    assert.equal(curHist.undoStack[1].fromVersion, 3);
  });
});
