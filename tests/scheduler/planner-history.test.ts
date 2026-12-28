import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  applyRescueService,
  generateRescueService,
  planWeekService,
  redoScheduleService,
  undoScheduleService,
} from "../../src/lib/planner/server-service";
import type { PlannerInputsPayload } from "../../src/lib/planner/types";
import { makeRescueEvent, makeStudentWeekFixture } from "./fixtures";

function buildBaseInputs(): PlannerInputsPayload {
  const f = makeStudentWeekFixture();
  return {
    weekStartDate: f.weekStartDate,
    availability: f.availability,
    fixedCommitments: f.fixedCommitments,
    activities: f.activities,
    progress: f.progress,
    priorProgressTotals: f.priorProgressTotals,
    temporaryBlockedIntervals: [],
    rescueEvents: [],
  };
}

describe("planner server-service — multi-rescue Undo / Re-apply & stale guards", () => {
  it("handles Apply A -> Apply B -> Undo B -> Undo A -> Redo A -> Redo B with exact cutoff and status sync", () => {
    const baseInputs = buildBaseInputs();
    const initialCutoff = { effectiveDate: "2026-10-12", effectiveMinute: 480 };
    const startInputs: PlannerInputsPayload = { ...baseInputs, cutoff: initialCutoff };

    const plan = planWeekService({
      ...startInputs,
      generatedAt: "2026-10-12T06:00:00Z",
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.schedule.version, 1);

    // Rescue A (Wednesday)
    const evtA = makeRescueEvent({
      id: "rsc-a",
      effectiveDate: "2026-10-14",
      effectiveMinute: 540,
      sourceScheduleVersion: 1,
      blockedWindow: {
        date: "2026-10-14",
        timeRange: { startMinute: 660, endMinute: 780 },
        reason: "Clinic visit",
      },
    });
    const genA = generateRescueService({
      currentSchedule: plan.schedule,
      inputs: startInputs,
      event: evtA,
      generatedAt: "2026-10-13T16:00:00Z",
    });
    assert.equal(genA.ok, true);
    if (!genA.ok || !genA.recommendedOptionId) return;

    const appA = applyRescueService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs: startInputs,
      event: genA.event,
      selectedOptionId: genA.recommendedOptionId,
      resolvedAt: "2026-10-13T16:05:00Z",
    });
    assert.equal(appA.ok, true);
    if (!appA.ok) return;
    assert.equal(appA.schedule.version, 2);
    assert.deepEqual(appA.appliedCutoff, {
      effectiveDate: "2026-10-14",
      effectiveMinute: 540,
    });
    assert.deepEqual(appA.previousCutoff, initialCutoff);

    const inputsAfterA: PlannerInputsPayload = {
      ...startInputs,
      cutoff: appA.appliedCutoff,
      rescueEvents: appA.rescueEvents,
    };

    // Rescue B (Thursday) stacked on top of Rescue A
    const evtB = makeRescueEvent({
      id: "rsc-b",
      effectiveDate: "2026-10-15",
      effectiveMinute: 600,
      sourceScheduleVersion: 2,
      blockedWindow: {
        date: "2026-10-15",
        timeRange: { startMinute: 660, endMinute: 780 },
        reason: "Extra shift",
      },
    });
    const genB = generateRescueService({
      currentSchedule: appA.schedule,
      inputs: inputsAfterA,
      event: evtB,
      existingRescueEvents: appA.rescueEvents,
      generatedAt: "2026-10-14T16:00:00Z",
    });
    assert.equal(genB.ok, true);
    if (!genB.ok || !genB.recommendedOptionId) return;

    const appB = applyRescueService({
      currentSchedule: appA.schedule,
      history: appA.history,
      inputs: inputsAfterA,
      event: genB.event,
      selectedOptionId: genB.recommendedOptionId,
      resolvedAt: "2026-10-14T16:05:00Z",
    });
    assert.equal(appB.ok, true);
    if (!appB.ok) return;
    assert.equal(appB.schedule.version, 3);
    assert.deepEqual(appB.appliedCutoff, {
      effectiveDate: "2026-10-15",
      effectiveMinute: 600,
    });
    assert.deepEqual(appB.previousCutoff, appA.appliedCutoff);
    assert.equal(appB.rescueEvents.filter((e) => e.status === "applied").length, 2);

    const inputsAfterB: PlannerInputsPayload = {
      ...startInputs,
      cutoff: appB.appliedCutoff,
      rescueEvents: appB.rescueEvents,
    };

    // 1. Undo B -> B reverted, A stays applied, cutoff restores to A (Wed 09:00)
    const undoB = undoScheduleService({
      history: appB.history,
      currentSchedule: appB.schedule,
      inputs: inputsAfterB,
      expectedVersion: 3,
      previousCutoff: initialCutoff,
    });
    assert.equal(undoB.ok, true);
    if (!undoB.ok) return;
    assert.equal(undoB.schedule.version, 4);
    assert.equal(undoB.rescueEvents.find((e) => e.id === "rsc-a")?.status, "applied");
    assert.equal(undoB.rescueEvents.find((e) => e.id === "rsc-b")?.status, "reverted");
    assert.deepEqual(undoB.nextCutoff, {
      effectiveDate: "2026-10-14",
      effectiveMinute: 540,
    });

    const inputsAfterUndoB: PlannerInputsPayload = {
      ...startInputs,
      cutoff: undoB.nextCutoff ?? undefined,
      rescueEvents: undoB.rescueEvents,
    };

    // 2. Undo A -> both reverted, original initialCutoff restored
    const undoA = undoScheduleService({
      history: undoB.history,
      currentSchedule: undoB.schedule,
      inputs: inputsAfterUndoB,
      expectedVersion: 4,
      previousCutoff: initialCutoff,
    });
    assert.equal(undoA.ok, true);
    if (!undoA.ok) return;
    assert.equal(undoA.schedule.version, 5);
    assert.equal(undoA.rescueEvents.find((e) => e.id === "rsc-a")?.status, "reverted");
    assert.equal(undoA.rescueEvents.find((e) => e.id === "rsc-b")?.status, "reverted");
    assert.deepEqual(undoA.nextCutoff, initialCutoff);

    // Duplicate Undo rejected
    const dupUndo = undoScheduleService({
      history: undoA.history,
      currentSchedule: undoA.schedule,
      inputs: {
        ...startInputs,
        cutoff: undoA.nextCutoff ?? undefined,
        rescueEvents: undoA.rescueEvents,
      },
      expectedVersion: 5,
      previousCutoff: initialCutoff,
    });
    assert.equal(dupUndo.ok, false);
    if (!dupUndo.ok) assert.equal(dupUndo.reason, "stack_empty");

    const inputsAfterUndoA: PlannerInputsPayload = {
      ...startInputs,
      cutoff: undoA.nextCutoff ?? undefined,
      rescueEvents: undoA.rescueEvents,
    };

    // 3. Re-apply A -> A applied, cutoff back to Wed 09:00
    const redoA = redoScheduleService({
      history: undoA.history,
      currentSchedule: undoA.schedule,
      inputs: inputsAfterUndoA,
      expectedVersion: 5,
      previousCutoff: initialCutoff,
    });
    assert.equal(redoA.ok, true);
    if (!redoA.ok) return;
    assert.equal(redoA.schedule.version, 6);
    assert.equal(redoA.rescueEvents.find((e) => e.id === "rsc-a")?.status, "applied");
    assert.equal(redoA.rescueEvents.find((e) => e.id === "rsc-b")?.status, "reverted");
    assert.deepEqual(redoA.nextCutoff, {
      effectiveDate: "2026-10-14",
      effectiveMinute: 540,
    });

    const inputsAfterRedoA: PlannerInputsPayload = {
      ...startInputs,
      cutoff: redoA.nextCutoff ?? undefined,
      rescueEvents: redoA.rescueEvents,
    };

    // 4. Re-apply B -> both applied, cutoff back to Thu 10:00
    const redoB = redoScheduleService({
      history: redoA.history,
      currentSchedule: redoA.schedule,
      inputs: inputsAfterRedoA,
      expectedVersion: 6,
      previousCutoff: initialCutoff,
    });
    assert.equal(redoB.ok, true);
    if (!redoB.ok) return;
    assert.equal(redoB.schedule.version, 7);
    assert.equal(redoB.rescueEvents.find((e) => e.id === "rsc-a")?.status, "applied");
    assert.equal(redoB.rescueEvents.find((e) => e.id === "rsc-b")?.status, "applied");
    assert.deepEqual(redoB.nextCutoff, {
      effectiveDate: "2026-10-15",
      effectiveMinute: 600,
    });

    // Duplicate Re-apply rejected
    const dupRedo = redoScheduleService({
      history: redoB.history,
      currentSchedule: redoB.schedule,
      inputs: {
        ...startInputs,
        cutoff: redoB.nextCutoff ?? undefined,
        rescueEvents: redoB.rescueEvents,
      },
      expectedVersion: 7,
      previousCutoff: initialCutoff,
    });
    assert.equal(dupRedo.ok, false);
    if (!dupRedo.ok) assert.equal(dupRedo.reason, "stack_empty");

    // Persistence simulation: JSON round-trip preserves history, rescue statuses & cutoff
    const serialized = JSON.parse(
      JSON.stringify({
        schedule: redoB.schedule,
        history: redoB.history,
        rescueEvents: redoB.rescueEvents,
        cutoff: redoB.nextCutoff,
      })
    );
    const undoAfterReload = undoScheduleService({
      history: serialized.history,
      currentSchedule: serialized.schedule,
      inputs: {
        ...startInputs,
        cutoff: serialized.cutoff,
        rescueEvents: serialized.rescueEvents,
      },
      expectedVersion: serialized.schedule.version,
      previousCutoff: initialCutoff,
    });
    assert.equal(undoAfterReload.ok, true);
    if (!undoAfterReload.ok) return;
    assert.equal(undoAfterReload.schedule.version, 8);
    assert.deepEqual(undoAfterReload.nextCutoff, {
      effectiveDate: "2026-10-14",
      effectiveMinute: 540,
    });
  });

  it("rejects stale availability, progress, deadline edits, and version conflicts safely", () => {
    const baseInputs = buildBaseInputs();
    const plan = planWeekService({
      ...baseInputs,
      generatedAt: "2026-10-12T06:00:00Z",
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const evt = makeRescueEvent({
      id: "rsc-stale",
      effectiveDate: "2026-10-14",
      effectiveMinute: 480,
      sourceScheduleVersion: 1,
    });
    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs: baseInputs,
      event: evt,
      generatedAt: "2026-10-13T16:00:00Z",
    });
    assert.equal(gen.ok, true);
    if (!gen.ok || !gen.recommendedOptionId) return;

    const app = applyRescueService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs: baseInputs,
      event: gen.event,
      selectedOptionId: gen.recommendedOptionId,
      resolvedAt: "2026-10-13T16:10:00Z",
    });
    assert.equal(app.ok, true);
    if (!app.ok) return;

    const appliedInputs: PlannerInputsPayload = {
      ...baseInputs,
      cutoff: app.appliedCutoff,
      rescueEvents: app.rescueEvents,
    };
    const snapshotBeforeFail = JSON.stringify({
      schedule: app.schedule,
      history: app.history,
      inputs: appliedInputs,
    });

    // Change availability before Undo
    const staleAvail = structuredClone(appliedInputs);
    staleAvail.availability.defaultBreakMinutes = 30;
    const uAvail = undoScheduleService({
      history: app.history,
      currentSchedule: app.schedule,
      inputs: staleAvail,
      expectedVersion: 2,
    });
    assert.equal(uAvail.ok, false);
    if (!uAvail.ok) assert.equal(uAvail.reason, "stale_constraints");

    // Change progress before Undo
    const staleProg = structuredClone(appliedInputs);
    staleProg.progress![0].completedByDate["2026-10-12"].completedMinutes = 90;
    staleProg.progress![0].completedByDate["2026-10-12"].completedUnits = 2;
    staleProg.progress![0].completedMinutes = 90;
    staleProg.progress![0].completedUnits = 2;
    const uProg = undoScheduleService({
      history: app.history,
      currentSchedule: app.schedule,
      inputs: staleProg,
      expectedVersion: 2,
    });
    assert.equal(uProg.ok, false);
    if (!uProg.ok) assert.equal(uProg.reason, "stale_constraints");

    // Version conflict
    const uConflict = undoScheduleService({
      history: app.history,
      currentSchedule: app.schedule,
      inputs: appliedInputs,
      expectedVersion: 99,
    });
    assert.equal(uConflict.ok, false);
    if (!uConflict.ok) assert.equal(uConflict.reason, "version_conflict");

    // Verify zero mutation of caller state after failed operations
    assert.equal(
      JSON.stringify({
        schedule: app.schedule,
        history: app.history,
        inputs: appliedInputs,
      }),
      snapshotBeforeFail
    );

    // Valid Undo, then change deadline before Re-apply
    const undone = undoScheduleService({
      history: app.history,
      currentSchedule: app.schedule,
      inputs: appliedInputs,
      expectedVersion: 2,
    });
    assert.equal(undone.ok, true);
    if (!undone.ok) return;

    const staleDeadline = structuredClone({
      ...baseInputs,
      cutoff: undone.nextCutoff ?? undefined,
      rescueEvents: undone.rescueEvents,
    });
    staleDeadline.activities[0].dueDate = "2026-10-15";
    const redoStale = redoScheduleService({
      history: undone.history,
      currentSchedule: undone.schedule,
      inputs: staleDeadline,
      expectedVersion: 3,
    });
    assert.equal(redoStale.ok, false);
    if (!redoStale.ok) assert.equal(redoStale.reason, "stale_constraints");
  });

  it("rejects Undo and Re-apply on changed commitments, targets, temp blocks, active rescue blockedWindow, and cutoff", () => {
    const baseInputs = buildBaseInputs();
    const plan = planWeekService({
      ...baseInputs,
      generatedAt: "2026-10-12T06:00:00Z",
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const evt = makeRescueEvent({
      id: "rsc-guard",
      effectiveDate: "2026-10-14",
      effectiveMinute: 480,
      sourceScheduleVersion: 1,
      blockedWindow: {
        date: "2026-10-14",
        timeRange: { startMinute: 660, endMinute: 780 },
        reason: "Clinic visit",
      },
    });
    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs: baseInputs,
      event: evt,
      generatedAt: "2026-10-13T16:00:00Z",
    });
    assert.equal(gen.ok, true);
    if (!gen.ok || !gen.recommendedOptionId) return;

    const app = applyRescueService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs: baseInputs,
      event: gen.event,
      selectedOptionId: gen.recommendedOptionId,
      resolvedAt: "2026-10-13T16:10:00Z",
    });
    assert.equal(app.ok, true);
    if (!app.ok) return;

    const appliedInputs: PlannerInputsPayload = {
      ...baseInputs,
      cutoff: app.appliedCutoff,
      rescueEvents: app.rescueEvents,
    };

    // Capture full pre-failure snapshot to confirm zero mutation or partial restore
    const appliedSnapshot = JSON.stringify({
      schedule: app.schedule,
      history: app.history,
      inputs: appliedInputs,
    });

    const undoMutations: [string, (x: PlannerInputsPayload) => void][] = [
      [
        "fixed commitment changed",
        (x) => {
          x.fixedCommitments[0].timeRange.endMinute = 690;
        },
      ],
      [
        "activity target changed",
        (x) => {
          x.activities[0].target.targetValue = 420;
        },
      ],
      [
        "temporary blocked interval added",
        (x) => {
          x.temporaryBlockedIntervals = [
            {
              date: "2026-10-15",
              timeRange: { startMinute: 600, endMinute: 660 },
              active: true,
              reason: "Unexpected errand",
            },
          ];
        },
      ],
      [
        "active Week Rescue blockedWindow changed",
        (x) => {
          x.rescueEvents![0].blockedWindow!.timeRange.endMinute = 840;
        },
      ],
      [
        "effective scheduling cutoff changed",
        (x) => {
          x.cutoff = { effectiveDate: "2026-10-14", effectiveMinute: 540 };
        },
      ],
    ];

    for (const [label, mutate] of undoMutations) {
      const mutatedInputs = structuredClone(appliedInputs);
      mutate(mutatedInputs);
      const mutatedCopyBefore = JSON.stringify(mutatedInputs);

      const res = undoScheduleService({
        history: app.history,
        currentSchedule: app.schedule,
        inputs: mutatedInputs,
        expectedVersion: 2,
      });

      assert.equal(res.ok, false, `Expected Undo rejection for: ${label}`);
      if (!res.ok) {
        assert.equal(
          res.reason,
          "stale_constraints",
          `Expected stale_constraints for: ${label}`
        );
      }
      // No partial schedule, history, or rescue status returned
      assert.equal("schedule" in res, false, `No schedule returned for: ${label}`);
      assert.equal("history" in res, false, `No history returned for: ${label}`);
      assert.equal("rescueEvents" in res, false, `No rescueEvents returned for: ${label}`);
      // Newer inputs and saved history remain completely unchanged
      assert.equal(JSON.stringify(mutatedInputs), mutatedCopyBefore);
      assert.equal(
        JSON.stringify({
          schedule: app.schedule,
          history: app.history,
          inputs: appliedInputs,
        }),
        appliedSnapshot
      );
    }

    // Undo cleanly to test Re-apply stale rejection for the same constraint categories
    const undone = undoScheduleService({
      history: app.history,
      currentSchedule: app.schedule,
      inputs: appliedInputs,
      expectedVersion: 2,
    });
    assert.equal(undone.ok, true);
    if (!undone.ok) return;

    const revertedInputs: PlannerInputsPayload = {
      ...baseInputs,
      cutoff: undone.nextCutoff ?? undefined,
      rescueEvents: undone.rescueEvents,
    };
    const revertedSnapshot = JSON.stringify({
      schedule: undone.schedule,
      history: undone.history,
      inputs: revertedInputs,
    });

    const redoMutations: [string, (x: PlannerInputsPayload) => void][] = [
      [
        "fixed commitment changed",
        (x) => {
          x.fixedCommitments[0].timeRange.endMinute = 690;
        },
      ],
      [
        "activity target changed",
        (x) => {
          x.activities[0].target.targetValue = 420;
        },
      ],
      [
        "temporary blocked interval added",
        (x) => {
          x.temporaryBlockedIntervals = [
            {
              date: "2026-10-15",
              timeRange: { startMinute: 600, endMinute: 660 },
              active: true,
              reason: "Unexpected errand",
            },
          ];
        },
      ],
      [
        "effective scheduling cutoff changed",
        (x) => {
          x.cutoff = { effectiveDate: "2026-10-14", effectiveMinute: 540 };
        },
      ],
    ];

    for (const [label, mutate] of redoMutations) {
      const mutatedInputs = structuredClone(revertedInputs);
      mutate(mutatedInputs);
      const mutatedCopyBefore = JSON.stringify(mutatedInputs);

      const res = redoScheduleService({
        history: undone.history,
        currentSchedule: undone.schedule,
        inputs: mutatedInputs,
        expectedVersion: 3,
      });

      assert.equal(res.ok, false, `Expected Re-apply rejection for: ${label}`);
      if (!res.ok) {
        assert.equal(
          res.reason,
          "stale_constraints",
          `Expected stale_constraints for: ${label}`
        );
      }
      assert.equal("schedule" in res, false, `No schedule returned for: ${label}`);
      assert.equal("history" in res, false, `No history returned for: ${label}`);
      assert.equal(JSON.stringify(mutatedInputs), mutatedCopyBefore);
      assert.equal(
        JSON.stringify({
          schedule: undone.schedule,
          history: undone.history,
          inputs: revertedInputs,
        }),
        revertedSnapshot
      );
    }
  });

  it("handles failed, version-conflicting, and malformed Undo/Re-apply/Apply requests safely", () => {
    const baseInputs = buildBaseInputs();
    const plan = planWeekService({
      ...baseInputs,
      generatedAt: "2026-10-12T06:00:00Z",
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;

    const evt = makeRescueEvent({
      id: "rsc-fail",
      effectiveDate: "2026-10-14",
      effectiveMinute: 480,
      sourceScheduleVersion: 1,
    });
    const gen = generateRescueService({
      currentSchedule: plan.schedule,
      inputs: baseInputs,
      event: evt,
      generatedAt: "2026-10-13T16:00:00Z",
    });
    assert.equal(gen.ok, true);
    if (!gen.ok || !gen.recommendedOptionId) return;

    // Missing option ID leaves baseline state unchanged
    const planSnapshot = JSON.stringify({
      schedule: plan.schedule,
      history: plan.history,
      inputs: baseInputs,
    });
    const badOpt = applyRescueService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs: baseInputs,
      event: gen.event,
      selectedOptionId: "nonexistent-option-id",
    });
    assert.equal(badOpt.ok, false);
    if (!badOpt.ok) assert.equal(badOpt.reason, "option_not_found");
    assert.equal("schedule" in badOpt, false);
    assert.equal(
      JSON.stringify({
        schedule: plan.schedule,
        history: plan.history,
        inputs: baseInputs,
      }),
      planSnapshot
    );

    // Apply validly, then test failed Undo / Re-apply & malformed payloads
    const app = applyRescueService({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs: baseInputs,
      event: gen.event,
      selectedOptionId: gen.recommendedOptionId,
      resolvedAt: "2026-10-13T16:10:00Z",
    });
    assert.equal(app.ok, true);
    if (!app.ok) return;

    const appliedInputs: PlannerInputsPayload = {
      ...baseInputs,
      cutoff: app.appliedCutoff,
      rescueEvents: app.rescueEvents,
    };

    // Malformed / incomplete Undo requests
    const badUndoNull = undoScheduleService(null as never);
    assert.equal(badUndoNull.ok, false);
    assert.equal("schedule" in badUndoNull, false);

    const badUndoEmpty = undoScheduleService({} as never);
    assert.equal(badUndoEmpty.ok, false);
    assert.equal("schedule" in badUndoEmpty, false);

    const badUndoEntry = undoScheduleService({
      history: { ...app.history, undoStack: [null as never] },
      currentSchedule: app.schedule,
      inputs: appliedInputs,
      expectedVersion: 2,
    });
    assert.equal(badUndoEntry.ok, false);
    if (!badUndoEntry.ok) assert.equal(badUndoEntry.reason, "stale_constraints");
    assert.equal("schedule" in badUndoEntry, false);

    // Version conflict on Undo
    const undoConflict = undoScheduleService({
      history: app.history,
      currentSchedule: app.schedule,
      inputs: appliedInputs,
      expectedVersion: 42,
    });
    assert.equal(undoConflict.ok, false);
    if (!undoConflict.ok) assert.equal(undoConflict.reason, "version_conflict");

    // Malformed / incomplete & version-conflicting Re-apply requests
    const badRedoNull = redoScheduleService(null as never);
    assert.equal(badRedoNull.ok, false);
    assert.equal("schedule" in badRedoNull, false);

    const badRedoEmpty = redoScheduleService({} as never);
    assert.equal(badRedoEmpty.ok, false);
    assert.equal("schedule" in badRedoEmpty, false);

    const undone = undoScheduleService({
      history: app.history,
      currentSchedule: app.schedule,
      inputs: appliedInputs,
      expectedVersion: 2,
    });
    assert.equal(undone.ok, true);
    if (!undone.ok) return;

    const redoConflict = redoScheduleService({
      history: undone.history,
      currentSchedule: undone.schedule,
      inputs: {
        ...baseInputs,
        cutoff: undone.nextCutoff ?? undefined,
        rescueEvents: undone.rescueEvents,
      },
      expectedVersion: 99,
    });
    assert.equal(redoConflict.ok, false);
    if (!redoConflict.ok) assert.equal(redoConflict.reason, "version_conflict");
    assert.equal("schedule" in redoConflict, false);

    // Duplicate Undo on empty stack & failed Re-apply leave history intact
    const undoStackSnapshot = JSON.stringify(undone.history);
    const dupUndo = undoScheduleService({
      history: undone.history,
      currentSchedule: undone.schedule,
      inputs: {
        ...baseInputs,
        cutoff: undone.nextCutoff ?? undefined,
        rescueEvents: undone.rescueEvents,
      },
      expectedVersion: 3,
    });
    assert.equal(dupUndo.ok, false);
    if (!dupUndo.ok) assert.equal(dupUndo.reason, "stack_empty");
    assert.equal(JSON.stringify(undone.history), undoStackSnapshot);
  });
});
