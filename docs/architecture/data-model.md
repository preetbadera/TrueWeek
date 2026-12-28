# TrueWeek — Scheduling Engine Data Model

> **Product direction:** *Your week just broke. TrueWeek shows you what it will cost to fix it.*  
> **Scope:** Discipline-agnostic student weekly planner and **Week Rescue** recovery engine (deterministic TypeScript model, architecture only).  
> **Out of scope for this document:** Authentication, database migrations, Amazon Bedrock integration, timetable OCR/PDF parsing, frontend changes, and AWS deployments.

---

## 1. Design Principles

1. **Works for every academic discipline** — No engineering-only assumptions. Activities can be essays, lab reports, clinical shifts, readings, rehearsals, internships, sports, hobbies, or personal care.
2. **Fixed commitments are physically separate and locked** — Classes, lectures, labs, work shifts, and appointments live in `FixedCommitment`, never inside `Activity`. Every scheduled block derived from them uses a strict discriminated union with `isLocked: true` and cannot be moved, shortened, split, or dropped by the engine.
3. **Exact integer math for determinism** — All times use integer `MinuteOfDay` (`0`–`1440`, where `540` = `09:00` and `1020` = `17:00`). No floating-point hours inside engine calculations.
4. **Balanced planning, not tunnel vision** — The engine protects fixed commitments and minimum floors first, then allocates time fairly across deadlines *and* ongoing goals using round-robin session placement.
5. **Honest capacity & explicit shortfalls** — TrueWeek never schedules beyond available time or hides unfinished work. Anything that cannot fit becomes a `ShortfallItem`.
6. **Recovery cost means time, goals, and commitments — never money** — When Week Rescue compares recovery options, cost measures lost free time, evening/rest-day load, trimmed flexible goals, and target shortfalls.
7. **Safe, lossless Undo & Re-apply** — History stores full weekly snapshots plus a full-input `constraintsFingerprint` so Undo/Re-apply restores exact prior plans and rejects stale restorations whenever fixed commitments, availability, temporary blocked intervals (including an active Week Rescue `blockedWindow`), activities, deadlines, progress, or the effective cutoff changed afterward.
8. **Deterministic by design** — Identical inputs, `today`/`effectiveDate` cutoff, and tie-breaking rules always produce the exact same schedule and ranked recovery options.

---

## 2. How the Seven Building Blocks Fit Together

```mermaid
flowchart TD
    Profile["1. AvailabilitySettings & ProtectedBreaks"] --> Validate["Validation Layer (validate.ts)"]
    Fixed["2. FixedCommitment[] (locked + buffers)"] --> Validate
    Act["3. Activity[] & ActivityProgress[]"] --> Validate
    Validate -->|"Valid inputs"| Engine["Balanced Deterministic Scheduler"]
    Engine --> Schedule["4. WeeklySchedule (version N + fingerprint)"]
    Schedule --> Sessions["Strict ScheduledSession Union"]
    Schedule --> Free["FreeSlot[]"]
    Schedule --> Shortfalls["ShortfallItem[]"]
    Event["5. WeekRescueEvent (what broke)"] --> Rescue["Week Rescue Calculator"]
    Schedule --> Rescue
    Rescue --> Options["RecoveryOption[] + RecoveryCost"]
    Options -->|"Student applies option"| History["6. ScheduleHistoryEntry (snapshots + version + fingerprint)"]
    History --> Schedule
```

---

## 3. TypeScript Types & Interfaces

### 3.1 Common Primitives

```ts
/** 0 = Monday ... 6 = Sunday (matches TrueWeek's weekly calendar grid). */
export type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Integer minutes since midnight in the student's local timezone (0..1440). */
export type MinuteOfDay = number;

/** Valid calendar date in YYYY-MM-DD format (student's local timezone). */
export type IsoDate = string;

/** UTC ISO-8601 timestamp for audit/history records (e.g. "2026-12-25T09:00:00Z"). */
export type IsoTimestamp = string;

/** Unique string identifier (UUID v4 or deterministic ID in tests). */
export type EntityId = string;

/**
 * Canonical deterministic hash of every input that can materially affect a generated schedule:
 * - Confirmed FixedCommitment[] (including recurrence, buffers, and overnight links)
 * - AvailabilitySettings (daily windows, rest days, caps, defaultBreakMinutes,
 *   lateEveningStartMinute, and protectedBreaks)
 * - Active temporary blocked intervals treated as unavailable inputs, including
 *   any active Week Rescue event's blockedWindow (date, timeRange, and active state)
 *   — presentation-only fields such as reason/display labels are excluded
 * - Active Activity[] (targets, modes, deadlines, priorities, scheduling preferences, status)
 * - Relevant ActivityProgress[] (completedByDate, derived totals, missedMinutes)
 *   and PriorProgressTotals[]
 * - weekStartDate, timezone, and effective scheduling cutoff (effectiveDate, effectiveMinute)
 *
 * Arrays and object keys are sorted canonically before hashing so semantically identical
 * inputs always yield the exact same fingerprint. Unrelated presentation-only fields
 * (descriptions, notes, UI labels, rescue triggerSummary, blockedWindow.reason) are excluded.
 */
export type ConstraintsFingerprint = string;

export type TimeOfDayPreference = "morning" | "afternoon" | "evening" | "any";

export type TargetMode =
  | "fixed"    // Preserve the full target; surface a shortfall if impossible.
  | "flexible" // May be reduced, shifted, or deferred automatically during Week Rescue.
  | "minimum"; // Protect at least minimumValue; effort above minimumValue is flexible.

export type TargetUnit =
  | "minutes" // Time-based goal (e.g. 360 minutes/week = 6 hours/week).
  | "count";  // Output-based goal (e.g. 3 essay drafts, 20 flashcards, 5 chapters).

export type TargetPeriod =
  | "daily"  // Repeats each active day.
  | "weekly" // Repeats each calendar week.
  | "total"; // Total effort needed before a deadline (one-off projects/assignments).

export interface TimeRange {
  startMinute: MinuteOfDay; // integer, inclusive, 0..1439
  endMinute: MinuteOfDay;   // integer, exclusive, 1..1440 (must be > startMinute)
}

export type RecurrenceRule =
  | {
      pattern: "once";
      /** Single occurrence date (YYYY-MM-DD). */
      startDate: IsoDate;
      /** Optional skip date (if cancelled). */
      excludedDates?: IsoDate[];
    }
  | {
      pattern: "weekly";
      /** Non-empty list of unique weekdays (0..6). */
      daysOfWeek: DayOfWeek[];
      /** Inclusive start date (YYYY-MM-DD). */
      startDate: IsoDate;
      /** Optional inclusive end date (e.g. end of semester). */
      endDate?: IsoDate;
      /** Specific dates to skip (e.g. holidays or cancelled lectures). */
      excludedDates?: IsoDate[];
    };
```

---

### 3.2 Availability, Breaks & Buffers

Defines *when* the student can realistically work, plus breaks and caps so TrueWeek never creates exhausting back-to-back days.

```ts
export interface DailyAvailabilityWindow {
  dayOfWeek: DayOfWeek;
  /** Non-overlapping usable time windows on this day (e.g. 08:00–21:30). */
  usableWindows: TimeRange[];
  /** Optional cap on flexible activity minutes on this day (excludes fixed commitments). */
  maxActivityMinutes?: number;
  /** True if the student treats this day as rest-first (e.g. Sunday). */
  isPreferredRestDay: boolean;
}

export interface ProtectedBreak {
  id: EntityId;
  label: string; // e.g. "Dinner", "Commute", "Family time"
  recurrence: RecurrenceRule;
  timeRange: TimeRange;
}

export interface AvailabilitySettings {
  /** Valid IANA timezone (e.g. "Asia/Kolkata", "Europe/London", "America/New_York"). */
  timezone: string;
  /** Must contain all 7 weekdays (0..6) exactly once. */
  dailyWindows: DailyAvailabilityWindow[];
  /** Default breathing room between consecutive activity sessions (integer >= 0, e.g. 15). */
  defaultBreakMinutes: number;
  /** Global cap on scheduled activity minutes per week (0..10080). */
  maxWeeklyActivityMinutes: number;
  /** Start of "late evening" used for recovery cost scoring (e.g. 1260 = 21:00). */
  lateEveningStartMinute: MinuteOfDay;
  /** Non-negotiable personal breaks such as meals, commute, or sleep wind-down. */
  protectedBreaks: ProtectedBreak[];
  updatedAt: IsoTimestamp;
}
```

