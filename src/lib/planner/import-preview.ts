/**
 * TrueWeek Planner — Pure Guest-to-Cloud Import Preview & Validation
 *
 * Browser-safe and server-safe. Never mutates localStorage, input objects, or
 * PostgreSQL. Validates every importable record against approved scheduler
 * rules and summarizes what will be imported (including non-UUID ID mapping).
 */

import type {
  Activity,
  FixedCommitment,
  IsoDate,
  ValidationIssue,
} from "../scheduler/types";
import {
  getDayOfWeek,
  isValidIsoDate,
  validateActivity,
  validateActivityProgress,
  validateAvailabilitySettings,
  validateFixedCommitments,
  validatePriorProgressTotals,
  validateSchedulingCutoff,
  validateTemporaryBlockedInterval,
} from "../scheduler/validate";
import type { PlannerWorkspaceState } from "./types";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export interface CloudPlanSummary {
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

export interface ImportPreviewSummary {
  valid: boolean;
  weekStartDate: string;
  timezone: string;
  availability: {
    usableDayCount: number;
    protectedBreakCount: number;
    maxWeeklyActivityMinutes: number;
    defaultBreakMinutes: number;
  };
  fixedCommitments: {
    totalRows: number;
    logicalCount: number;
    overnightPairCount: number;
    confirmedCount: number;
    unconfirmedCount: number;
  };
  activities: {
    total: number;
    activeCount: number;
    deadlineCount: number;
    countTargetCount: number;
  };
  progress: {
    weeklyRecordCount: number;
    priorTotalCount: number;
  };
  schedule: {
    present: boolean;
    version: number | null;
    isFullyFeasible: boolean | null;
    sessionCount: number;
    shortfallCount: number;
  };
  rescueEvents: {
    total: number;
    appliedCount: number;
    pendingCount: number;
  };
  history: {
    undoCount: number;
    redoCount: number;
  };
  nonUuidIdCount: number;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export function buildImportPreview(raw: unknown): ImportPreviewSummary {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const empty: ImportPreviewSummary = {
    valid: false,
    weekStartDate: "",
    timezone: "",
    availability: {
      usableDayCount: 0,
      protectedBreakCount: 0,
      maxWeeklyActivityMinutes: 0,
      defaultBreakMinutes: 0,
    },
    fixedCommitments: {
      totalRows: 0,
      logicalCount: 0,
      overnightPairCount: 0,
      confirmedCount: 0,
      unconfirmedCount: 0,
    },
    activities: {
      total: 0,
      activeCount: 0,
      deadlineCount: 0,
      countTargetCount: 0,
    },
    progress: {
      weeklyRecordCount: 0,
      priorTotalCount: 0,
    },
    schedule: {
      present: false,
      version: null,
      isFullyFeasible: null,
      sessionCount: 0,
      shortfallCount: 0,
    },
    rescueEvents: {
      total: 0,
      appliedCount: 0,
      pendingCount: 0,
    },
    history: {
      undoCount: 0,
      redoCount: 0,
    },
    nonUuidIdCount: 0,
    errors,
    warnings,
  };

  if (!isRecord(raw)) {
    errors.push({
      severity: "error",
      code: "invalid_workspace",
      field: "workspace",
      message: "Local planner data is missing or not a valid object.",
    });
    return empty;
  }

  const ws = raw as unknown as PlannerWorkspaceState;

  if (ws.schemaVersion !== 1) {
    errors.push({
      severity: "error",
      code: "unsupported_schema_version",
      field: "schemaVersion",
      message: `Unsupported local workspace version "${String(ws.schemaVersion)}". Expected version 1.`,
    });
  }

  if (!isValidIsoDate(ws.weekStartDate) || getDayOfWeek(ws.weekStartDate) !== 0) {
    errors.push({
      severity: "error",
      code: "invalid_week_start",
      field: "weekStartDate",
      message: "weekStartDate must be a valid Monday YYYY-MM-DD date.",
    });
  } else {
    empty.weekStartDate = ws.weekStartDate;
  }

  const nonUuidIds = new Set<string>();
  const trackId = (id: unknown) => {
    if (typeof id === "string" && id.trim().length > 0 && !isUuid(id)) {
      nonUuidIds.add(id);
    }
  };

  // Availability
  const availRes = validateAvailabilitySettings(ws.availability, "availability");
  errors.push(...availRes.errors);
  warnings.push(...availRes.warnings);
  if (isRecord(ws.availability)) {
    const daily = Array.isArray(ws.availability.dailyWindows)
      ? ws.availability.dailyWindows
      : [];
    const breaks = Array.isArray(ws.availability.protectedBreaks)
      ? ws.availability.protectedBreaks
      : [];
    breaks.forEach((brk) => trackId(brk?.id));
    empty.timezone = typeof ws.availability.timezone === "string" ? ws.availability.timezone : "";
    empty.availability = {
      usableDayCount: daily.filter(
        (d) => Array.isArray(d?.usableWindows) && d.usableWindows.length > 0
      ).length,
      protectedBreakCount: breaks.length,
      maxWeeklyActivityMinutes:
        typeof ws.availability.maxWeeklyActivityMinutes === "number"
          ? ws.availability.maxWeeklyActivityMinutes
          : 0,
      defaultBreakMinutes:
        typeof ws.availability.defaultBreakMinutes === "number"
          ? ws.availability.defaultBreakMinutes
          : 0,
    };
  }

  // Fixed commitments
  const commitments: FixedCommitment[] = Array.isArray(ws.fixedCommitments)
    ? ws.fixedCommitments
    : [];
  if (!Array.isArray(ws.fixedCommitments)) {
    errors.push({
      severity: "error",
      code: "invalid_commitments",
      field: "fixedCommitments",
      message: "fixedCommitments must be an array.",
    });
  } else {
    const fixRes = validateFixedCommitments(
      commitments,
      isValidIsoDate(ws.weekStartDate) ? ws.weekStartDate : undefined
    );
    errors.push(...fixRes.errors);
    warnings.push(...fixRes.warnings);

    const logical = new Set<string>();
    const overnightLinks = new Set<string>();
    for (const c of commitments) {
      if (!isRecord(c)) continue;
      trackId(c.id);
      if (c.isLocked !== true) {
        errors.push({
          severity: "error",
          code: "commitment_not_locked",
          field: `fixedCommitments.${String(c.id)}`,
          message: `Fixed commitment "${String(c.title)}" must remain locked.`,
        });
      }
      if (c.overnightLink?.linkedOccurrenceId) {
        trackId(c.overnightLink.linkedOccurrenceId);
        overnightLinks.add(c.overnightLink.linkedOccurrenceId);
        logical.add(`overnight:${c.overnightLink.linkedOccurrenceId}`);
      } else {
        logical.add(c.id);
      }
    }

    empty.fixedCommitments = {
      totalRows: commitments.length,
      logicalCount: logical.size,
      overnightPairCount: overnightLinks.size,
      confirmedCount: commitments.filter((c) => c?.confirmed === true).length,
      unconfirmedCount: commitments.filter((c) => c?.confirmed === false).length,
    };
  }

  // Activities
  const activities: Activity[] = Array.isArray(ws.activities) ? ws.activities : [];
  const activitiesById = new Map<string, Activity>();
  if (!Array.isArray(ws.activities)) {
    errors.push({
      severity: "error",
      code: "invalid_activities",
      field: "activities",
      message: "activities must be an array.",
    });
  } else {
    activities.forEach((act, idx) => {
      const actRes = validateActivity(act, `activities[${idx}]`);
      errors.push(...actRes.errors);
      warnings.push(...actRes.warnings);
      if (isRecord(act) && typeof act.id === "string") {
        trackId(act.id);
        if (activitiesById.has(act.id)) {
          errors.push({
            severity: "error",
            code: "duplicate_activity_id",
            field: `activities[${idx}].id`,
            message: `Duplicate activity ID "${act.id}".`,
          });
        } else {
          activitiesById.set(act.id, act);
        }
      }
    });

    empty.activities = {
      total: activities.length,
      activeCount: activities.filter((a) => a?.status === "active").length,
      deadlineCount: activities.filter((a) => a?.isDeadlineBased === true).length,
      countTargetCount: activities.filter((a) => a?.target?.unit === "count").length,
    };
  }

  // Progress & prior totals
  const progress = Array.isArray(ws.progress) ? ws.progress : [];
  if (!Array.isArray(ws.progress)) {
    errors.push({
      severity: "error",
      code: "invalid_progress",
      field: "progress",
      message: "progress must be an array.",
    });
  } else {
    progress.forEach((entry, idx) => {
      trackId(entry?.id);
      const res = validateActivityProgress(entry, activitiesById, `progress[${idx}]`);
      errors.push(...res.errors);
      warnings.push(...res.warnings);
    });
  }

  const priorTotals = Array.isArray(ws.priorProgressTotals)
    ? ws.priorProgressTotals
    : [];
  if (!Array.isArray(ws.priorProgressTotals)) {
    errors.push({
      severity: "error",
      code: "invalid_prior_progress",
      field: "priorProgressTotals",
      message: "priorProgressTotals must be an array.",
    });
  } else {
    priorTotals.forEach((entry, idx) => {
      const res = validatePriorProgressTotals(
        entry,
        activitiesById,
        `priorProgressTotals[${idx}]`
      );
      errors.push(...res.errors);
      warnings.push(...res.warnings);
    });
  }

  empty.progress = {
    weeklyRecordCount: progress.length,
    priorTotalCount: priorTotals.length,
  };

  // Cutoff & temp blocks
  if (ws.cutoff !== undefined && ws.cutoff !== null) {
    const res = validateSchedulingCutoff(ws.cutoff, "cutoff");
    errors.push(...res.errors);
    warnings.push(...res.warnings);
  }
  if (ws.preRescueCutoff !== undefined && ws.preRescueCutoff !== null) {
    const res = validateSchedulingCutoff(ws.preRescueCutoff, "preRescueCutoff");
    errors.push(...res.errors);
    warnings.push(...res.warnings);
  }
  if (Array.isArray(ws.temporaryBlockedIntervals)) {
    ws.temporaryBlockedIntervals.forEach((interval, idx) => {
      const res = validateTemporaryBlockedInterval(
        interval,
        `temporaryBlockedIntervals[${idx}]`
      );
      errors.push(...res.errors);
      warnings.push(...res.warnings);
    });
  } else if (ws.temporaryBlockedIntervals !== undefined) {
    errors.push({
      severity: "error",
      code: "invalid_temp_blocks",
      field: "temporaryBlockedIntervals",
      message: "temporaryBlockedIntervals must be an array.",
    });
  }

  // Schedule
  if (ws.schedule !== null && ws.schedule !== undefined) {
    if (
      !isRecord(ws.schedule) ||
      !Array.isArray(ws.schedule.sessions) ||
      !Array.isArray(ws.schedule.freeSlots) ||
      !Array.isArray(ws.schedule.activitySummaries) ||
      !Array.isArray(ws.schedule.shortfalls) ||
      !isRecord(ws.schedule.summary)
    ) {
      errors.push({
        severity: "error",
        code: "invalid_schedule",
        field: "schedule",
        message: "Saved weekly schedule is malformed.",
      });
    } else {
      trackId(ws.schedule.id);
      empty.schedule = {
        present: true,
        version: typeof ws.schedule.version === "number" ? ws.schedule.version : null,
        isFullyFeasible:
          typeof ws.schedule.summary.isFullyFeasible === "boolean"
            ? ws.schedule.summary.isFullyFeasible
            : null,
        sessionCount: ws.schedule.sessions.length,
        shortfallCount: ws.schedule.shortfalls.length,
      };
    }
  }

  // Rescue events
  const rescueEvents = Array.isArray(ws.rescueEvents) ? ws.rescueEvents : [];
  if (!Array.isArray(ws.rescueEvents)) {
    errors.push({
      severity: "error",
      code: "invalid_rescue_events",
      field: "rescueEvents",
      message: "rescueEvents must be an array.",
    });
  } else {
    rescueEvents.forEach((evt) => trackId(evt?.id));
    empty.rescueEvents = {
      total: rescueEvents.length,
      appliedCount: rescueEvents.filter((e) => e?.status === "applied").length,
      pendingCount: rescueEvents.filter((e) => e?.status === "pending").length,
    };
  }

  // History
  if (ws.history !== null && ws.history !== undefined) {
    if (
      !isRecord(ws.history) ||
      !Array.isArray(ws.history.undoStack) ||
      !Array.isArray(ws.history.redoStack)
    ) {
      errors.push({
        severity: "error",
        code: "invalid_history",
        field: "history",
        message: "Saved schedule history is malformed.",
      });
    } else {
      ws.history.undoStack.forEach((entry) => trackId(entry?.id));
      ws.history.redoStack.forEach((entry) => trackId(entry?.id));
      empty.history = {
        undoCount: ws.history.undoStack.length,
        redoCount: ws.history.redoStack.length,
      };
    }
  }

  empty.nonUuidIdCount = nonUuidIds.size;
  if (nonUuidIds.size > 0) {
    warnings.push({
      severity: "warning",
      code: "non_uuid_ids_mapped",
      field: "ids",
      message: `${nonUuidIds.size} local ${
        nonUuidIds.size === 1 ? "ID" : "IDs"
      } will be deterministically mapped to PostgreSQL UUIDs while preserving all relationships.`,
    });
  }

  empty.valid = errors.length === 0;
  return empty;
}
