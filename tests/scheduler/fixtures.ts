import type {
  Activity,
  ActivityProgress,
  AvailabilitySettings,
  DayOfWeek,
  FixedCommitment,
  IsoDate,
  PriorProgressTotals,
  TimeRange,
  WeekRescueEvent,
} from "../../src/lib/scheduler/types";

export const TEST_WEEK_START: IsoDate = "2026-10-12"; // Monday
export const TEST_UPDATED_AT = "2026-10-12T06:00:00Z";

export function makeAvailability(overrides?: {
  timezone?: string;
  defaultBreakMinutes?: number;
  maxWeeklyActivityMinutes?: number;
  lateEveningStartMinute?: number;
  usableWindowsForDay?: (day: DayOfWeek) => TimeRange[];
  maxActivityMinutesForDay?: (day: DayOfWeek) => number | undefined;
  restDays?: DayOfWeek[];
  protectedBreaks?: AvailabilitySettings["protectedBreaks"];
}): AvailabilitySettings {
  const restSet = new Set<DayOfWeek>(overrides?.restDays ?? [6]);
  return {
    timezone: overrides?.timezone ?? "Asia/Kolkata",
    defaultBreakMinutes: overrides?.defaultBreakMinutes ?? 15,
    maxWeeklyActivityMinutes: overrides?.maxWeeklyActivityMinutes ?? 1800,
    lateEveningStartMinute: overrides?.lateEveningStartMinute ?? 1260, // 21:00
    dailyWindows: ([0, 1, 2, 3, 4, 5, 6] as DayOfWeek[]).map((dayOfWeek) => {
      const cap = overrides?.maxActivityMinutesForDay?.(dayOfWeek);
      return {
        dayOfWeek,
        usableWindows: overrides?.usableWindowsForDay
          ? overrides.usableWindowsForDay(dayOfWeek)
          : dayOfWeek === 6
          ? [{ startMinute: 600, endMinute: 1140 }] // Sun 10:00–19:00
          : [{ startMinute: 480, endMinute: 1260 }], // Mon–Sat 08:00–21:00
        ...(cap !== undefined ? { maxActivityMinutes: cap } : {}),
        isPreferredRestDay: restSet.has(dayOfWeek),
      };
    }),
    protectedBreaks: overrides?.protectedBreaks ?? [
      {
        id: "brk-dinner",
        label: "Dinner & unwind",
        recurrence: {
          pattern: "weekly",
          daysOfWeek: [0, 1, 2, 3, 4, 5],
          startDate: "2026-10-05",
        },
        timeRange: { startMinute: 1170, endMinute: 1230 }, // 19:30–20:30
      },
    ],
    updatedAt: TEST_UPDATED_AT,
  };
}

export function makeCommitment(
  overrides: Partial<FixedCommitment> & Pick<FixedCommitment, "id" | "title">
): FixedCommitment {
  return {
    type: "lecture",
    recurrence: {
      pattern: "weekly",
      daysOfWeek: [0, 2],
      startDate: "2026-10-05",
    },
    timeRange: { startMinute: 540, endMinute: 660 }, // 09:00–11:00
    source: "manual",
    confirmed: true,
    isLocked: true,
    createdAt: TEST_UPDATED_AT,
    updatedAt: TEST_UPDATED_AT,
    ...overrides,
  };
}

export function makeActivity(
  overrides: Partial<Activity> & Pick<Activity, "id" | "title">
): Activity {
  return {
    category: "coursework",
    priority: 2,
    isDeadlineBased: false,
    startDate: TEST_WEEK_START,
    target: {
      mode: "flexible",
      unit: "minutes",
      period: "weekly",
      targetValue: 180,
    },
    preferences: {
      minSessionMinutes: 30,
      maxSessionMinutes: 120,
      canSplit: true,
      preferredTimeOfDay: "any",
      avoidRestDays: false,
    },
    status: "active",
    createdAt: TEST_UPDATED_AT,
    updatedAt: TEST_UPDATED_AT,
    ...overrides,
  };
}