#### How Buffers & Breaks Block Scheduling Time

Every day's scheduling space starts from `DailyAvailabilityWindow.usableWindows`, then subtracts blocked intervals in strict order:

1. **Confirmed `FixedCommitment` intervals** — `[timeRange.startMinute, timeRange.endMinute]`.
2. **Commitment buffers** — `bufferBeforeMinutes` and `bufferAfterMinutes` around each confirmed `FixedCommitment`, clamped to `[0, 1440]`:
   ```ts
   effectiveStart = Math.max(0, startMinute - (bufferBeforeMinutes ?? 0));
   effectiveEnd   = Math.min(1440, endMinute + (bufferAfterMinutes ?? 0));
   ```
   Activities **cannot** be placed inside a commitment's buffer (commute, room change, lab setup).
3. **`ProtectedBreak` intervals** — subtracted directly (e.g. dinner `19:30–20:30`).
4. **Rescue `blockedWindow`** — if a `WeekRescueEvent` adds an unplanned unavailable block (e.g. sudden shift or sick afternoon), it is also subtracted.
5. **Inter-session breaks (`defaultBreakMinutes`)** — when placing two `ActivityScheduledSession` blocks back-to-back, TrueWeek enforces at least `defaultBreakMinutes` of empty gap between them.
6. **Non-stacking rule (prevents wasted gaps):** An activity placed immediately after a `FixedCommitment` must respect `bufferAfterMinutes` (or `defaultBreakMinutes` if `bufferAfterMinutes` is `0`/omitted) — **the maximum of the two, never their sum**. The same applies before a commitment with `bufferBeforeMinutes`.

| Interval A | Interval B | May overlap? | Behavior |
|---|---|---|---|
| `FixedCommitment` | `FixedCommitment` | ⚠️ Allowed in input | Flagged as a **validation warning** for student review; neither is removed automatically. |
| `FixedCommitment` (or buffer) | `ProtectedBreak` | ⚠️ Allowed in input | Merged into a single blocked union when computing free time. |
| `FixedCommitment` (or buffer) | `ActivityScheduledSession` | ❌ Never | Hard output invariant violation. |
| `ProtectedBreak` | `ActivityScheduledSession` | ❌ Never | Hard output invariant violation. |
| `ActivityScheduledSession` | `ActivityScheduledSession` | ❌ Never | Hard invariant; must also keep `defaultBreakMinutes` gap between them. |

---

### 3.3 Fixed Commitments (Never Moved Automatically)

Classes, lectures, labs, clinicals, exams, paid work shifts, and other non-negotiable commitments.

```ts
export type FixedCommitmentType =
  | "lecture"
  | "lab"
  | "seminar"
  | "exam"
  | "work_shift"
  | "appointment"
  | "commute"
  | "other";

export interface OvernightLink {
  /** Shared ID linking the two midnight-split records of one overnight commitment. */
  linkedOccurrenceId: EntityId;
  /** Segment 1 ends at 1440 (24:00); segment 2 starts at 0 (00:00) on the next day. */
  segment: 1 | 2;
}

export interface FixedCommitment {
  id: EntityId;
  title: string;                // e.g. "Macroeconomics Lecture", "Library Night Shift"
  type: FixedCommitmentType;
  location?: string;            // e.g. "Room 204" or "Online"
  recurrence: RecurrenceRule;
  timeRange: TimeRange;
  /** Optional non-negative travel/setup buffer before start (minutes). */
  bufferBeforeMinutes?: number;
  /** Optional non-negative wrap-up/travel buffer after end (minutes). */
  bufferAfterMinutes?: number;
  /** Present only when an overnight event is split across midnight into 2 linked records. */
  overnightLink?: OvernightLink;
  /** How this record entered TrueWeek (supports future timetable import review). */
  source: "manual" | "timetable_import";
  /** Only confirmed commitments are treated as active obstacles by the engine. */
  confirmed: boolean;
  /** Invariant: must always be true for FixedCommitment. */
  readonly isLocked: true;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}
```

#### Overnight Commitment Linking Rule

An overnight shift (e.g. Friday `22:00`–Saturday `02:00`, or a weekly Sunday `23:00`–Monday `03:00` shift) is stored as **two linked records** sharing the same `overnightLink.linkedOccurrenceId`:
- **One-off (`pattern: "once"`):**
  - Segment 1 (`segment: 1`): date `D`, `startMinute: 1320`, `endMinute: 1440`.
  - Segment 2 (`segment: 2`): date `D + 1 calendar day`, `startMinute: 0`, `endMinute: 120`.
- **Recurring weekly (`pattern: "weekly"`):**
  - Segment 1 (`segment: 1`): `daysOfWeek` (e.g. `[4, 6]` for Fri & Sun), `startMinute: 1320`, `endMinute: 1440`.
  - Segment 2 (`segment: 2`): each weekday shifted forward with `(day + 1) % 7` (including **Sunday `6` → Monday `0` rollover**, so `[4, 6]` maps to `[5, 0]`), `startMinute: 0`, `endMinute: 120`.
  - Matching shifted recurrence dates: segment 2's `startDate`, optional `endDate`, and `excludedDates` are each shifted by `+1` calendar day from segment 1.

Both segments must always be **generated, displayed, edited, and deleted together** as one logical occurrence:
- **Display:** The UI renders them as one continuous shift spanning midnight (`22:00–02:00`).
- **Editing / deletion:** Updating or deleting either segment applies to both segments atomically.
- **History / Week Rescue:** Both segments carry `linkedOccurrenceId` so diffs and audits never orphan one half.

---

### 3.4 Activities, Goals, Targets & Progress

Discipline-agnostic representation of coursework, assignments, projects, internships, clubs, sports, hobbies, and personal goals.

