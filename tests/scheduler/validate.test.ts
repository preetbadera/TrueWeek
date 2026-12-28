import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addDaysToIsoDate,
  getDayOfWeek,
  isValidIsoDate,
  isValidTimeZone,
  validateActivity,
  validateActivityProgress,
  validateAvailabilitySettings,
  validateFixedCommitments,
  validateRecurrenceRule,
  validateSchedulerInput,
  validateTimeRange,
} from "../../src/lib/scheduler/validate";
import type { Activity, FixedCommitment } from "../../src/lib/scheduler/types";
import {
  TEST_WEEK_START,
  makeActivity,
  makeAvailability,
  makeCommitment,
  makeProgress,
} from "./fixtures";

describe("validate.ts — date, timezone, and time-range helpers", () => {
  it("validates strict calendar dates including years 0001–0099 without Date.UTC quirk", () => {
    assert.equal(isValidIsoDate("2026-10-12"), true);
    assert.equal(isValidIsoDate("0042-05-10"), true);
    assert.equal(isValidIsoDate("0004-02-29"), true); // leap year 4
    assert.equal(isValidIsoDate("0003-02-29"), false);
    assert.equal(isValidIsoDate("0000-01-01"), false);
    assert.equal(isValidIsoDate("2026-02-30"), false);
    assert.equal(isValidIsoDate("2026-13-01"), false);
    assert.equal(isValidIsoDate("2026-00-10"), false);
    assert.equal(isValidIsoDate("2026/10/12"), false);

    assert.equal(addDaysToIsoDate("0099-12-31", 1), "0100-01-01");
    assert.equal(getDayOfWeek("0001-01-01"), 0); // Monday in proleptic Gregorian
    assert.equal(getDayOfWeek(TEST_WEEK_START), 0);
    assert.equal(getDayOfWeek("2026-10-18"), 6); // Sunday
  });

  it("validates IANA timezones", () => {
    assert.equal(isValidTimeZone("Asia/Kolkata"), true);
    assert.equal(isValidTimeZone("UTC"), true);
    assert.equal(isValidTimeZone("America/New_York"), true);
    assert.equal(isValidTimeZone("Mars/Olympus_Mons"), false);
    assert.equal(isValidTimeZone(""), false);
  });

  it("rejects zero, negative, non-integer, and out-of-bounds time ranges", () => {
    assert.equal(validateTimeRange({ startMinute: 540, endMinute: 660 }).valid, true);
    assert.equal(validateTimeRange({ startMinute: 660, endMinute: 660 }).valid, false);
    assert.equal(validateTimeRange({ startMinute: 700, endMinute: 600 }).valid, false);
    assert.equal(validateTimeRange({ startMinute: -1, endMinute: 60 }).valid, false);
    assert.equal(validateTimeRange({ startMinute: 0, endMinute: 1441 }).valid, false);
    assert.equal(validateTimeRange({ startMinute: 9.5, endMinute: 60 }).valid, false);
  });
});