export function makeProgress(
  overrides: Partial<ActivityProgress> & Pick<ActivityProgress, "activityId">
): ActivityProgress {
  const completedByDate = overrides.completedByDate ?? {};
  const sumMins = Object.values(completedByDate).reduce(
    (acc, e) => acc + e.completedMinutes,
    0
  );
  const sumUnits = Object.values(completedByDate).reduce(
    (acc, e) => acc + e.completedUnits,
    0
  );
  return {
    id: `prog-${overrides.activityId}`,
    weekStartDate: TEST_WEEK_START,
    completedByDate,
    completedMinutes: sumMins,
    completedUnits: sumUnits,
    missedMinutes: 0,
    updatedAt: TEST_UPDATED_AT,
    ...overrides,
  };
}

export function makeRescueEvent(
  overrides: Partial<WeekRescueEvent> & Pick<WeekRescueEvent, "id">
): WeekRescueEvent {
  return {
    weekStartDate: TEST_WEEK_START,
    triggerType: "unplanned_commitment",
    triggerSummary: "Unexpected clinic appointment",
    effectiveDate: "2026-10-14",
    effectiveMinute: 480,
    affectedActivityIds: ["act-essay"],
    blockedWindow: {
      date: "2026-10-14",
      timeRange: { startMinute: 660, endMinute: 840 },
      reason: "Clinic visit",
    },
    sourceScheduleVersion: 1,
    options: [],
    status: "pending",
    createdAt: "2026-10-13T16:00:00Z",
    ...overrides,
  };
}

/** Realistic discipline-neutral student week (Economics, Literature, Debate, Fitness, Internship). */
export function makeStudentWeekFixture(): {
  weekStartDate: IsoDate;
  availability: AvailabilitySettings;
  fixedCommitments: FixedCommitment[];
  activities: Activity[];
  progress: ActivityProgress[];
  priorProgressTotals: PriorProgressTotals[];
} {
  return {
    weekStartDate: TEST_WEEK_START,
    availability: makeAvailability(),
    fixedCommitments: [
      makeCommitment({
        id: "fix-econ",
        title: "Macroeconomics Lecture",
        type: "lecture",
        location: "Hall B",
        recurrence: { pattern: "weekly", daysOfWeek: [0, 2], startDate: "2026-08-03" },
        timeRange: { startMinute: 540, endMinute: 660 },
        bufferAfterMinutes: 15,
      }),
      makeCommitment({
        id: "fix-shift",
        title: "Campus Library Shift",
        type: "work_shift",
        recurrence: { pattern: "weekly", daysOfWeek: [1, 3], startDate: "2026-09-01" },
        timeRange: { startMinute: 840, endMinute: 1020 },
      }),
    ],
    activities: [
      makeActivity({
        id: "act-essay",
        title: "Macroeconomics Policy Essay",
        category: "assignment",
        priority: 1,
        isDeadlineBased: true,
        dueDate: "2026-10-16",
        dueMinute: 1080,
        target: { mode: "fixed", unit: "minutes", period: "total", targetValue: 360 },
        preferences: {
          minSessionMinutes: 60,
          maxSessionMinutes: 120,
          canSplit: true,
          preferredTimeOfDay: "afternoon",
          avoidRestDays: true,
        },
      }),
      makeActivity({
        id: "act-reading",
        title: "World Literature Readings",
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
        id: "act-intern",
        title: "Research Internship Application",
        category: "internship",
        priority: 3,
        isDeadlineBased: true,
        dueDate: "2026-10-17",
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
        id: "act-debate",
        title: "Debate Club Prep",
        category: "club",
        priority: 4,
        target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 120 },
        preferences: {
          minSessionMinutes: 30,
          maxSessionMinutes: 60,
          canSplit: true,
          preferredTimeOfDay: "evening",
          avoidRestDays: false,
        },
      }),
      makeActivity({
        id: "act-run",
        title: "Morning Run & Mobility",
        category: "sport",
        priority: 3,
        target: {
          mode: "minimum",
          unit: "minutes",
          period: "weekly",
          targetValue: 120,
          minimumValue: 60,
        },
        preferences: {
          minSessionMinutes: 30,
          maxSessionMinutes: 60,
          canSplit: true,
          preferredTimeOfDay: "morning",
          avoidRestDays: false,
        },
      }),
    ],
    progress: [
      makeProgress({
        activityId: "act-reading",
        completedByDate: {
          "2026-10-12": { completedMinutes: 45, completedUnits: 1 },
        },
      }),
    ],
    priorProgressTotals: [
      {
        activityId: "act-essay",
        priorCompletedMinutes: 60,
        priorCompletedUnits: 0,
      },
    ],
  };
}