```ts
export type ActivityCategory =
  | "coursework"  // Readings, revision, exam prep across any subject
  | "assignment"  // Essays, lab reports, problem sets, presentations
  | "project"     // Group projects, capstone, thesis, creative portfolio
  | "internship"  // Applications, interview prep, part-time tasks
  | "club"        // Student societies, theater, debate, volunteering
  | "sport"       // Practice, gym, running, intramurals
  | "hobby"       // Music, art, reading for fun
  | "personal"    // Errands, wellness, journaling, rest routines
  | "other";

export type ActivityTarget =
  | {
      mode: "fixed" | "flexible";
      unit: "minutes";
      period: TargetPeriod;
      /** Desired duration (> 0 integer minutes). */
      targetValue: number;
      /** Optional active days when period === "daily". Unique 0..6; defaults to all 7. */
      activeDays?: DayOfWeek[];
    }
  | {
      mode: "minimum";
      unit: "minutes";
      period: TargetPeriod;
      targetValue: number;
      /** Required minimum floor (0 < minimumValue <= targetValue). */
      minimumValue: number;
      activeDays?: DayOfWeek[];
    }
  | {
      mode: "fixed" | "flexible";
      unit: "count";
      period: TargetPeriod;
      /** Desired output count (> 0). */
      targetValue: number;
      /** Required positive integer minutes per unit (e.g. 45 min/chapter). */
      estimatedMinutesPerUnit: number;
      activeDays?: DayOfWeek[];
    }
  | {
      mode: "minimum";
      unit: "count";
      period: TargetPeriod;
      targetValue: number;
      /** Required minimum output count (0 < minimumValue <= targetValue). */
      minimumValue: number;
      estimatedMinutesPerUnit: number;
      activeDays?: DayOfWeek[];
    };

export interface SchedulingPreferences {
  /** Smallest useful block (integer >= 15). */
  minSessionMinutes: number;
  /** Largest single block before fatigue sets in (minSessionMinutes..240). */
  maxSessionMinutes: number;
  /** Whether total work may be split across multiple sessions. */
  canSplit: boolean;
  /** Soft preference, not a hard lock. */
  preferredTimeOfDay: TimeOfDayPreference;
  /** Avoid scheduling on preferred rest days unless required for fixed/deadline targets. */
  avoidRestDays: boolean;
}

export interface Activity {
  id: EntityId;
  title: string;
  category: ActivityCategory;
  description?: string;
  /** 1 = highest priority, 5 = lowest priority (used in balanced fairness + tie-breaking). */
  priority: 1 | 2 | 3 | 4 | 5;
  isDeadlineBased: boolean;
  startDate: IsoDate;
  /** Required when isDeadlineBased === true. Inclusive local due date. */
  dueDate?: IsoDate;
  /** Optional due minute on dueDate (defaults to end of usable window on dueDate). */
  dueMinute?: MinuteOfDay;
  target: ActivityTarget;
  preferences: SchedulingPreferences;
  status: "active" | "paused" | "completed" | "archived";
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface DailyProgressEntry {
  completedMinutes: number; // integer >= 0
  completedUnits: number;   // >= 0 (only meaningful when target.unit === "count")
}

/** Real progress recorded for one activity within one Monday–Sunday week. */
export interface ActivityProgress {
  id: EntityId;
  activityId: EntityId;
  /** Monday of this week (YYYY-MM-DD). */
  weekStartDate: IsoDate;
  /**
   * Source of truth: per-day progress entries keyed by local IsoDate.
   * Totals below are derived from completedByDate and validated on write/read.
   */
  completedByDate: Record<IsoDate, DailyProgressEntry>;
  /** Derived sum of completedByDate[*].completedMinutes (validated against entries). */
  completedMinutes: number;
  /** Derived sum of completedByDate[*].completedUnits (validated against entries). */
  completedUnits: number;
  /** Minutes scheduled in this week that were marked missed (feeds Week Rescue). */
  missedMinutes: number;
  updatedAt: IsoTimestamp;
}

/**
 * Optional carry-in totals for period === "total" activities that span multiple weeks.
 * Computed from earlier weeks' ActivityProgress records before running the engine.
 */
export interface PriorProgressTotals {
  activityId: EntityId;
  priorCompletedMinutes: number; // integer >= 0
  priorCompletedUnits: number;   // >= 0
}
```

#### Remaining Work & Progress Calculation Rules

The engine **never schedules completed work again**. For every active `Activity`:

1. **Converting `count` targets into minutes:**
   ```ts
   function toMinutes(value: number, target: ActivityTarget): number {
     if (target.unit === "minutes") return Math.max(0, Math.ceil(value));
     return Math.max(0, Math.ceil(value * target.estimatedMinutesPerUnit));
   }
   ```
   Partial progress is subtracted **in units first** (preventing premature rounding), then converted to remaining minutes:
   ```ts
   remainingUnits   = Math.max(0, target.targetValue - completedUnits);
   remainingMinutes = Math.ceil(remainingUnits * target.estimatedMinutesPerUnit);
   ```
   *Example:* Target is `4 chapters` at `45 min/chapter` (`180m` total). Student completed `1.5 chapters` → `remainingUnits = 2.5` → `remainingMinutes = Math.ceil(2.5 * 45) = 113m`.

2. **Per-period remaining work:**
   - **Helper to read a day's progress value from `DailyProgressEntry` (object, never a bare number):**
     ```ts
     function getDailyCompletedValue(
       entry: DailyProgressEntry | undefined,
       target: ActivityTarget
     ): number {
       if (!entry) return 0;
       return target.unit === "minutes"
         ? entry.completedMinutes
         : entry.completedUnits;
     }
     ```
   - **`period: "daily"`:** Evaluated independently for each active day `d` in `activeDays` (on or after `effectiveDate` and on or before `dueDate` if set):
     ```ts
     const completedForDay = getDailyCompletedValue(progress.completedByDate[d], target);
     const remainingTargetForDay = toMinutes(
       Math.max(0, target.targetValue - completedForDay),
       target
     );
     const remainingMinimumForDay =
       target.mode === "minimum"
         ? toMinutes(Math.max(0, target.minimumValue - completedForDay), target)
         : 0;
     ```
     *Example (minutes):* Daily target `60m`, minimum `30m`, `completedByDate["2026-10-14"] = { completedMinutes: 20, completedUnits: 0 }` → `completedForDay = 20`, `remainingTargetForDay = 40m`, `remainingMinimumForDay = 10m`.  
     *Example (count):* Daily target `4 flashcards/day` at `15 min/card`, minimum `2`, `completedByDate["2026-10-14"] = { completedMinutes: 15, completedUnits: 1 }` → `completedForDay = 1`, `remainingTargetForDay = ceil((4 - 1) * 15) = 45m`, `remainingMinimumForDay = ceil((2 - 1) * 15) = 15m`.  
     A missed earlier day does **not** silently double tomorrow's target; carrying missed work forward happens only through an explicit Week Rescue plan.
   - **`period: "weekly"`:** Evaluated once for the week using the derived totals from `completedByDate`:
     - `completed = target.unit === "minutes" ? progress.completedMinutes : progress.completedUnits`
     - `remainingTarget = toMinutes(Math.max(0, target.targetValue - completed), target)`
     - `remainingMinimum = target.mode === "minimum" ? toMinutes(Math.max(0, target.minimumValue - completed), target) : 0`
   - **`period: "total"` (deadline-based projects/assignments):** Evaluated across weeks with **even pacing by default**:
     - `totalCompleted = priorCompleted + thisWeekCompleted`.
     - `remainingTotal = toMinutes(Math.max(0, target.targetValue - totalCompleted), target)`.
     - If `dueDate` falls in a future week, the engine schedules an even weekly share (`Math.ceil(remainingTotal / weeksRemaining)`). Only the portion that fits up to `dueDate` is scheduled in the current week.

3. **How `minimum` targets work with partial progress:**
   - **Example A (minimum NOT met yet):** Target `4 chapters` (`180m`), minimum `2 chapters` (`90m`), completed `1 chapter`.
     - `remainingMinimum = 2 - 1 = 1 chapter (45m)` → protected in **Pass 2 (floor allocation)**.
     - `remainingStretch = (4 - 2) = 2 chapters (90m)` → placed in **Pass 3 (balanced optional/stretch allocation)**.
   - **Example B (minimum ALREADY met):** Target `4 chapters`, minimum `2 chapters`, completed `2 chapters`.
     - `remainingMinimum = max(0, 2 - 2) = 0m` (`hitMinimum = true` immediately!).
     - `remainingStretch = 4 - 2 = 2 chapters (90m)` → treated as flexible stretch work in Pass 3.
   - **Example C (full target already met):** Completed `>= targetValue` → `remainingTarget = 0m`. Zero sessions scheduled.

---

### 3.5 Strict Scheduled Sessions, Free Slots & Shortfalls

Using a **discriminated union** makes invalid states impossible at compile time:
- `fixed_commitment` and `protected_break` **must always** have `isLocked: true` (and cannot be marked `"missed"` for auto-rescheduling).
- `activity` sessions **must never** have `isLocked: true`.

