/**
 * TrueWeek Planner — Client-Safe Shared Types & Action Contracts
 *
 * Reuses approved scheduling engine types via type-only imports only.
 * Never imports runtime modules from `src/lib/scheduler/*`.
 */

import type {
  Activity,
  ActivityCategory,
  ActivityProgress,
  AvailabilitySettings,
  EntityId,
  FixedCommitment,
  FixedCommitmentType,
  IsoDate,
  IsoTimestamp,
  PriorProgressTotals,
  ScheduleHistoryEntry,
  ScheduleHistoryState,
  SchedulingCutoff,
  TemporaryBlockedInterval,
  ValidationIssue,
  ValidationResult,
  WeeklySchedule,
  WeekRescueEvent,
} from "../scheduler/types";
import type {
  ProposedCommitment,
  SimulationSuccess,
} from "../scheduler/what-if";

export type {
  Activity,
  ActivityCategory,
  ActivityProgress,
  AvailabilitySettings,
  EntityId,
  FixedCommitment,
  FixedCommitmentType,
  IsoDate,
  IsoTimestamp,
  PriorProgressTotals,
  ScheduleHistoryEntry,
  ScheduleHistoryState,
  SchedulingCutoff,
  TemporaryBlockedInterval,
  ValidationIssue,
  ValidationResult,
  WeeklySchedule,
  WeekRescueEvent,
};

/**
 * Full client-side workspace state persisted locally for the first MVP.
 * Sent explicitly to stateless Server Actions on each scheduling/history operation.
 */
export interface PlannerWorkspaceState {
  schemaVersion: 1;
  weekStartDate: IsoDate;
  availability: AvailabilitySettings;
  fixedCommitments: FixedCommitment[];
  activities: Activity[];
  progress: ActivityProgress[];
  priorProgressTotals: PriorProgressTotals[];
  cutoff?: SchedulingCutoff;
  /**
   * Cutoff active right before the latest Week Rescue was applied, so Undo can
   * deterministically restore the pre-rescue state without server memory.
   */
  preRescueCutoff?: SchedulingCutoff | null;
  temporaryBlockedIntervals: TemporaryBlockedInterval[];
  rescueEvents: WeekRescueEvent[];
  schedule: WeeklySchedule | null;
  history: ScheduleHistoryState | null;
  /** True when the student edited constraints after the current schedule was generated. */
  needsRecalculation: boolean;
}

/** Serializable snapshot of all inputs used by the scheduler & fingerprint. */
export interface PlannerInputsPayload {
  weekStartDate: IsoDate;
  availability: AvailabilitySettings;
  fixedCommitments: FixedCommitment[];
  activities: Activity[];
  progress?: ActivityProgress[];
  priorProgressTotals?: PriorProgressTotals[];
  cutoff?: SchedulingCutoff;
  temporaryBlockedIntervals?: TemporaryBlockedInterval[];
  rescueEvents?: WeekRescueEvent[];
}

export interface DeadlineRiskSummary {
  optionId: EntityId;
  activityId: EntityId;
  activityTitle: string;
  dueDate: IsoDate;
  shortfallMinutes: number;
  targetMode: Activity["target"]["mode"];
}

// ---------------------------------------------------------------------------
// 1. Plan / Recalculate Week
// ---------------------------------------------------------------------------

export interface PlanWeekRequest extends PlannerInputsPayload {
  /** Present when recalculating an existing week so versions strictly advance. */
  previousSchedule?: WeeklySchedule | null;
  previousHistory?: ScheduleHistoryState | null;
  /**
   * Optional local date/time in `availability.timezone`. When inside the target
   * week, prevents generating any new sessions in elapsed time.
   */
  now?: {
    date: IsoDate;
    minute: number;
  };
  generatedBy?: "initial_plan" | "recalculate";
  generatedAt?: IsoTimestamp;
}

export type CloudPersistenceStatus =
  | { mode: "guest" }
  | {
      mode: "authenticated_ready";
      weekStartDate: IsoDate;
      hasSchedule: boolean;
      version: number | null;
    }
  | { mode: "authenticated_pending_import"; weekStartDate: IsoDate }
  | { mode: "auth_unavailable"; message: string }
  | { mode: "cloud_error"; message: string };

