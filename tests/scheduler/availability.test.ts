import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeWeekAvailability,
  expandFixedCommitmentsForWeek,
  getRequiredGapAfterCommitment,
  getRequiredGapBeforeCommitment,
  intersectTimeRanges,
  mergeTimeRanges,
  subtractTimeRanges,
} from "../../src/lib/scheduler/availability";
import {
  TEST_WEEK_START,
  makeAvailability,
  makeCommitment,
  makeRescueEvent,
} from "./fixtures";

describe("availability.ts — interval math and non-stacking gap rules", () => {
  it("merges, intersects, and subtracts intervals cleanly inside [0, 1440]", () => {
    assert.deepEqual(
      mergeTimeRanges([
        { startMinute: 600, endMinute: 700 },
        { startMinute: 700, endMinute: 750 },
        { startMinute: 120, endMinute: 120 },
        { startMinute: -15, endMinute: 30 },
      ]),
      [
        { startMinute: 0, endMinute: 30 },
        { startMinute: 600, endMinute: 750 },
      ]
    );
    assert.deepEqual(
      intersectTimeRanges(
        [{ startMinute: 480, endMinute: 900 }],
        [{ startMinute: 600, endMinute: 1000 }]
      ),
      [{ startMinute: 600, endMinute: 900 }]
    );
    assert.deepEqual(
      subtractTimeRanges(
        [{ startMinute: 480, endMinute: 900 }],
        [
          { startMinute: 600, endMinute: 720 },
          { startMinute: 660, endMinute: 780 },
        ]
      ),
      [
        { startMinute: 480, endMinute: 600 },
        { startMinute: 780, endMinute: 900 },
      ]
    );
  });

  it("applies the non-stacking break rule (max of buffer and defaultBreakMinutes)", () => {
    assert.equal(getRequiredGapBeforeCommitment(10, 15), 15);
    assert.equal(getRequiredGapBeforeCommitment(30, 15), 30);
    assert.equal(getRequiredGapAfterCommitment(undefined, 15), 15);
    assert.equal(getRequiredGapAfterCommitment(20, 15), 20);
  });
});