describe("validate.ts — recurrence and overnight commitments", () => {
  it("validates once and weekly recurrence rules and catches missing/duplicate weekdays", () => {
    assert.equal(
      validateRecurrenceRule({
        pattern: "weekly",
        daysOfWeek: [0, 2, 4],
        startDate: "2026-10-05",
      }).valid,
      true
    );

    const dup = validateRecurrenceRule({
      pattern: "weekly",
      daysOfWeek: [0, 0, 2],
      startDate: "2026-10-05",
    });
    assert.equal(dup.valid, false);
    assert.ok(dup.errors.some((e) => e.code === "DUPLICATE_WEEKDAY"));

    const empty = validateRecurrenceRule({
      pattern: "weekly",
      daysOfWeek: [],
      startDate: "2026-10-05",
    });
    assert.equal(empty.valid, false);
    assert.ok(empty.errors.some((e) => e.code === "MISSING_WEEKDAYS"));

    const badOrder = validateRecurrenceRule({
      pattern: "weekly",
      daysOfWeek: [1],
      startDate: "2026-10-12",
      endDate: "2026-10-05",
    });
    assert.equal(badOrder.valid, false);
    assert.ok(badOrder.errors.some((e) => e.code === "INVALID_DATE_ORDER"));

    const excludedOnly = validateRecurrenceRule({
      pattern: "once",
      startDate: "2026-10-12",
      excludedDates: ["2026-10-12"],
    });
    assert.equal(excludedOnly.valid, true);
    assert.ok(excludedOnly.warnings.some((w) => w.code === "EMPTY_RECURRENCE_WINDOW"));
  });

  it("validates weekly overnight commitments across Sunday-to-Monday rollover", () => {
    const validPair: FixedCommitment[] = [
      makeCommitment({
        id: "night-1",
        title: "Library Overnight Desk",
        type: "work_shift",
        recurrence: {
          pattern: "weekly",
          daysOfWeek: [6], // Sunday
          startDate: "2026-10-18",
          endDate: "2026-11-15",
          excludedDates: ["2026-10-25"],
        },
        timeRange: { startMinute: 1320, endMinute: 1440 },
        overnightLink: { linkedOccurrenceId: "occ-1", segment: 1 },
      }),
      makeCommitment({
        id: "night-2",
        title: "Library Overnight Desk",
        type: "work_shift",
        recurrence: {
          pattern: "weekly",
          daysOfWeek: [0], // Monday rollover: (6 + 1) % 7 === 0
          startDate: "2026-10-19",
          endDate: "2026-11-16",
          excludedDates: ["2026-10-26"],
        },
        timeRange: { startMinute: 0, endMinute: 120 },
        overnightLink: { linkedOccurrenceId: "occ-1", segment: 2 },
      }),
    ];
    assert.equal(validateFixedCommitments(validPair).valid, true);

    const badWeekday: FixedCommitment[] = [
      validPair[0],
      {
        ...validPair[1],
        recurrence: {
          pattern: "weekly",
          daysOfWeek: [1], // Tuesday instead of Monday
          startDate: "2026-10-19",
          endDate: "2026-11-16",
          excludedDates: ["2026-10-26"],
        },
      },
    ];
    const badRes = validateFixedCommitments(badWeekday);
    assert.equal(badRes.valid, false);
    assert.ok(badRes.errors.some((e) => e.code === "MISMATCHED_OVERNIGHT_WEEKDAYS"));

    const badExcluded: FixedCommitment[] = [
      validPair[0],
      {
        ...validPair[1],
        recurrence: {
          pattern: "weekly",
          daysOfWeek: [0],
          startDate: "2026-10-19",
          endDate: "2026-11-16",
          excludedDates: ["2026-10-27"], // should be 2026-10-26
        },
      },
    ];
    assert.ok(
      validateFixedCommitments(badExcluded).errors.some(
        (e) => e.code === "MISMATCHED_OVERNIGHT_EXCLUDED_DATES"
      )
    );

    // Overnight endDate mismatch
    const badEndDate: FixedCommitment[] = [
      validPair[0],
      {
        ...validPair[1],
        recurrence: {
          pattern: "weekly",
          daysOfWeek: [0],
          startDate: "2026-10-19",
          endDate: "2026-11-17", // should be 2026-11-16
          excludedDates: ["2026-10-26"],
        },
      },
    ];
    assert.ok(
      validateFixedCommitments(badEndDate).errors.some(
        (e) => e.code === "MISMATCHED_OVERNIGHT_END_DATE"
      )
    );

    // Missing overnight segment
    const missingSeg = validateFixedCommitments([validPair[0]]);
    assert.ok(missingSeg.errors.some((e) => e.code === "INCOMPLETE_OVERNIGHT_PAIR"));

    // Incorrect midnight boundaries
    const badBoundaries = validateFixedCommitments([
      { ...validPair[0], timeRange: { startMinute: 1320, endMinute: 1410 } },
      { ...validPair[1], timeRange: { startMinute: 30, endMinute: 120 } },
    ]);
    assert.equal(
      badBoundaries.errors.filter((e) => e.code === "INVALID_OVERNIGHT_BOUNDARY").length,
      2
    );

    // Mismatched confirmation state
    const badConfirmed = validateFixedCommitments([
      validPair[0],
      { ...validPair[1], confirmed: false },
    ]);
    assert.ok(
      badConfirmed.errors.some((e) => e.code === "MISMATCHED_OVERNIGHT_CONFIRMATION")
    );
  });

  it("handles malformed overnight weekly recurrence without throwing", () => {
    const malformed = [
      {
        id: "m1",
        title: "Shift",
        type: "work_shift",
        recurrence: { pattern: "weekly", startDate: "2026-10-18", daysOfWeek: "invalid" },
        timeRange: { startMinute: 1320, endMinute: 1440 },
        overnightLink: { linkedOccurrenceId: "occ-bad", segment: 1 },
        source: "manual",
        confirmed: true,
        isLocked: true,
        createdAt: "",
        updatedAt: "",
      },
      {
        id: "m2",
        title: "Shift",
        type: "work_shift",
        recurrence: { pattern: "weekly", startDate: "2026-10-19", daysOfWeek: [0] },
        timeRange: { startMinute: 0, endMinute: 120 },
        overnightLink: { linkedOccurrenceId: "occ-bad", segment: 2 },
        source: "manual",
        confirmed: true,
        isLocked: true,
        createdAt: "",
        updatedAt: "",
      },
    ] as unknown as FixedCommitment[];

    const res = validateFixedCommitments(malformed);
    assert.equal(res.valid, false);
    assert.ok(res.errors.length >= 1);
  });
});

