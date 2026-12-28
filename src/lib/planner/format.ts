/**
 * TrueWeek Planner — Pure Browser-Safe Formatting & Preset Helpers
 *
 * Uses zero Node.js APIs and imports only types from `src/lib/scheduler/types.ts`.
 * Discipline-neutral metadata and sample week preset covering students across
 * all academic disciplines.
 */

import type {
  ActivityCategory,
  DayOfWeek,
  FixedCommitmentType,
  IsoDate,
  MinuteOfDay,
} from "../scheduler/types";
import type { PlannerWorkspaceState } from "./types";

export interface CategoryMeta {
  label: string;
  shortLabel: string;
  description: string;
  cardClass: string;
  badgeClass: string;
  dotClass: string;
  textClass: string;
}

export interface CommitmentTypeMeta {
  label: string;
  shortLabel: string;
  description: string;
  cardClass: string;
  badgeClass: string;
}

export const CATEGORY_META: Record<ActivityCategory, CategoryMeta> = {
  coursework: {
    label: "Coursework",
    shortLabel: "Coursework",
    description: "Readings, revision, and exam prep across any subject.",
    cardClass: "bg-amber-50 border-amber-200 text-amber-950",
    badgeClass: "bg-amber-100/80 text-amber-900 border-amber-200",
    dotClass: "bg-amber-500",
    textClass: "text-amber-700",
  },
  assignment: {
    label: "Assignment",
    shortLabel: "Assignment",
    description: "Essays, lab reports, problem sets, and presentations.",
    cardClass: "bg-orange-50 border-orange-200 text-orange-950",
    badgeClass: "bg-orange-100/80 text-orange-900 border-orange-200",
    dotClass: "bg-orange-500",
    textClass: "text-orange-700",
  },
  project: {
    label: "Project",
    shortLabel: "Project",
    description: "Group projects, capstones, theses, and creative portfolios.",
    cardClass: "bg-rose-50 border-rose-200 text-rose-950",
    badgeClass: "bg-rose-100/80 text-rose-900 border-rose-200",
    dotClass: "bg-rose-500",
    textClass: "text-rose-700",
  },
  internship: {
    label: "Internship",
    shortLabel: "Internship",
    description: "Applications, interview prep, and part-time tasks.",
    cardClass: "bg-teal-50 border-teal-200 text-teal-950",
    badgeClass: "bg-teal-100/80 text-teal-900 border-teal-200",
    dotClass: "bg-teal-600",
    textClass: "text-teal-700",
  },
  club: {
    label: "Club & Society",
    shortLabel: "Club",
    description: "Debate, theater, volunteering, and student societies.",
    cardClass: "bg-indigo-50 border-indigo-200 text-indigo-950",
    badgeClass: "bg-indigo-100/80 text-indigo-900 border-indigo-200",
    dotClass: "bg-indigo-500",
    textClass: "text-indigo-700",
  },
  sport: {
    label: "Sport & Fitness",
    shortLabel: "Fitness",
    description: "Practice, gym, running, and intramural sessions.",
    cardClass: "bg-emerald-50 border-emerald-200 text-emerald-950",
    badgeClass: "bg-emerald-100/80 text-emerald-900 border-emerald-200",
    dotClass: "bg-emerald-600",
    textClass: "text-emerald-700",
  },
  hobby: {
    label: "Hobby",
    shortLabel: "Hobby",
    description: "Music, art, reading for fun, and creative downtime.",
    cardClass: "bg-sky-50 border-sky-200 text-sky-950",
    badgeClass: "bg-sky-100/80 text-sky-900 border-sky-200",
    dotClass: "bg-sky-500",
    textClass: "text-sky-700",
  },
  personal: {
    label: "Personal",
    shortLabel: "Personal",
    description: "Errands, wellness, journaling, and rest routines.",
    cardClass: "bg-lime-50 border-lime-200 text-lime-950",
    badgeClass: "bg-lime-100/80 text-lime-900 border-lime-200",
    dotClass: "bg-lime-600",
    textClass: "text-lime-700",
  },
  other: {
    label: "Other",
    shortLabel: "Other",
    description: "Anything else that deserves honest room in your week.",
    cardClass: "bg-stone-100 border-stone-300 text-stone-900",
    badgeClass: "bg-stone-200/80 text-stone-800 border-stone-300",
    dotClass: "bg-stone-500",
    textClass: "text-stone-700",
  },
};