```ts
export type LockedSessionStatus = "scheduled" | "completed" | "cancelled_by_student";
export type ActivitySessionStatus = "scheduled" | "completed" | "missed" | "cancelled_by_student";

interface BaseScheduledSession {
  id: EntityId;
  /** Monday-anchored week (YYYY-MM-DD). */
  weekStartDate: IsoDate;
  date: IsoDate;
  dayOfWeek: DayOfWeek;
  timeRange: TimeRange;
  /** Derived exact duration in minutes (endMinute - startMinute). */
  durationMinutes: number;
  title: string;
  sourceId: EntityId;
  note?: string;
}

export interface LockedCommitmentSession extends BaseScheduledSession {
  sourceType: "fixed_commitment";
  category: "fixed";
  readonly isLocked: true;
  status: LockedSessionStatus;
  /** Present if part of a midnight-split overnight commitment. */
  linkedOccurrenceId?: EntityId;
  /** Applied buffers blocking adjacent scheduling time. */
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
}

export interface ProtectedBreakSession extends BaseScheduledSession {
  sourceType: "protected_break";
  category: "break";
  readonly isLocked: true;
  status: LockedSessionStatus;
}

export interface ActivityScheduledSession extends BaseScheduledSession {
  sourceType: "activity";
  category: ActivityCategory;
  readonly isLocked: false;
  status: ActivitySessionStatus;
  /** Planned output units covered by this block (when target.unit === "count"). */
  plannedUnits?: number;
}

export type ScheduledSession =
  | LockedCommitmentSession
  | ProtectedBreakSession
  | ActivityScheduledSession;

/** Unused usable time left open after locked blocks, buffers, breaks, and activities. */
export interface FreeSlot {
  date: IsoDate;
  dayOfWeek: DayOfWeek;
  timeRange: TimeRange;
  durationMinutes: number;
  isRestDay: boolean;
}

// Note on historical & preserved sessions across Week Rescue / post-rescue recalculation:
// - `sessions` retains historical records (`completed`, `missed`, `cancelled_by_student`),
//   sessions strictly before or crossing `(effectiveDate, effectiveMinute)`, and unaffected
//   future sessions preserved under the chosen strategy.
// - In `ActivityWeeklySummary`, `scheduledMinutes` reflects preserved `scheduled` sessions
//   plus newly placed sessions, and `completedMinutes` reflects `ActivityProgress` plus
//   any unmirrored `completed` session duration not already present in `completedByDate`
//   (preventing double-counting).
// - `remainingRequestedMinutes` is remaining target demand after reconciling recorded
//   progress and unmirrored completed sessions (including preserved scheduled sessions on
//   past `period: "daily"` days), so `scheduledMinutes + shortfallMinutes === remainingRequestedMinutes`.

export type ShortfallReason =
  | "insufficient_free_time"  // Not enough open minutes in the week.
  | "deadline_too_close"      // Not enough time before dueDate/dueMinute.
  | "fixed_target_conflict"   // Fixed/minimum targets compete for the same remaining time.
  | "gap_too_small";          // Free gaps exist, but each is shorter than minSessionMinutes.

export interface ShortfallItem {
  activityId: EntityId;
  activityTitle: string;
  targetMode: TargetMode;
  requestedMinutes: number;
  scheduledMinutes: number;
  shortfallMinutes: number;
  shortfallUnits?: number;
  reason: ShortfallReason;
  /** Friendly, guilt-free explanation shown to the student. */
  explanation: string;
}

export interface ActivityWeeklySummary {
  activityId: EntityId;
  activityTitle: string;
  category: ActivityCategory;
  targetMode: TargetMode;
  targetMinutes: number;
  minimumMinutes?: number;
  scheduledMinutes: number;
  completedMinutes: number;
  shortfallMinutes: number;
  hitMinimum: boolean;
  hitTarget: boolean;
}

export interface WeeklyScheduleSummary {
  totalUsableMinutes: number;
  fixedCommitmentMinutes: number;
  commitmentBufferMinutes: number;
  protectedBreakMinutes: number;
  scheduledActivityMinutes: number;
  remainingFreeMinutes: number;
  totalShortfallMinutes: number;
  /** True only when totalShortfallMinutes === 0. */
  isFullyFeasible: boolean;
}

export interface WeeklySchedule {
  id: EntityId;
  weekStartDate: IsoDate;
  timezone: string;
  /** Monotonically increasing version number across every forward/undo/redo transition. */
  version: number;
  /**
   * Canonical fingerprint of every scheduling input used to build this plan
   * (confirmed fixed commitments + recurrence, availability/breaks/buffers,
   * active temporary blocked intervals including any active Week Rescue blockedWindow
   * [date, timeRange, active state], active activities/targets/deadlines/priorities/preferences,
   * progress/missed minutes, prior progress totals, weekStartDate, timezone, and effective cutoff).
   * Excludes unrelated presentation-only fields.
   */
  constraintsFingerprint: ConstraintsFingerprint;
  /** Sorted deterministically by (date, timeRange.startMinute, id). */
  sessions: ScheduledSession[];
  freeSlots: FreeSlot[];
  activitySummaries: ActivityWeeklySummary[];
  shortfalls: ShortfallItem[];
  summary: WeeklyScheduleSummary;
  generatedAt: IsoTimestamp;
  generatedBy: "initial_plan" | "recalculate" | "week_rescue" | "manual_edit" | "undo" | "redo";
  /** Present when generatedBy === "undo" or "redo". */
  restoredFromVersion?: number;
}
```

---

### 3.6 Balanced Planning Algorithm & Tie-Breaking Rules

TrueWeek **does not** use a strict deadline-first sort that starves ongoing goals. Instead, scheduling runs in three deterministic passes:

1. **Pass 1 — Locked foundation:**
   Place all confirmed `FixedCommitment` entries (with their buffers) and `ProtectedBreak` entries. Never altered.
2. **Pass 2 — Protected floors (`fixed` + `minimum` floors):**
   Collect the remaining **floor demand** for every active activity:
   - `fixed`: full remaining target.
   - `minimum`: `remainingMinimum` only (above-minimum effort waits for Pass 3).
   - `flexible`: `0` (waits for Pass 3).

   Allocate in **round-robin chunks** (one session up to `maxSessionMinutes` per activity per round), ordered by the deterministic **balanced urgency score** below, so one large deadline cannot claim the entire start of the week while daily/ongoing minimums wait until Sunday night.
3. **Pass 3 — Stretch & flexible goals (`minimum` above floor + `flexible`):**
   Place remaining `minimum` stretch effort and `flexible` targets in the same round-robin manner, preferring each activity's `preferredTimeOfDay` and avoiding rest days when `avoidRestDays === true`.

#### Deterministic Balanced Priority Score

For each candidate activity in Pass 2 or Pass 3 (higher score places its next chunk earlier):

```ts
// Days left until dueDate (ongoing goals default to end of current week).
const remainingDays = Math.max(1, daysBetweenInclusive(effectiveDate, dueDateOrWeekEnd));

// Pressure ratio: 1.0 = needs 2h per remaining day.
const deadlinePressure = Math.min(100, Math.round((remainingMinutes / remainingDays) / 1.2));

// Priority weight (1 = highest -> 40 pts, 5 = lowest -> 8 pts).
const priorityWeight = (6 - activity.priority) * 8;

// Fairness boost: less-progressed ongoing goals rise gently so they are never starved.
const progressRatio = targetMinutes > 0 ? Math.min(1, (completedMinutes + alreadyPlacedMinutes) / targetMinutes) : 1;
const fairnessBoost = Math.round((1 - progressRatio) * 30);

// Mode floor bonus (only separates floor vs stretch inside tie cases).
const modeBonus = target.mode === "fixed" ? 20 : target.mode === "minimum" ? 10 : 0;

const placementScore = deadlinePressure + priorityWeight + fairnessBoost + modeBonus;
```

#### Deterministic Tie-Breaking Order

If two activities have the exact same `placementScore`, break ties in this exact order:
1. `target.mode` rank: `fixed` (0) → `minimum` (1) → `flexible` (2)
2. `activity.priority` ascending (`1` before `5`)
3. `progressRatio` ascending (least progressed first for fairness)
4. `dueDate ?? "9999-12-31"` ascending (sooner deadline if still tied)
5. `activity.id` lexicographical ascending (guarantees 100% deterministic output)

---