describe("availability.ts — commitment expansion, breaks, buffers, and overnight rollover", () => {
  it("expands confirmed commitments, excludes unconfirmed drafts, and warns on overlaps", () => {
    const commitments = [
      makeCommitment({
        id: "c1",
        title: "Sociology Seminar",
        recurrence: { pattern: "weekly", daysOfWeek: [0], startDate: "2026-10-05" },
        timeRange: { startMinute: 540, endMinute: 660 },
        bufferBeforeMinutes: 10,
        bufferAfterMinutes: 20,
      }),
      makeCommitment({
        id: "c2",
        title: "Advisor Meeting",
        type: "appointment",
        recurrence: { pattern: "once", startDate: "2026-10-12" },
        timeRange: { startMinute: 600, endMinute: 720 },
      }),
      makeCommitment({
        id: "c-draft",
        title: "Imported Draft Lecture",
        source: "timetable_import",
        confirmed: false,
        recurrence: { pattern: "once", startDate: "2026-10-13" },
        timeRange: { startMinute: 540, endMinute: 660 },
      }),
    ];

    const expanded = expandFixedCommitmentsForWeek(TEST_WEEK_START, commitments);
    assert.equal(expanded.length, 2);
    assert.ok(expanded.every((s) => s.isLocked === true));

    const res = computeWeekAvailability({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [
          {
            id: "brk-lunch",
            label: "Lunch",
            recurrence: { pattern: "weekly", daysOfWeek: [0], startDate: "2026-10-05" },
            timeRange: { startMinute: 700, endMinute: 780 }, // overlaps c2
          },
        ],
      }),
      fixedCommitments: commitments,
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.ok(res.warnings.some((w) => w.code === "UNCONFIRMED_COMMITMENT"));
    assert.ok(res.warnings.some((w) => w.code === "FIXED_COMMITMENT_OVERLAP"));

    // Daily partition sum invariant (no double counting)
    for (const day of res.days) {
      assert.equal(
        day.fixedCommitmentMinutes +
          day.commitmentBufferMinutes +
          day.protectedBreakMinutes +
          day.temporaryBlockedMinutes +
          day.pastCutoffMinutes +
          day.remainingFreeMinutes,
        day.usableMinutes
      );
    }
    assert.equal(
      res.totals.fixedCommitmentMinutes +
        res.totals.commitmentBufferMinutes +
        res.totals.protectedBreakMinutes +
        res.totals.temporaryBlockedMinutes +
        res.totals.pastCutoffMinutes +
        res.totals.remainingFreeMinutes,
      res.totals.totalUsableMinutes
    );
  });

  it("expands linked weekly overnight commitment segments across Sunday-to-Monday rollover", () => {
    const res = computeWeekAvailability({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        usableWindowsForDay: () => [{ startMinute: 0, endMinute: 1440 }],
      }),
      fixedCommitments: [
        makeCommitment({
          id: "n-sun",
          title: "Night Shift",
          type: "work_shift",
          recurrence: { pattern: "weekly", daysOfWeek: [6], startDate: "2026-10-11" },
          timeRange: { startMinute: 1380, endMinute: 1440 },
          bufferAfterMinutes: 30,
          overnightLink: { linkedOccurrenceId: "occ-night", segment: 1 },
        }),
        makeCommitment({
          id: "n-mon",
          title: "Night Shift",
          type: "work_shift",
          recurrence: { pattern: "weekly", daysOfWeek: [0], startDate: "2026-10-12" },
          timeRange: { startMinute: 0, endMinute: 120 },
          bufferBeforeMinutes: 30,
          overnightLink: { linkedOccurrenceId: "occ-night", segment: 2 },
        }),
      ],
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    const monNight = res.days[0].lockedSessions.filter(
      (s) => s.sourceType === "fixed_commitment" && s.linkedOccurrenceId === "occ-night"
    );
    const sunNight = res.days[6].lockedSessions.filter(
      (s) => s.sourceType === "fixed_commitment" && s.linkedOccurrenceId === "occ-night"
    );
    assert.equal(monNight.length, 1);
    assert.deepEqual(monNight[0].timeRange, { startMinute: 0, endMinute: 120 });
    assert.equal(sunNight.length, 1);
    assert.deepEqual(sunNight[0].timeRange, { startMinute: 1380, endMinute: 1440 });
  });
});

