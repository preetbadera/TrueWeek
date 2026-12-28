/**
 * TrueWeek Planner — Client-Only localStorage Persistence
 *
 * Strictly browser-safe. Never imported by Server Components or Server Actions.
 * Safely validates stored shape so missing, malformed, or outdated entries
 * never crash the workspace.
 */

import type { PlannerWorkspaceState } from "./types";

export const PLANNER_STORAGE_KEY = "trueweek.planner.workspace.v1";

export interface LoadWorkspaceResult {
  workspace: PlannerWorkspaceState | null;
  notice: string | null;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidStoredWorkspace(value: unknown): value is PlannerWorkspaceState {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== 1) return false;
  if (typeof value.weekStartDate !== "string" || !ISO_DATE_RE.test(value.weekStartDate)) {
    return false;
  }

  const avail = value.availability;
  if (!isRecord(avail)) return false;
  if (typeof avail.timezone !== "string" || avail.timezone.trim().length === 0) {
    return false;
  }
  if (!Array.isArray(avail.dailyWindows) || avail.dailyWindows.length !== 7) {
    return false;
  }
  if (!Array.isArray(avail.protectedBreaks)) return false;

  if (!Array.isArray(value.fixedCommitments)) return false;
  if (!Array.isArray(value.activities)) return false;
  if (!Array.isArray(value.progress)) return false;
  if (!Array.isArray(value.priorProgressTotals)) return false;
  if (!Array.isArray(value.temporaryBlockedIntervals)) return false;
  if (!Array.isArray(value.rescueEvents)) return false;

  if (value.schedule !== null && value.schedule !== undefined) {
    if (!isRecord(value.schedule)) return false;
    if (
      !Array.isArray(value.schedule.sessions) ||
      !Array.isArray(value.schedule.freeSlots) ||
      !Array.isArray(value.schedule.activitySummaries) ||
      !Array.isArray(value.schedule.shortfalls) ||
      !isRecord(value.schedule.summary)
    ) {
      return false;
    }
  }

  if (value.history !== null && value.history !== undefined) {
    if (!isRecord(value.history)) return false;
    if (
      !Array.isArray(value.history.undoStack) ||
      !Array.isArray(value.history.redoStack)
    ) {
      return false;
    }
  }

  return true;
}

export function loadWorkspaceFromStorage(): LoadWorkspaceResult {
  if (typeof window === "undefined") {
    return { workspace: null, notice: null };
  }

  try {
    const raw = window.localStorage.getItem(PLANNER_STORAGE_KEY);
    if (!raw) {
      return { workspace: null, notice: null };
    }

    const parsed: unknown = JSON.parse(raw);
    if (!isValidStoredWorkspace(parsed)) {
      return {
        workspace: null,
        notice:
          "Saved workspace data was outdated or incomplete, so a fresh sample week was loaded.",
      };
    }

    return {
      workspace: {
        ...parsed,
        schedule: parsed.schedule ?? null,
        history: parsed.history ?? null,
        needsRecalculation: Boolean(parsed.needsRecalculation),
      },
      notice: null,
    };
  } catch {
    return {
      workspace: null,
      notice:
        "Could not read saved workspace data from browser storage. A fresh sample week was loaded.",
    };
  }
}

export function saveWorkspaceToStorage(workspace: PlannerWorkspaceState): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(PLANNER_STORAGE_KEY, JSON.stringify(workspace));
    return true;
  } catch {
    return false;
  }
}

export function clearWorkspaceStorage(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(PLANNER_STORAGE_KEY);
  } catch {
    // Ignore storage access errors in restricted browser contexts.
  }
}