export interface ImportPreviewCloudInfo {
  exists: boolean;
  weekStartDate: IsoDate;
  hasAvailability: boolean;
  fixedCommitmentCount: number;
  logicalCommitmentCount: number;
  activityCount: number;
  progressCount: number;
  priorProgressCount: number;
  hasSchedule: boolean;
  scheduleVersion: number | null;
  rescueEventCount: number;
  historyEntryCount: number;
  needsRecalculation: boolean;
}

export type PreviewImportResponse =
  | {
      ok: true;
      preview: import("./import-preview").ImportPreviewSummary;
      cloud: ImportPreviewCloudInfo;
    }
  | {
      ok: false;
      reason:
        | "unauthenticated"
        | "auth_unavailable"
        | "validation_failed"
        | "database_error"
        | "internal_error";
      message: string;
    };

export interface ImportGuestPlanRequest {
  workspace: PlannerWorkspaceState;
  mode: "import_if_empty" | "replace_existing";
  confirmReplace?: boolean;
  expectedCloudVersion?: number | null;
}

export type ImportGuestPlanResponse =
  | {
      ok: true;
      workspace: PlannerWorkspaceState;
      cloudStatus: Extract<CloudPersistenceStatus, { mode: "authenticated_ready" }>;
      mappedIdCount: number;
      replacedExisting: boolean;
    }
  | {
      ok: false;
      reason:
        | "unauthenticated"
        | "auth_unavailable"
        | "validation_failed"
        | "conflict"
        | "version_conflict"
        | "confirmation_required"
        | "database_error"
        | "internal_error";
      message: string;
      preview?: import("./import-preview").ImportPreviewSummary;
    };

export type SavePlannerDataResponse<T> =
  | {
      ok: true;
      data: T;
      needsRecalculation: true;
    }
  | {
      ok: false;
      reason:
        | "unauthenticated"
        | "auth_unavailable"
        | "cloud_import_pending"
        | "validation_failed"
        | "conflict"
        | "database_error"
        | "internal_error";
      message: string;
    };

export type PlanWeekResponse =
  | {
      ok: true;
      schedule: WeeklySchedule;
      history: ScheduleHistoryState;
      /** Effective cutoff applied to produce this schedule (persisted so fingerprints match). */
      appliedCutoff?: SchedulingCutoff;
      warnings: ValidationIssue[];
      persistence?: "guest" | "cloud";
    }
  | {
      ok: false;
      reason:
        | "validation_failed"
        | "unauthenticated"
        | "auth_unavailable"
        | "cloud_import_pending"
        | "version_conflict"
        | "database_error"
        | "internal_error";
      message: string;
      validation?: ValidationResult;
    };

// ---------------------------------------------------------------------------
// 2. Generate Week Rescue Options
// ---------------------------------------------------------------------------

export interface GenerateRescueRequest {
  currentSchedule: WeeklySchedule;
  inputs: PlannerInputsPayload;
  event: WeekRescueEvent;
  existingRescueEvents?: WeekRescueEvent[];
  /** Explicit activity session IDs marked missed for this recovery event. */
  missedSessionIds?: EntityId[];
  generatedAt?: IsoTimestamp;
}

export type GenerateRescueResponse =
  | {
      ok: true;
      event: WeekRescueEvent;
      recommendedOptionId: EntityId | null;
      recommendationReason: string;
      deadlinesAtRisk: DeadlineRiskSummary[];
      hasFullyFeasibleOption: boolean;
      warnings: ValidationIssue[];
      persistence?: "guest" | "cloud";
    }
  | {
      ok: false;
      reason:
        | "validation_failed"
        | "stale_constraints"
        | "unauthenticated"
        | "auth_unavailable"
        | "cloud_import_pending"
        | "version_conflict"
        | "database_error"
        | "internal_error";
      message: string;
      validation?: ValidationResult;
    };

// ---------------------------------------------------------------------------
// 3. Apply Selected Week Rescue Option
// ---------------------------------------------------------------------------

export interface ApplyRescueRequest {
  currentSchedule: WeeklySchedule;
  history: ScheduleHistoryState;
  inputs: PlannerInputsPayload;
  /** Pending WeekRescueEvent containing the generated `options[]`. */
  event: WeekRescueEvent;
  selectedOptionId: EntityId;
  resolvedAt?: IsoTimestamp;
}