### 3.7 Week Rescue Events, Recovery Options & Recovery Cost

When something breaks the student's week, Week Rescue generates 2–3 distinct recovery plans and scores their **cost in time, goals, and commitments** (never monetary cost).

```ts
export type RescueTriggerType =
  | "missed_session"          // Student couldn't complete a planned block.
  | "new_deadline"            // Surprise assignment, exam, or event appeared.
  | "deadline_moved_earlier"  // Due date moved closer.
  | "unplanned_commitment"    // Extra shift, illness, family errand, travel.
  | "reduced_availability"    // Less free time available this week.
  | "workload_increased"      // Activity takes longer than estimated.
  | "manual_rescue";          // Student explicitly clicked "Rescue my week".

export type RecoveryStrategy =
  | "shift_within_week"   // Move missed/urgent work into open free slots this week.
  | "trim_flexible"       // Reduce flexible targets & above-minimum hours to protect urgent work.
  | "reduce_to_minimum"   // Hold minimum floors and reclaim extra time above minimum.
  | "defer_to_next_week"  // Move non-urgent work cleanly into next week's backlog.
  | "balanced"            // Combine small shifts + modest flexible trims.
  | "accept_shortfall";   // Keep current plan and acknowledge what won't finish.

export interface GoalAdjustment {
  activityId: EntityId;
  activityTitle: string;
  targetMode: TargetMode;
  beforeMinutes: number;
  afterMinutes: number;
  /** Negative means trimmed/deferred; positive means extra time added. */
  deltaMinutes: number;
  beforeUnits?: number;
  afterUnits?: number;
  deferredToNextWeekMinutes: number;
  hitMinimum: boolean;
  /** Plain-English impact note shown to the student. */
  explanation: string;
}

/**
 * Recovery cost measures real student trade-offs in time, goals, and commitments.
 * It NEVER represents monetary cost.
 * Every variable referenced by the cost formula and severity rules exists explicitly here.
 */
export interface RecoveryCost {
  /** Extra activity minutes added to the remaining week (informational). */
  minutesAddedToRemainingWeek: number;
  /**
   * Open free-time minutes consumed compared to the pre-rescue schedule (>= 0).
   * Both pre-rescue and post-rescue open free time are measured over the exact
   * same post-cutoff horizon (`date > effectiveDate`, or `date === effectiveDate`
   * clamped to `>= effectiveMinute`) so elapsed pre-cutoff time is never counted
   * as lost free time.
   */
  freeTimeReducedMinutes: number;
  /** Additional activity minutes placed on preferred rest days (>= 0). */
  restDayMinutesAdded: number;
  /** Additional activity minutes placed at/after lateEveningStartMinute (>= 0). */
  lateEveningMinutesAdded: number;
  /**
   * Minutes trimmed/deferred from flexible targets AND from above-minimum
   * stretch effort on minimum targets (>= 0).
   */
  flexibleMinutesTrimmed: number;
  /** Minutes by which minimum targets fall below their minimumValue (>= 0). */
  minimumTargetShortfallMinutes: number;
  /** Minutes by which fixed targets fall below their full target (>= 0). */
  fixedTargetShortfallMinutes: number;
  /**
   * Total remaining shortfall minutes in resultingSchedule.summary.totalShortfallMinutes
   * (>= minimumTargetShortfallMinutes + fixedTargetShortfallMinutes).
   */
  unresolvedShortfallMinutes: number;
  /** Per-activity target changes and deferrals. */
  goalAdjustments: GoalAdjustment[];
  /** Hard invariant: must ALWAYS be 0. Fixed commitments never move. */
  readonly fixedCommitmentsTouched: 0;
  /** Derived bucket for student-friendly display. */
  severity: "low" | "moderate" | "high";
  /** Deterministic integer score (lower = gentler trade-off). */
  costScore: number;
}

export interface ScheduleDiff {
  addedSessions: ActivityScheduledSession[];
  removedSessionIds: EntityId[];
  movedSessions: {
    sessionId: EntityId;
    title: string;
    fromDate: IsoDate;
    fromRange: TimeRange;
    toDate: IsoDate;
    toRange: TimeRange;
  }[];
  shortenedSessions: {
    sessionId: EntityId;
    title: string;
    beforeMinutes: number;
    afterMinutes: number;
  }[];
}

export interface RecoveryOption {
  id: EntityId;
  label: string;                // e.g. "Protect Friday essay, ease hobby & extra reading"
  summary: string;              // 1–2 friendly sentences explaining the trade-off.
  strategy: RecoveryStrategy;
  /** True only when unresolvedShortfallMinutes === 0. */
  isFullyFeasible: boolean;
  recoveryCost: RecoveryCost;
  diff: ScheduleDiff;
  resultingSchedule: WeeklySchedule;
}

export interface WeekRescueEvent {
  id: EntityId;
  weekStartDate: IsoDate;
  triggerType: RescueTriggerType;
  triggerSummary: string;
  /** Local date/time cutoff — engine only schedules into slots AFTER this point. */
  effectiveDate: IsoDate;
  effectiveMinute: MinuteOfDay;
  affectedActivityIds: EntityId[];
  blockedWindow?: {
    date: IsoDate;
    timeRange: TimeRange;
    reason: string;
  };
  sourceScheduleVersion: number;
  /** Sorted deterministically by (costScore asc, strategy asc, id asc). */
  options: RecoveryOption[];
  status: "pending" | "applied" | "dismissed" | "reverted";
  appliedOptionId?: EntityId;
  createdAt: IsoTimestamp;
  resolvedAt?: IsoTimestamp;
}
```

#### Exact Deterministic `costScore` Formula & Severity Rules

Every weight and variable maps 1-to-1 to fields in `RecoveryCost` — zero hidden variables, zero double-counting. These weights are **configurable v1 heuristics** and can be tuned later without changing the data model or score formula:

```ts
export const RECOVERY_COST_WEIGHTS = {
  freeTimeReducedMinutes: 1,
  lateEveningMinutesAdded: 3,
  restDayMinutesAdded: 4,
  flexibleMinutesTrimmed: 2,
  minimumTargetShortfallMinutes: 10,
  fixedTargetShortfallMinutes: 25,
  otherShortfallMinutes: 15,
} as const;

export function calculateCostScore(cost: Omit<RecoveryCost, "costScore" | "severity">): number {
  const otherShortfallMinutes = Math.max(
    0,
    cost.unresolvedShortfallMinutes -
      cost.minimumTargetShortfallMinutes -
      cost.fixedTargetShortfallMinutes
  );

  return (
    cost.freeTimeReducedMinutes * RECOVERY_COST_WEIGHTS.freeTimeReducedMinutes +
    cost.lateEveningMinutesAdded * RECOVERY_COST_WEIGHTS.lateEveningMinutesAdded +
    cost.restDayMinutesAdded * RECOVERY_COST_WEIGHTS.restDayMinutesAdded +
    cost.flexibleMinutesTrimmed * RECOVERY_COST_WEIGHTS.flexibleMinutesTrimmed +
    cost.minimumTargetShortfallMinutes * RECOVERY_COST_WEIGHTS.minimumTargetShortfallMinutes +
    cost.fixedTargetShortfallMinutes * RECOVERY_COST_WEIGHTS.fixedTargetShortfallMinutes +
    otherShortfallMinutes * RECOVERY_COST_WEIGHTS.otherShortfallMinutes
  );
}

export function classifySeverity(
  cost: Omit<RecoveryCost, "costScore" | "severity">
): RecoveryCost["severity"] {
  if (
    cost.fixedTargetShortfallMinutes > 0 ||
    cost.minimumTargetShortfallMinutes > 0 ||
    cost.unresolvedShortfallMinutes > 120 ||
    cost.lateEveningMinutesAdded > 120 ||
    cost.restDayMinutesAdded > 120
  ) {
    return "high";
  }

  if (
    cost.unresolvedShortfallMinutes > 0 ||
    cost.lateEveningMinutesAdded > 60 ||
    cost.restDayMinutesAdded > 0 ||
    cost.flexibleMinutesTrimmed > 120
  ) {
    return "moderate";
  }

  return "low";
}
```