export const COMMITMENT_TYPE_META: Record<FixedCommitmentType, CommitmentTypeMeta> = {
  lecture: {
    label: "Lecture",
    shortLabel: "Lecture",
    description: "Scheduled class or core lecture.",
    cardClass: "bg-slate-100 border-slate-300 text-slate-900",
    badgeClass: "bg-slate-200/80 text-slate-800 border-slate-300",
  },
  lab: {
    label: "Lab / Studio",
    shortLabel: "Lab",
    description: "Hands-on lab, studio block, or clinical practical.",
    cardClass: "bg-slate-100 border-slate-300 text-slate-900",
    badgeClass: "bg-slate-200/80 text-slate-800 border-slate-300",
  },
  seminar: {
    label: "Seminar / Tutorial",
    shortLabel: "Seminar",
    description: "Discussion seminar, workshop, or recitation.",
    cardClass: "bg-slate-100 border-slate-300 text-slate-900",
    badgeClass: "bg-slate-200/80 text-slate-800 border-slate-300",
  },
  exam: {
    label: "Exam / Assessment",
    shortLabel: "Exam",
    description: "Fixed exam, viva, or graded presentation slot.",
    cardClass: "bg-slate-200 border-slate-400 text-slate-950",
    badgeClass: "bg-slate-300/80 text-slate-900 border-slate-400",
  },
  work_shift: {
    label: "Work Shift",
    shortLabel: "Shift",
    description: "Paid campus job, TA shift, or scheduled work hours.",
    cardClass: "bg-slate-100 border-slate-300 text-slate-900",
    badgeClass: "bg-slate-200/80 text-slate-800 border-slate-300",
  },
  appointment: {
    label: "Appointment",
    shortLabel: "Appt",
    description: "Medical visit, advisor meeting, or fixed errand.",
    cardClass: "bg-slate-100 border-slate-300 text-slate-900",
    badgeClass: "bg-slate-200/80 text-slate-800 border-slate-300",
  },
  commute: {
    label: "Commute",
    shortLabel: "Commute",
    description: "Regular transit time between campus, home, or work.",
    cardClass: "bg-slate-100 border-slate-300 text-slate-800",
    badgeClass: "bg-slate-200/80 text-slate-700 border-slate-300",
  },
  other: {
    label: "Other Fixed Block",
    shortLabel: "Fixed",
    description: "Any other commitment that must not move automatically.",
    cardClass: "bg-slate-100 border-slate-300 text-slate-900",
    badgeClass: "bg-slate-200/80 text-slate-800 border-slate-300",
  },
};

/**
 * Formats an integer `MinuteOfDay` (0..1440) as a readable label (`"9:00 AM"`,
 * `"2:30 PM"`, or `"09:00"` / `"24:00"` in `"24h"` mode).
 */
export function minutesToTimeLabel(
  minute: MinuteOfDay,
  mode: "12h" | "24h" = "12h"
): string {
  if (!Number.isFinite(minute)) return "--:--";
  const clamped = Math.max(0, Math.min(1440, Math.round(minute)));

  if (mode === "24h") {
    const h = Math.floor(clamped / 60);
    const m = clamped % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  if (clamped === 1440) return "12:00 AM";
  const hours24 = Math.floor(clamped / 60);
  const mins = clamped % 60;
  const period = hours24 >= 12 ? "PM" : "AM";
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return mins === 0
    ? `${hours12}:00 ${period}`
    : `${hours12}:${String(mins).padStart(2, "0")} ${period}`;
}

const TIME_INPUT_RE = /^(\d{1,2}):(\d{2})$/;

/**
 * Parses an `<input type="time">` string (`"HH:MM"`) into integer `MinuteOfDay`
 * (`0..1440`). Accepts `"24:00"` as `1440`. Returns `null` if invalid.
 */
export function timeInputToMinutes(value: string): MinuteOfDay | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const match = TIME_INPUT_RE.exec(trimmed);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (minutes < 0 || minutes > 59) return null;
  if (hours === 24 && minutes === 0) return 1440;
  if (hours < 0 || hours > 23) return null;
  return hours * 60 + minutes;
}