describe("availability.ts — rescue lifecycle, temporary blocks, cutoffs, and rest days", () => {
  it("handles active/pending/reverted/dismissed rescue events and ignores reason text", () => {
    const applied = makeRescueEvent({
      id: "r-app",
      status: "applied",
      blockedWindow: {
        date: "2026-10-14",
        timeRange: { startMinute: 600, endMinute: 660 },
        reason: "Dentist",
      },
    });
    const reverted = makeRescueEvent({
      id: "r-rev",
      status: "reverted",
      blockedWindow: {
        date: "2026-10-14",
        timeRange: { startMinute: 700, endMinute: 760 },
        reason: "Ignored reverted",
      },
    });
    const dismissed = makeRescueEvent({
      id: "r-dis",
      status: "dismissed",
      blockedWindow: {
        date: "2026-10-14",
        timeRange: { startMinute: 800, endMinute: 860 },
        reason: "Ignored dismissed",
      },
    });
    const pending = makeRescueEvent({
      id: "r-pen",
      status: "pending",
      blockedWindow: {
        date: "2026-10-14",
        timeRange: { startMinute: 900, endMinute: 960 },
        reason: "Preview only",
      },
    });

    const baseRes = computeWeekAvailability({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({ protectedBreaks: [] }),
      fixedCommitments: [],
      rescueEvents: [applied, reverted, dismissed, pending],
    });
    assert.equal(baseRes.ok, true);
    if (!baseRes.ok) return;
    assert.equal(baseRes.days[2].temporaryBlockedMinutes, 60); // only applied

    // Passing dismissed event as activeRescueEventId must NOT activate it
    const disAttempt = computeWeekAvailability({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({ protectedBreaks: [] }),
      fixedCommitments: [],
      rescueEvents: [dismissed],
      activeRescueEventId: "r-dis",
    });
    assert.equal(disAttempt.ok, true);
    if (!disAttempt.ok) return;
    assert.equal(disAttempt.days[2].temporaryBlockedMinutes, 0);

    // Passing pending event as activeRescueEventId activates it
    const penPreview = computeWeekAvailability({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({ protectedBreaks: [] }),
      fixedCommitments: [],
      rescueEvents: [pending],
      activeRescueEventId: "r-pen",
    });
    assert.equal(penPreview.ok, true);
    if (!penPreview.ok) return;
    assert.equal(penPreview.days[2].temporaryBlockedMinutes, 60);

    // Changing reason text produces identical freeSlots
    const diffReason = computeWeekAvailability({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({ protectedBreaks: [] }),
      fixedCommitments: [],
      rescueEvents: [
        { ...applied, blockedWindow: { ...applied.blockedWindow!, reason: "Different reason" } },
      ],
    });
    assert.equal(diffReason.ok, true);
    if (!diffReason.ok) return;
    assert.deepEqual(diffReason.freeSlots, baseRes.freeSlots);
  });

  it("respects active/inactive temporary blocks, scheduling cutoff, empty days, and rest days", () => {
    const res = computeWeekAvailability({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        usableWindowsForDay: (d) =>
          d === 6 ? [] : [{ startMinute: 480, endMinute: 900 }],
        restDays: [6],
      }),
      fixedCommitments: [],
      cutoff: { effectiveDate: "2026-10-13", effectiveMinute: 600 },
      temporaryBlockedIntervals: [
        {
          date: "2026-10-15",
          timeRange: { startMinute: 600, endMinute: 660 },
          active: true,
        },
        {
          date: "2026-10-15",
          timeRange: { startMinute: 700, endMinute: 760 },
          active: false,
        },
      ],
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.days[0].remainingFreeMinutes, 0); // before cutoff
    assert.equal(res.days[0].cutoffApplied, true);
    assert.equal(res.days[1].freeSlots[0].timeRange.startMinute, 600);
    assert.equal(res.days[3].temporaryBlockedMinutes, 60); // inactive ignored
    assert.equal(res.days[6].isRestDay, true);
    assert.equal(res.days[6].remainingFreeMinutes, 0);

    // Rejects invalid rescue status / non-string reason
    const badStatus = computeWeekAvailability({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability(),
      fixedCommitments: [],
      rescueEvents: [{ ...makeRescueEvent({ id: "bad" }), status: "unknown" as never }],
    });
    assert.equal(badStatus.ok, false);
  });

  it("clamps commitment buffers to [0, 1440] and passes through day.maxActivityMinutes", () => {
    const res = computeWeekAvailability({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability({
        protectedBreaks: [],
        usableWindowsForDay: () => [{ startMinute: 0, endMinute: 1440 }],
        maxActivityMinutesForDay: (d) => (d === 0 ? 180 : undefined),
      }),
      fixedCommitments: [
        makeCommitment({
          id: "early-buf",
          title: "Early Shift",
          type: "work_shift",
          recurrence: { pattern: "once", startDate: "2026-10-12" },
          timeRange: { startMinute: 15, endMinute: 60 },
          bufferBeforeMinutes: 45, // 15 - 45 clamps to 0
        }),
        makeCommitment({
          id: "late-buf",
          title: "Late Shift",
          type: "work_shift",
          recurrence: { pattern: "once", startDate: "2026-10-12" },
          timeRange: { startMinute: 1380, endMinute: 1430 },
          bufferAfterMinutes: 45, // 1430 + 45 clamps to 1440
        }),
      ],
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    const mon = res.days[0];
    assert.equal(mon.maxActivityMinutes, 180);
    assert.equal(res.days[1].maxActivityMinutes, undefined);
    // Clamped blocked intervals must never go below 0 or above 1440
    assert.equal(mon.blockedIntervals[0].startMinute, 0);
    assert.equal(mon.blockedIntervals[mon.blockedIntervals.length - 1].endMinute, 1440);
    // Exact buffer minutes: 15m before early + 10m after late = 25m
    assert.equal(mon.commitmentBufferMinutes, 25);
  });
});