- Calling `calculateCostScore` and `classifySeverity` on the same `RecoveryCost` fields **always** returns the exact same integer and severity bucket.
- `fixedCommitmentsTouched` is strictly `0` and enforced by validation.

---

### 3.8 Undo & Re-Apply History (With Stale-Timetable Protection)

Every state change advances `WeeklySchedule.version` strictly forward (`v1 → v2 → v3 → v4 …`), including **Undo** and **Re-apply (Redo)**. Versions are never reused or decremented.

```ts
export type HistoryActionType =
  | "initial_plan"
  | "recalculate"
  | "apply_week_rescue"
  | "manual_edit";

export interface ScheduleHistoryEntry {
  id: EntityId;
  scheduleId: EntityId;
  weekStartDate: IsoDate;
  actionType: HistoryActionType;
  /** Version before this action ran. */
  fromVersion: number;
  /** Version created by this action (always fromVersion + 1). */
  toVersion: number;
  summary: string;
  rescueEventId?: EntityId;
  appliedOptionId?: EntityId;
  /**
   * Full scheduling-inputs fingerprint active when this entry was recorded.
   * Covers fixed commitments, availability/breaks/buffers, active temporary blocked
   * intervals including any active Week Rescue blockedWindow (date, timeRange, active state),
   * active activities, progress/missed sessions, prior totals, weekStartDate, timezone,
   * and effective cutoff. Excludes unrelated presentation-only fields.
   */
  constraintsFingerprint: ConstraintsFingerprint;
  /** Full lossless snapshot before this action. */
  beforeSnapshot: WeeklySchedule;
  /** Full lossless snapshot after this action. */
  afterSnapshot: WeeklySchedule;
  /** Pre-computed diff for showing "What changed" in the UI. */
  diff: ScheduleDiff;
  createdAt: IsoTimestamp;
}

export interface ScheduleHistoryState {
  scheduleId: EntityId;
  /** LIFO stack of applied changes. */
  undoStack: ScheduleHistoryEntry[];
  /** LIFO stack of undone changes; cleared whenever a new forward change is applied. */
  redoStack: ScheduleHistoryEntry[];
  /** Reasonable cap (e.g. 25 entries per week). */
  maxEntries: number;
}

export type HistoryRestoreResult =
  | {
      ok: true;
      /** New WeeklySchedule with version = currentVersion + 1 and restoredFromVersion set. */
      schedule: WeeklySchedule;
      history: ScheduleHistoryState;
      updatedRescueEventStatus?: { rescueEventId: EntityId; status: "reverted" | "applied" };
    }
  | {
      ok: false;
      reason: "stack_empty" | "version_conflict" | "stale_constraints";
      /** Friendly explanation instructing the UI to recalculate instead of overwriting. */
      message: string;
    };
```

#### Exact Versioning & Safety Flow

| Step | Action | `schedule.version` | `generatedBy` | `restoredFromVersion` | `undoStack` | `redoStack` |
|---|---|---|---|---|---|---|
| 1 | Generate initial plan | `1` | `"initial_plan"` | — | `[]` | `[]` |
| 2 | Apply Week Rescue | `2` | `"week_rescue"` | — | `[1→2]` | `[]` |
| 3 | Click **Undo** | **`3`** | `"undo"` | `1` | `[]` | `[1→2]` |
| 4 | Click **Re-apply (Redo)** | **`4`** | `"redo"` | `2` | `[1→2]` | `[]` |
| 5 | Student edits timetable, goal, deadline, or progress (changes `constraintsFingerprint`) | `5` | `"recalculate"` | — | **cleared** | **cleared** |

**Stale-restoration rule:**
- Before applying **Undo** or **Re-apply**, compute the current `constraintsFingerprint` from **all** current scheduling inputs (canonically sorted, excluding unrelated presentation-only fields):
  - Confirmed `FixedCommitment[]` (including recurrence, buffers, and overnight links)
  - `AvailabilitySettings`, `protectedBreaks`, and break/buffer settings
  - Active temporary blocked intervals treated as unavailable inputs, including any active Week Rescue event's `blockedWindow` (`date`, `timeRange`, and active state — excluding presentation-only fields like `reason`)
  - Active `Activity[]` (targets, modes, deadlines, priorities, and `SchedulingPreferences`)
  - Relevant `ActivityProgress[]` (`completedByDate`, derived totals, and `missedMinutes`) and `PriorProgressTotals[]`
  - `weekStartDate`, `timezone`, and effective scheduling cutoff (`effectiveDate`, `effectiveMinute`)
- Compare that fingerprint against `targetSnapshot.constraintsFingerprint`.
- If they differ, **reject** the restore with `reason: "stale_constraints"` and require a fresh recalculation. Undo/Redo must **never** overwrite newer confirmed commitments, availability rules, activity goals, deadlines, or recorded progress.
- When restoring a valid snapshot, `undo` and `redo` always verify `expectedVersion === currentSchedule.version` (rejecting concurrent/stale calls with `reason: "version_conflict"`), copy the snapshot's sessions/slots/summaries, set `version = currentVersion + 1` (strictly increasing), and preserve `constraintsFingerprint`.

---

## 4. Complete Sample Data (Discipline-Agnostic Student Week)

Example: **Maya**, a 2nd-year Economics & Media Studies student whose week breaks on Tuesday evening when she misses a 2-hour essay block ahead of Friday's submission.

