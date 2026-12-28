/**
 * TrueWeek Scheduling Engine — Foundational Types & Constants
 *
 * Implements the approved discipline-agnostic data model from
 * `docs/architecture/data-model.md`. Pure types and constants only — no
 * database, authentication, AI, or AWS dependencies.
 */

// ---------------------------------------------------------------------------
// 3.1 Common Primitives
// ---------------------------------------------------------------------------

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
  /** Integer, inclusive, 0..1439. */
  startMinute: MinuteOfDay;
  /** Integer, exclusive, 1..1440 (must be > startMinute). */
  endMinute: MinuteOfDay;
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

/**
 * Temporary unavailable block treated as blocked scheduling time
 * (e.g. an active Week Rescue blockedWindow, illness, or surprise shift).
 */
export interface TemporaryBlockedInterval {
  date: IsoDate;
  timeRange: TimeRange;
  /** Only active intervals block scheduling time and enter ConstraintsFingerprint. */
  active: boolean;
  /** Presentation-only explanation (excluded from ConstraintsFingerprint). */
  reason?: string;
}

/** Local date/time cutoff used when scheduling or running Week Rescue. */
export interface SchedulingCutoff {
  effectiveDate: IsoDate;
  effectiveMinute: MinuteOfDay;
}

// ---------------------------------------------------------------------------
// 3.2 Availability, Breaks & Buffers
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// 3.3 Fixed Commitments (Never Moved Automatically)
// ---------------------------------------------------------------------------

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
  title: string;
  type: FixedCommitmentType;
  location?: string;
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

// ---------------------------------------------------------------------------
// 3.4 Activities, Goals, Targets & Progress
// ---------------------------------------------------------------------------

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
  /** Integer >= 0. */
  completedMinutes: number;
  /** >= 0 (must be 0 when target.unit === "minutes"). */
  completedUnits: number;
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
  /** Integer >= 0. */
  priorCompletedMinutes: number;
  /** >= 0 (must be 0 when target.unit === "minutes"). */
  priorCompletedUnits: number;
}

// ---------------------------------------------------------------------------
// 3.5 Strict Scheduled Sessions, Free Slots & Shortfalls
// ---------------------------------------------------------------------------

export type LockedSessionStatus = "scheduled" | "completed" | "cancelled_by_student";
export type ActivitySessionStatus =
  | "scheduled"
  | "completed"
  | "missed"
  | "cancelled_by_student";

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
  generatedBy:
    | "initial_plan"
    | "recalculate"
    | "week_rescue"
    | "manual_edit"
    | "undo"
    | "redo";
  /** Present when generatedBy === "undo" or "redo". */
  restoredFromVersion?: number;
}

// ---------------------------------------------------------------------------
// 3.7 Week Rescue Events, Recovery Options & Recovery Cost
// ---------------------------------------------------------------------------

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
  /** Open free-time minutes consumed compared to the pre-rescue schedule (>= 0). */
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

/** Configurable v1 heuristic weights for deterministic recovery cost scoring. */
export const RECOVERY_COST_WEIGHTS = {
  freeTimeReducedMinutes: 1,
  lateEveningMinutesAdded: 3,
  restDayMinutesAdded: 4,
  flexibleMinutesTrimmed: 2,
  minimumTargetShortfallMinutes: 10,
  fixedTargetShortfallMinutes: 25,
  otherShortfallMinutes: 15,
} as const;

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
  label: string;
  summary: string;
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
  /**
   * Optional extra unavailable window (e.g. sudden shift or sick afternoon).
   * Active state is derived from this event's status (active when applied, or during
   * candidate option generation) — never stored as a separate flag on blockedWindow.
   * When active, date and timeRange enter ConstraintsFingerprint; reason is excluded.
   */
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

// ---------------------------------------------------------------------------
// 3.8 Undo & Re-Apply History
// ---------------------------------------------------------------------------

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
      updatedRescueEventStatus?: {
        rescueEventId: EntityId;
        status: "reverted" | "applied";
      };
    }
  | {
      ok: false;
      reason: "stack_empty" | "version_conflict" | "stale_constraints";
      /** Friendly explanation instructing the UI to recalculate instead of overwriting. */
      message: string;
    };

// ---------------------------------------------------------------------------
// 5. Validation Types & Input Bundle
// ---------------------------------------------------------------------------

export interface ValidationIssue {
  severity: "error" | "warning";
  code: string;
  field: string;
  message: string;
}

export interface ValidationResult {
  /** True only when no issue has severity === "error". */
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface SchedulerInput {
  weekStartDate: IsoDate;
  availability: AvailabilitySettings;
  fixedCommitments: FixedCommitment[];
  activities: Activity[];
  progress?: ActivityProgress[];
  priorProgressTotals?: PriorProgressTotals[];
  cutoff?: SchedulingCutoff;
  temporaryBlockedIntervals?: TemporaryBlockedInterval[];
}