describe("validate.ts — availability, activities, progress, and malformed inputs", () => {
  it("detects missing/duplicate weekdays and overlapping usableWindows", () => {
    const avail = makeAvailability();
    const missing = { ...avail, dailyWindows: avail.dailyWindows.slice(0, 6) };
    assert.ok(
      validateAvailabilitySettings(missing).errors.some((e) => e.code === "MISSING_WEEKDAY")
    );

    const overlapping = makeAvailability({
      usableWindowsForDay: (d) =>
        d === 0
          ? [
              { startMinute: 480, endMinute: 720 },
              { startMinute: 660, endMinute: 900 },
            ]
          : [{ startMinute: 480, endMinute: 900 }],
    });
    assert.ok(
      validateAvailabilitySettings(overlapping).errors.some(
        (e) => e.code === "OVERLAPPING_USABLE_WINDOWS"
      )
    );
  });

  it("allows fractional count targets/progress while requiring integer minutes", () => {
    const fracCount = makeActivity({
      id: "act-frac",
      title: "Book Chapters",
      target: {
        mode: "minimum",
        unit: "count",
        period: "weekly",
        targetValue: 3.5,
        minimumValue: 1.5,
        estimatedMinutesPerUnit: 40,
      },
    });
    assert.equal(validateActivity(fracCount).valid, true);

    const fracMinutes = makeActivity({
      id: "act-bad-min",
      title: "Essay",
      target: {
        mode: "fixed",
        unit: "minutes",
        period: "weekly",
        targetValue: 90.5,
      },
    });
    assert.equal(validateActivity(fracMinutes).valid, false);

    const badSession = makeActivity({
      id: "act-bad-sess",
      title: "Lab Report",
      preferences: {
        minSessionMinutes: 90,
        maxSessionMinutes: 60,
        canSplit: true,
        preferredTimeOfDay: "any",
        avoidRestDays: false,
      },
    });
    assert.ok(
      validateActivity(badSession).errors.some((e) => e.code === "INVALID_SESSION_RANGE")
    );

    // Missing dueDate on deadline-based activity
    const missingDue = makeActivity({
      id: "act-no-due",
      title: "Research Paper",
      isDeadlineBased: true,
    });
    assert.ok(
      validateActivity(missingDue).errors.some((e) => e.code === "MISSING_DUE_DATE")
    );

    // dueDate earlier than startDate
    const earlyDue = makeActivity({
      id: "act-early-due",
      title: "Seminar Slides",
      startDate: "2026-10-15",
      dueDate: "2026-10-12",
    });
    assert.ok(
      validateActivity(earlyDue).errors.some((e) => e.code === "INVALID_DATE_ORDER")
    );

    // minimumValue greater than targetValue
    const badMin = makeActivity({
      id: "act-bad-min-val",
      title: "Reading Notes",
      target: {
        mode: "minimum",
        unit: "minutes",
        period: "weekly",
        targetValue: 60,
        minimumValue: 120,
      },
    });
    assert.ok(
      validateActivity(badMin).errors.some((e) => e.code === "INVALID_MINIMUM_VALUE")
    );

    // Invalid estimatedMinutesPerUnit (< 5)
    const badEst = makeActivity({
      id: "act-bad-est",
      title: "Flashcard Review",
      target: {
        mode: "flexible",
        unit: "count",
        period: "daily",
        targetValue: 10,
        estimatedMinutesPerUnit: 2,
      },
    });
    assert.ok(
      validateActivity(badEst).errors.some((e) => e.code === "INVALID_MINUTES_PER_UNIT")
    );
  });

  it("validates progress totals, units, and week boundaries", () => {
    const minuteAct = makeActivity({
      id: "act-m",
      title: "Exam Revision",
      target: { mode: "fixed", unit: "minutes", period: "weekly", targetValue: 180 },
    });
    const map = new Map<string, Activity>([[minuteAct.id, minuteAct]]);

    const unitMismatch = makeProgress({
      activityId: "act-m",
      completedByDate: { "2026-10-12": { completedMinutes: 30, completedUnits: 1 } },
    });
    assert.ok(
      validateActivityProgress(unitMismatch, map).errors.some(
        (e) => e.code === "INCONSISTENT_PROGRESS_UNIT"
      )
    );

    const outOfWeek = makeProgress({
      activityId: "act-m",
      completedByDate: { "2026-10-20": { completedMinutes: 30, completedUnits: 0 } },
    });
    assert.ok(
      validateActivityProgress(outOfWeek, map).errors.some(
        (e) => e.code === "PROGRESS_DATE_OUT_OF_WEEK"
      )
    );

    const badTotal = {
      ...makeProgress({
        activityId: "act-m",
        completedByDate: { "2026-10-12": { completedMinutes: 30, completedUnits: 0 } },
      }),
      completedMinutes: 60,
    };
    assert.ok(
      validateActivityProgress(badTotal, map).errors.some(
        (e) => e.code === "INCONSISTENT_PROGRESS_TOTAL"
      )
    );

    const negMissed = {
      ...makeProgress({
        activityId: "act-m",
        completedByDate: { "2026-10-12": { completedMinutes: 30, completedUnits: 0 } },
      }),
      missedMinutes: -15,
    };
    const negMissedRes = validateActivityProgress(negMissed, map);
    assert.equal(negMissedRes.valid, false);
    assert.ok(
      negMissedRes.errors.some(
        (e) => e.code === "INVALID_PROGRESS" && e.field.endsWith(".missedMinutes")
      )
    );

    const p1 = makeProgress({
      activityId: "act-m",
      completedByDate: { "2026-10-12": { completedMinutes: 30, completedUnits: 0 } },
    });
    const p2 = { ...p1, id: "prog-act-m-dup" };
    const dupRes = validateSchedulerInput({
      weekStartDate: TEST_WEEK_START,
      availability: makeAvailability(),
      fixedCommitments: [],
      activities: [minuteAct],
      progress: [p1, p2],
    });
    assert.equal(dupRes.valid, false);
    assert.ok(dupRes.errors.some((e) => e.code === "DUPLICATE_PROGRESS_RECORD"));
  });

  it("returns structured errors without throwing on null or malformed collections", () => {
    const nullRes = validateSchedulerInput(null as never);
    assert.equal(nullRes.valid, false);
    assert.ok(nullRes.errors.length > 0);

    const badCollections = validateSchedulerInput({
      weekStartDate: TEST_WEEK_START,
      availability: { timezone: "UTC", dailyWindows: "nope", protectedBreaks: null },
      fixedCommitments: "nope",
      activities: 42,
      progress: "bad",
    } as never);
    assert.equal(badCollections.valid, false);
    assert.ok(badCollections.errors.length >= 4);
  });
});