```ts
const availability: AvailabilitySettings = {
  timezone: "Asia/Kolkata",
  defaultBreakMinutes: 15,
  maxWeeklyActivityMinutes: 1380, // 23h cap across the week
  lateEveningStartMinute: 1260,   // 21:00
  dailyWindows: [
    { dayOfWeek: 0, usableWindows: [{ startMinute: 480, endMinute: 1290 }], isPreferredRestDay: false }, // Mon 08:00–21:30
    { dayOfWeek: 1, usableWindows: [{ startMinute: 480, endMinute: 1290 }], isPreferredRestDay: false },
    { dayOfWeek: 2, usableWindows: [{ startMinute: 480, endMinute: 1290 }], isPreferredRestDay: false },
    { dayOfWeek: 3, usableWindows: [{ startMinute: 480, endMinute: 1290 }], isPreferredRestDay: false },
    { dayOfWeek: 4, usableWindows: [{ startMinute: 480, endMinute: 1260 }], isPreferredRestDay: false },
    { dayOfWeek: 5, usableWindows: [{ startMinute: 540, endMinute: 1200 }], isPreferredRestDay: false },
    { dayOfWeek: 6, usableWindows: [{ startMinute: 600, endMinute: 1140 }], isPreferredRestDay: true },  // Sun rest-first
  ],
  protectedBreaks: [
    {
      id: "brk-dinner",
      label: "Dinner & unwind",
      recurrence: { pattern: "weekly", daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startDate: "2026-10-05" },
      timeRange: { startMinute: 1170, endMinute: 1230 }, // 19:30–20:30
    },
  ],
  updatedAt: "2026-10-12T06:00:00Z",
};

const fixedCommitments: FixedCommitment[] = [
  {
    id: "fix-econ",
    title: "Macroeconomics Lecture",
    type: "lecture",
    location: "Room 204",
    recurrence: { pattern: "weekly", daysOfWeek: [0, 2], startDate: "2026-08-03" },
    timeRange: { startMinute: 540, endMinute: 660 }, // 09:00–11:00
    bufferAfterMinutes: 15,                          // blocks 11:00–11:15
    source: "timetable_import",
    confirmed: true,
    isLocked: true,
    createdAt: "2026-08-01T10:00:00Z",
    updatedAt: "2026-08-01T10:00:00Z",
  },
  // Example overnight shift split into two linked records
  {
    id: "fix-night-1",
    title: "Campus Library Overnight Desk",
    type: "work_shift",
    recurrence: { pattern: "once", startDate: "2026-10-16" }, // Friday
    timeRange: { startMinute: 1320, endMinute: 1440 },        // 22:00–24:00
    overnightLink: { linkedOccurrenceId: "occ-night-01", segment: 1 },
    source: "manual",
    confirmed: true,
    isLocked: true,
    createdAt: "2026-10-01T10:00:00Z",
    updatedAt: "2026-10-01T10:00:00Z",
  },
  {
    id: "fix-night-2",
    title: "Campus Library Overnight Desk",
    type: "work_shift",
    recurrence: { pattern: "once", startDate: "2026-10-17" }, // Saturday
    timeRange: { startMinute: 0, endMinute: 120 },            // 00:00–02:00
    overnightLink: { linkedOccurrenceId: "occ-night-01", segment: 2 },
    source: "manual",
    confirmed: true,
    isLocked: true,
    createdAt: "2026-10-01T10:00:00Z",
    updatedAt: "2026-10-01T10:00:00Z",
  },
];

const activities: Activity[] = [
  {
    id: "act-essay",
    title: "Macroeconomics Policy Essay",
    category: "assignment",
    priority: 1,
    isDeadlineBased: true,
    startDate: "2026-10-12",
    dueDate: "2026-10-16",     // Friday
    dueMinute: 1080,           // 18:00
    target: { mode: "fixed", unit: "minutes", period: "total", targetValue: 360 }, // 6h total
    preferences: {
      minSessionMinutes: 60,
      maxSessionMinutes: 120,
      canSplit: true,
      preferredTimeOfDay: "afternoon",
      avoidRestDays: true,
    },
    status: "active",
    createdAt: "2026-10-10T09:00:00Z",
    updatedAt: "2026-10-10T09:00:00Z",
  },
  {
    id: "act-reading",
    title: "Media Theory Readings",
    category: "coursework",
    priority: 2,
    isDeadlineBased: false,
    startDate: "2026-10-12",
    target: {
      mode: "minimum",
      unit: "count",
      period: "weekly",
      targetValue: 4,              // 4 chapters ideal (180m)
      minimumValue: 2,             // at least 2 chapters protected (90m)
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
    createdAt: "2026-10-05T09:00:00Z",
    updatedAt: "2026-10-05T09:00:00Z",
  },
  {
    id: "act-guitar",
    title: "Guitar Practice",
    category: "hobby",
    priority: 4,
    isDeadlineBased: false,
    startDate: "2026-10-12",
    target: { mode: "flexible", unit: "minutes", period: "weekly", targetValue: 180 }, // 3h/wk
    preferences: {
      minSessionMinutes: 30,
      maxSessionMinutes: 60,
      canSplit: true,
      preferredTimeOfDay: "evening",
      avoidRestDays: false,
    },
    status: "active",
    createdAt: "2026-10-05T09:00:00Z",
    updatedAt: "2026-10-05T09:00:00Z",
  },
];
```

### Sample Week Rescue Option & Exact `costScore` Verification

Using `calculateCostScore` and `classifySeverity` from Section 3.7:

- `freeTimeReducedMinutes`: `30` (`30 × 1 = 30`)
- `lateEveningMinutesAdded`: `0` (`0 × 3 = 0`)
- `restDayMinutesAdded`: `0` (`0 × 4 = 0`)
- `flexibleMinutesTrimmed`: `90` (above-minimum reading trimmed from `180m → 90m`) + `60` (guitar trimmed from `180m → 120m`) = **`150`** (`150 × 2 = 300`)
- `minimumTargetShortfallMinutes`: `0` (`0 × 10 = 0` — 2-chapter minimum still met)
- `fixedTargetShortfallMinutes`: `0` (`0 × 25 = 0` — Friday essay recovered in full)
- `unresolvedShortfallMinutes`: `0` (`otherShortfallMinutes = 0`, `0 × 15 = 0`)
- **Total `costScore`:** `30 + 0 + 0 + 300 + 0 + 0 + 0` = **`330`**
- **`severity`:** **`"moderate"`** (because `flexibleMinutesTrimmed` is `150`, which exceeds the `120` threshold for `"low"`, while fixed and minimum targets remain fully protected).

```ts
const sampleRescueEvent: WeekRescueEvent = {
  id: "rsc-001",
  weekStartDate: "2026-10-12",
  triggerType: "missed_session",
  triggerSummary: "Missed 2h Macroeconomics Policy Essay session on Tuesday evening.",
  effectiveDate: "2026-10-14",   // Wednesday
  effectiveMinute: 480,          // 08:00
  affectedActivityIds: ["act-essay"],
  sourceScheduleVersion: 2,
  status: "pending",
  createdAt: "2026-10-13T16:00:00Z",
  options: [
    {
      id: "opt-trim-flex",
      label: "Protect Friday essay, trim hobby & extra reading",
      summary: "Moves 2h of essay writing to Wednesday and Thursday, trims guitar practice by 1h, and holds Media Theory at your 2-chapter minimum.",
      strategy: "trim_flexible",
      isFullyFeasible: true,
      recoveryCost: {
        minutesAddedToRemainingWeek: 120,
        freeTimeReducedMinutes: 30,
        restDayMinutesAdded: 0,
        lateEveningMinutesAdded: 0,
        flexibleMinutesTrimmed: 150, // 90m above-minimum reading + 60m guitar
        minimumTargetShortfallMinutes: 0,
        fixedTargetShortfallMinutes: 0,
        unresolvedShortfallMinutes: 0,
        fixedCommitmentsTouched: 0,
        severity: "moderate",
        costScore: 330,
        goalAdjustments: [
          {
            activityId: "act-essay",
            activityTitle: "Macroeconomics Policy Essay",
            targetMode: "fixed",
            beforeMinutes: 240,
            afterMinutes: 360,
            deltaMinutes: 120,
            deferredToNextWeekMinutes: 0,
            hitMinimum: true,
            explanation: "Fully recovered before Friday 18:00 deadline.",
          },
          {
            activityId: "act-reading",
            activityTitle: "Media Theory Readings",
            targetMode: "minimum",
            beforeMinutes: 180,
            afterMinutes: 90,
            deltaMinutes: -90,
            beforeUnits: 4,
            afterUnits: 2,
            deferredToNextWeekMinutes: 90,
            hitMinimum: true,
            explanation: "Protected 2-chapter minimum; 2 chapters deferred to next week.",
          },
          {
            activityId: "act-guitar",
            activityTitle: "Guitar Practice",
            targetMode: "flexible",
            beforeMinutes: 180,
            afterMinutes: 120,
            deltaMinutes: -60,
            deferredToNextWeekMinutes: 0,
            hitMinimum: true,
            explanation: "Trimmed 1h this week to free up calm study time.",
          },
        ],
      },
      diff: {
        addedSessions: [],
        removedSessionIds: [],
        movedSessions: [],
        shortenedSessions: [],
      },
      resultingSchedule: {} as WeeklySchedule, // Full snapshot populated by engine
    },
  ],
};
```

---

## 5. Validation Layer (Separated from Scheduling Logic)

Validation lives strictly in `src/lib/scheduler/validate.ts`. The scheduling engine assumes validated inputs — it never silently mutates or repairs malformed data.

```ts
export interface ValidationIssue {
  severity: "error" | "warning";
  code: string;
  field: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean; // true only when no issue has severity === "error"
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}
```

### Input Validation Rules (Errors block scheduling)