/**
 * Formats a minute duration cleanly (e.g. `45` -> `"45m"`, `60` -> `"1h"`,
 * `90` -> `"1h 30m"`, `-30` -> `"-30m"`).
 */
export function formatDuration(minutes: number): string {
  if (!Number.isFinite(minutes)) return "0m";
  const rounded = Math.round(minutes);
  if (rounded === 0) return "0m";
  const sign = rounded < 0 ? "-" : "";
  const abs = Math.abs(rounded);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  if (hours === 0) return `${sign}${mins}m`;
  if (mins === 0) return `${sign}${hours}h`;
  return `${sign}${hours}h ${mins}m`;
}

/** Returns the local Monday (`YYYY-MM-DD`) for the given date (defaults to today). */
export function getCurrentMondayIso(referenceDate: Date = new Date()): IsoDate {
  const local = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate()
  );
  const jsDay = local.getDay(); // 0 = Sun, 1 = Mon .. 6 = Sat
  const daysSinceMonday = (jsDay + 6) % 7;
  local.setDate(local.getDate() - daysSinceMonday);
  const year = String(local.getFullYear()).padStart(4, "0");
  const month = String(local.getMonth() + 1).padStart(2, "0");
  const day = String(local.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addLocalIsoDays(isoDate: IsoDate, days: number): IsoDate {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d + days);
  dt.setUTCHours(0, 0, 0, 0);
  return `${String(dt.getUTCFullYear()).padStart(4, "0")}-${String(
    dt.getUTCMonth() + 1
  ).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Returns a clean, discipline-neutral starter workspace for first-time setup.
 * Provides realistic default availability (08:00–21:00 Mon–Sat, Sunday rest-first)
 * with empty commitments and activities so students can configure only what they need.
 */
export function createStarterWorkspace(
  weekStartDate: IsoDate = getCurrentMondayIso(),
  timezone = "UTC"
): PlannerWorkspaceState {
  const safeTimezone = timezone.trim().length > 0 ? timezone.trim() : "UTC";
  const timestamp = `${weekStartDate}T08:00:00.000Z`;

  return {
    schemaVersion: 1,
    weekStartDate,
    availability: {
      timezone: safeTimezone,
      dailyWindows: ([0, 1, 2, 3, 4, 5, 6] as DayOfWeek[]).map((dayOfWeek) => ({
        dayOfWeek,
        usableWindows:
          dayOfWeek === 6
            ? [{ startMinute: 600, endMinute: 1080 }]
            : [{ startMinute: 480, endMinute: 1260 }],
        isPreferredRestDay: dayOfWeek === 6,
      })),
      defaultBreakMinutes: 15,
      maxWeeklyActivityMinutes: 2400,
      lateEveningStartMinute: 1260,
      protectedBreaks: [],
      updatedAt: timestamp,
    },
    fixedCommitments: [],
    activities: [],
    progress: [],
    priorProgressTotals: [],
    temporaryBlockedIntervals: [],
    rescueEvents: [],
    schedule: null,
    history: null,
    needsRecalculation: true,
  };
}

/**
 * Creates a discipline-neutral sample student week (Economics, Media Theory,
 * Debate Society, Research Internship, Library Shift, Fitness) anchored to a
 * Monday `weekStartDate`.
 */
export function createSampleWeekWorkspace(
  weekStartDate: IsoDate = "2026-10-12",
  timezone = "Asia/Kolkata"
): PlannerWorkspaceState {
  const timestamp = `${weekStartDate}T06:00:00Z`;
  const wednesday = addLocalIsoDays(weekStartDate, 2);
  const friday = addLocalIsoDays(weekStartDate, 4);
  const saturday = addLocalIsoDays(weekStartDate, 5);
  const priorMonday = addLocalIsoDays(weekStartDate, -7);

  return {
    schemaVersion: 1,
    weekStartDate,
    availability: {
      timezone,
      defaultBreakMinutes: 15,
      maxWeeklyActivityMinutes: 1380,
      lateEveningStartMinute: 1260, // 21:00
      dailyWindows: ([0, 1, 2, 3, 4, 5, 6] as DayOfWeek[]).map((dayOfWeek) => ({
        dayOfWeek,
        usableWindows:
          dayOfWeek === 6
            ? [{ startMinute: 600, endMinute: 1140 }] // Sun 10:00–19:00
            : dayOfWeek === 5
            ? [{ startMinute: 540, endMinute: 1200 }] // Sat 09:00–20:00
            : [{ startMinute: 480, endMinute: 1260 }], // Mon–Fri 08:00–21:00
        isPreferredRestDay: dayOfWeek === 6,
      })),
      protectedBreaks: [
        {
          id: "brk-dinner",
          label: "Dinner & unwind",
          recurrence: {
            pattern: "weekly",
            daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
            startDate: priorMonday,
          },
          timeRange: { startMinute: 1170, endMinute: 1230 }, // 19:30–20:30
        },
      ],
      updatedAt: timestamp,
    },
    fixedCommitments: [
      {
        id: "fix-econ",
        title: "Macroeconomics Lecture",
        type: "lecture",
        location: "Hall B",
        recurrence: {
          pattern: "weekly",
          daysOfWeek: [0, 2],
          startDate: priorMonday,
        },
        timeRange: { startMinute: 540, endMinute: 660 }, // 09:00–11:00
        bufferAfterMinutes: 15,
        source: "manual",
        confirmed: true,
        isLocked: true,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: "fix-shift",
        title: "Campus Library Shift",
        type: "work_shift",
        location: "Main Library",
        recurrence: {
          pattern: "weekly",
          daysOfWeek: [1, 3],
          startDate: priorMonday,
        },
        timeRange: { startMinute: 840, endMinute: 1020 }, // 14:00–17:00
        source: "manual",
        confirmed: true,
        isLocked: true,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ],
    activities: [
      {
        id: "act-essay",
        title: "Macroeconomics Policy Essay",
        category: "assignment",
        description: "Policy brief draft and citations before Friday evening.",
        priority: 1,
        isDeadlineBased: true,
        startDate: weekStartDate,
        dueDate: friday,
        dueMinute: 1080, // 18:00
        target: {
          mode: "fixed",
          unit: "minutes",
          period: "total",
          targetValue: 360,
        },
        preferences: {
          minSessionMinutes: 60,
          maxSessionMinutes: 120,
          canSplit: true,
          preferredTimeOfDay: "afternoon",
          avoidRestDays: true,
        },
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: "act-reading",
        title: "Media Theory Readings",
        category: "coursework",
        description: "Core seminar chapters for class discussion.",
        priority: 2,
        isDeadlineBased: false,
        startDate: weekStartDate,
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
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: "act-intern",
        title: "Research Internship Application",
        category: "internship",
        priority: 3,
        isDeadlineBased: true,
        startDate: weekStartDate,
        dueDate: saturday,
        target: {
          mode: "flexible",
          unit: "minutes",
          period: "total",
          targetValue: 120,
        },
        preferences: {
          minSessionMinutes: 60,
          maxSessionMinutes: 120,
          canSplit: true,
          preferredTimeOfDay: "afternoon",
          avoidRestDays: true,
        },
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: "act-debate",
        title: "Debate Society Prep",
        category: "club",
        priority: 4,
        isDeadlineBased: false,
        startDate: wednesday,
        target: {
          mode: "flexible",
          unit: "minutes",
          period: "weekly",
          targetValue: 120,
        },
        preferences: {
          minSessionMinutes: 30,
          maxSessionMinutes: 60,
          canSplit: true,
          preferredTimeOfDay: "evening",
          avoidRestDays: false,
        },
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: "act-run",
        title: "Morning Run & Mobility",
        category: "sport",
        priority: 3,
        isDeadlineBased: false,
        startDate: weekStartDate,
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
        status: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ],
    progress: [
      {
        id: "prog-act-reading",
        activityId: "act-reading",
        weekStartDate,
        completedByDate: {
          [weekStartDate]: { completedMinutes: 45, completedUnits: 1 },
        },
        completedMinutes: 45,
        completedUnits: 1,
        missedMinutes: 0,
        updatedAt: timestamp,
      },
    ],
    priorProgressTotals: [
      {
        activityId: "act-essay",
        priorCompletedMinutes: 60,
        priorCompletedUnits: 0,
      },
    ],
    temporaryBlockedIntervals: [],
    rescueEvents: [],
    schedule: null,
    history: null,
    needsRecalculation: true,
  };
}