export type ApplyRescueResponse =
  | {
      ok: true;
      schedule: WeeklySchedule;
      history: ScheduleHistoryState;
      rescueEvents: WeekRescueEvent[];
      /** Updated progress list when missed-session minutes were committed. */
      progress: ActivityProgress[];
      progressUpdated: boolean;
      appliedCutoff: SchedulingCutoff;
      previousCutoff: SchedulingCutoff | null;
      entry: ScheduleHistoryEntry;
      persistence?: "guest" | "cloud";
    }
  | {
      ok: false;
      reason:
        | "invalid_state"
        | "validation_failed"
        | "version_conflict"
        | "stale_constraints"
        | "option_not_found"
        | "unauthenticated"
        | "auth_unavailable"
        | "cloud_import_pending"
        | "database_error"
        | "internal_error";
      message: string;
      validation?: ValidationResult;
    };

// ---------------------------------------------------------------------------
// 4. Safe Undo / Re-apply (Redo)
// ---------------------------------------------------------------------------

export interface RestoreScheduleRequest {
  history: ScheduleHistoryState;
  currentSchedule: WeeklySchedule;
  inputs: PlannerInputsPayload;
  expectedVersion: number;
  /**
   * Optional pre-rescue cutoff to restore when undoing a Week Rescue event
   * (e.g. `workspace.preRescueCutoff`).
   */
  previousCutoff?: SchedulingCutoff | null;
}

export type RestoreScheduleResponse =
  | {
      ok: true;
      schedule: WeeklySchedule;
      history: ScheduleHistoryState;
      rescueEvents: WeekRescueEvent[];
      /** Updated progress list when Undo/Re-apply reverted/re-applied missedMinutes. */
      progress: ActivityProgress[];
      progressUpdated: boolean;
      nextCutoff: SchedulingCutoff | null;
      cutoffUpdated: boolean;
      updatedRescueEventStatus?: {
        rescueEventId: EntityId;
        status: "reverted" | "applied";
      };
      persistence?: "guest" | "cloud";
    }
  | {
      ok: false;
      reason:
        | "stack_empty"
        | "validation_failed"
        | "version_conflict"
        | "stale_constraints"
        | "unauthenticated"
        | "auth_unavailable"
        | "cloud_import_pending"
        | "database_error"
        | "internal_error";
      message: string;
    };

// ---------------------------------------------------------------------------
// 5. Explicit Activity Session Check-in (Done / Missed)
// ---------------------------------------------------------------------------

export interface MarkSessionStatusRequest {
  currentSchedule: WeeklySchedule;
  history: ScheduleHistoryState | null;
  inputs: PlannerInputsPayload;
  sessionId: EntityId;
  newStatus: "completed" | "missed";
  /** Client's configured-timezone current local date/time (validated server-side). */
  now?: {
    date: IsoDate;
    minute: number;
  };
  updatedAt?: IsoTimestamp;
}

export type MarkSessionStatusResponse =
  | {
      ok: true;
      schedule: WeeklySchedule;
      history: ScheduleHistoryState;
      progress: ActivityProgress[];
      persistence?: "guest" | "cloud";
    }
  | {
      ok: false;
      reason:
        | "not_found"
        | "invalid_state"
        | "session_not_ended"
        | "validation_failed"
        | "version_conflict"
        | "stale_constraints"
        | "unauthenticated"
        | "auth_unavailable"
        | "cloud_import_pending"
        | "database_error"
        | "internal_error";
      message: string;
    };

// ---------------------------------------------------------------------------
// 6. Pure Server-Backed "Can I Say Yes?" Simulation (Read-Only)
// ---------------------------------------------------------------------------

export interface SimulateCommitmentRequest {
  /** Monday of the active week (YYYY-MM-DD). */
  weekStartDate: IsoDate;
  /** Hypothetical same-day commitment (server strips any unknown fields). */
  proposed: ProposedCommitment;
  /** Optional optimistic check against the baseline schedule version shown in UI. */
  expectedVersion?: number;
}

export type SimulateCommitmentResponse =
  | {
      ok: true;
      simulation: SimulationSuccess;
      baselineVersion: number;
      evaluatedAt: IsoTimestamp;
      persistence: "cloud";
    }
  | {
      ok: false;
      reason:
        | "unauthenticated"
        | "auth_unavailable"
        | "cloud_import_pending"
        | "stale_constraints"
        | "version_conflict"
        | "validation_failed"
        | "database_error"
        | "internal_error";
      message: string;
      validation?: ValidationResult;
    };