1. **Time zones:** `AvailabilitySettings.timezone` must be a valid IANA timezone (checked with `Intl.DateTimeFormat(undefined, { timeZone })`).
2. **Real calendar dates:** Parse `YYYY-MM-DD` strictly and reject impossible dates such as `"2026-02-30"`, `"2026-13-01"`, or `"2026-00-10"`. Confirm `weekStartDate` falls on Monday (`dayOfWeek === 0`).
3. **Date ordering:** `dueDate >= startDate` when `dueDate` is set; `recurrence.endDate >= recurrence.startDate` when `endDate` is set.
4. **Time ranges & durations:** Every `TimeRange` has integer values with `0 <= startMinute < endMinute <= 1440`. Reject negative or zero durations, negative buffers (`bufferBeforeMinutes`, `bufferAfterMinutes`, `defaultBreakMinutes`), and negative `maxWeeklyActivityMinutes` / `maxActivityMinutes`.
5. **Missing or duplicate weekdays:**
   - `AvailabilitySettings.dailyWindows` must contain **all 7 weekdays (`0..6`) exactly once** (no missing days, no duplicate days).
   - `RecurrenceRule.daysOfWeek` (when `pattern === "weekly"`) must be non-empty, valid `0..6` integers, with **no duplicates**.
   - `ActivityTarget.activeDays` (when provided) must be non-empty, valid `0..6` integers, with **no duplicates**.
6. **Recurrence rules:**
   - Reject `"weekly"` without `daysOfWeek`.
   - Every date in `excludedDates` must be a valid `YYYY-MM-DD` date.
   - If `endDate` is set, confirm at least one date in `[startDate, endDate]` matches the recurrence (warning if empty due to `excludedDates`).
7. **Overnight commitment pairs (one-off and recurring weekly):**
   - If `overnightLink` is present, verify **both** segments exist with the same `linkedOccurrenceId`, distinct segment identifiers (`segment: 1` and `segment: 2`), and matching `recurrence.pattern`.
   - **Midnight boundaries:** Segment 1 must have `timeRange.endMinute === 1440`; segment 2 must have `timeRange.startMinute === 0`.
   - **For `pattern === "once"`:** Segment 2's `recurrence.startDate` must be exactly one calendar day after segment 1's `recurrence.startDate`.
   - **For `pattern === "weekly"`:**
     - Segment 2's `daysOfWeek` must equal segment 1's `daysOfWeek` shifted forward by `(day + 1) % 7` (sorted uniquely, explicitly covering **Sunday `6` → Monday `0` rollover**).
     - Recurrence date windows must align: segment 2's `startDate` matches segment 1's `startDate` shifted by `+1` day, and if `endDate` is set, segment 2's `endDate` matches segment 1's `endDate` shifted by `+1` day.
     - Excluded dates align similarly (`excludedDate` on segment 1 corresponds to `excludedDate + 1 day` on segment 2).
   - Both segments must share the same `confirmed` state so half of an overnight shift is never active while the other half is unconfirmed.
8. **Targets & session sizing:**
   - `targetValue > 0`.
   - For `mode === "minimum"`: `0 < minimumValue <= targetValue`.
   - For `unit === "count"`: `estimatedMinutesPerUnit` is an integer `>= 5`.
   - `15 <= minSessionMinutes <= maxSessionMinutes <= 240`.
   - `priority` is an integer in `1..5`.
   - `isDeadlineBased === true` requires `dueDate`.
9. **Progress consistency:**
   - `completedMinutes`, `completedUnits`, `missedMinutes`, and every `DailyProgressEntry` value must be `>= 0` (`completedMinutes` and `missedMinutes` integers).
   - For `unit === "minutes"`, `completedUnits` must be `0`.
   - Every key in `completedByDate` must be a valid `YYYY-MM-DD` within that `weekStartDate` week.
   - `completedMinutes` must equal the sum of `completedByDate[*].completedMinutes`, and `completedUnits` must equal the sum of `completedByDate[*].completedUnits`.
   - `ActivityProgress.activityId` must reference an existing `Activity`.
10. **Availability windows & locks:**
    - No overlapping `usableWindows` within the same `DailyAvailabilityWindow`.
    - Every `FixedCommitment` must have `isLocked === true`. Unconfirmed timetable imports (`confirmed === false`) are excluded until reviewed and confirmed (emits a **warning**).
11. **Input conflict warnings (do NOT block scheduling):**
    - Two confirmed `FixedCommitment` entries overlapping on the same day → emit `warning` (`FIXED_COMMITMENT_OVERLAP`) so the student decides which to keep.

### Output Invariants (Verified before returning a schedule)

1. Every confirmed `FixedCommitment` and `ProtectedBreak` in the week appears identically in `sessions` with `isLocked: true`.
2. Zero overlaps between any two `activity` sessions, or between any `activity` session and any locked block or commitment buffer.
3. Minimum `defaultBreakMinutes` gap between consecutive `activity` sessions.
4. No newly scheduled or moved `activity` session starts before `(effectiveDate, effectiveMinute)`. Existing past, in-progress (crossing the cutoff), `completed`, `missed`, and `cancelled_by_student` sessions remain preserved in `sessions`, and unaffected future sessions are preserved whenever compatible with the active constraints and chosen recovery strategy.
5. For every active `Activity`, `scheduledMinutes + shortfallMinutes === remainingRequestedMinutes` (where `scheduledMinutes` includes preserved `scheduled` sessions plus newly placed sessions, and `remainingRequestedMinutes` is reconciled against `ActivityProgress.completedByDate` and any unmirrored `completed` sessions without double-counting).
6. Every `RecoveryOption` satisfies `recoveryCost.fixedCommitmentsTouched === 0`.
7. `sessions` sorted by `(date, timeRange.startMinute, id)`; `options` sorted by `(costScore, strategy, id)`.
8. `calculateCostScore` and `classifySeverity` match the stored `costScore` and `severity`.

---

## 6. Important Edge Cases

| Edge case | How the data model & engine handle it |
|---|---|
| **Two fixed commitments overlap** | Allowed in input with `FIXED_COMMITMENT_OVERLAP` warning; engine merges them as blocked time and never deletes either. |
| **Overnight shifts** (e.g. `22:00–02:00`) | Stored as two midnight-bounded records linked via `overnightLink.linkedOccurrenceId`; edited/deleted together. |
| **Zero free time all week** | Only locked blocks are placed; `remainingFreeMinutes = 0`; active goals appear in `shortfalls` (`insufficient_free_time`). |
| **Free gaps shorter than `minSessionMinutes`** | Engine refuses useless tiny fragments and emits `ShortfallItem` (`gap_too_small`). |
| **Deadline already passed** | Never scheduled in the past; emitted as overdue shortfall so the student can extend, complete, or archive. |
| **Two fixed targets compete** | Neither is silently trimmed; both report `fixed_target_conflict` and Week Rescue presents trade-off options. |
| **Minimum target already met** | `remainingMinimum = 0` (`hitMinimum: true`); only stretch hours above minimum enter Pass 3. |
| **Any scheduling input changed after Week Rescue** (timetable, availability, temporary blocked interval / active Week Rescue `blockedWindow`, goal, deadline, progress, or cutoff) | Full-input `constraintsFingerprint` mismatch rejects Undo/Re-apply (`stale_constraints`) and prompts recalculation so newer inputs are never overwritten. |
| **DST transitions** | All scheduling uses local `IsoDate` + `MinuteOfDay` in `AvailabilitySettings.timezone`; UTC `IsoTimestamp` is audit-only. |

---

## 7. Planned Module Structure (Pending Approval)

Once approved, the engine will be implemented cleanly with zero database or AWS dependencies:

```text
src/lib/scheduler/
├── types.ts         # Strict TypeScript types, discriminated unions, constants
├── validate.ts      # Pure input/output validation (separate from scheduling)
├── availability.ts  # Buffers, protected breaks, free-slot calculation
├── engine.ts        # Balanced multi-pass deterministic weekly scheduler
├── rescue.ts        # Week Rescue options, costScore & severity calculator
└── history.ts       # Versioned Undo / Re-apply with constraintsFingerprint checks
```

These types map cleanly to PostgreSQL tables (`fixed_commitments`, `activities`, `activity_progress`, `weekly_schedules`, `scheduled_sessions`, `week_rescue_events`, `schedule_history`) when the Amplify Gen 3 backend is added later.
