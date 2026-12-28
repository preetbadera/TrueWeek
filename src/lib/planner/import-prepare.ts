/**
 * TrueWeek Planner — Server-Only Deterministic UUID Mapping for Import & CRUD
 *
 * Maps non-UUID local/sample IDs (e.g. `fix-econ`, `act-essay`, `rescue-...`)
 * into deterministic RFC-4122 v5-shaped UUIDs scoped by verified `userId` and
 * entity namespace so:
 *   1. Repeated imports by the same user produce identical UUIDs (idempotent).
 *   2. Different users importing the same sample preset get distinct UUIDs
 *      (zero cross-user PK collision even under privileged `amplify_admin`).
 *   3. All relationships (activities ↔ progress, overnight pairs, schedules ↔
 *      history, rescue events ↔ history, snapshots, and sessions) remain intact.
 *   4. Existing valid UUIDs pass through unchanged (lowercased).
 *
 * Also re-stamps imported schedule & history fingerprints after UUID remapping
 * when the original schedule fingerprint matched the pre-import inputs, so
 * Undo/Re-apply works seamlessly immediately after import.
 */

import { createHash } from "node:crypto";
import {
  isValidConstraintsFingerprint,
  safeComputeConstraintsFingerprint,
  stampScheduleWithFingerprint,
} from "../scheduler/history";
import type {
  Activity,
  ActivityProgress,
  ActivityWeeklySummary,
  AvailabilitySettings,
  FixedCommitment,
  PriorProgressTotals,
  ScheduledSession,
  ScheduleDiff,
  ScheduleHistoryEntry,
  ScheduleHistoryState,
  ShortfallItem,
  WeeklySchedule,
  WeekRescueEvent,
} from "../scheduler/types";
import type { PlannerWorkspaceState } from "./types";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ImportEntityNamespace =
  | "protected_break"
  | "fixed_commitment"
  | "overnight_link"
  | "activity"
  | "activity_progress"
  | "schedule"
  | "rescue_event"
  | "history_entry";

/**
 * Deterministically maps a raw ID to a PostgreSQL-compatible UUID scoped to
 * `(userId, namespace)`. Valid UUID inputs are normalized to lowercase.
 */
export function mapEntityIdToUuid(
  userId: string,
  namespace: ImportEntityNamespace,
  rawId: string
): string {
  if (UUID_RE.test(rawId)) {
    return rawId.toLowerCase();
  }

  const hash = createHash("sha256")
    .update(`trueweek-import-v1:${userId}:${namespace}:${rawId}`)
    .digest();

  const bytes = Uint8Array.from(hash.subarray(0, 16));
  // RFC-4122 version 5 nibble & variant bits (10xx)
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Buffer.from(bytes).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function mapAvailabilityIdsForUser(
  userId: string,
  availability: AvailabilitySettings
): AvailabilitySettings {
  return {
    ...availability,
    dailyWindows: availability.dailyWindows.map((d) => ({
      ...d,
      usableWindows: d.usableWindows.map((w) => ({ ...w })),
    })),
    protectedBreaks: availability.protectedBreaks.map((brk) => ({
      ...brk,
      id: mapEntityIdToUuid(userId, "protected_break", brk.id),
      recurrence: { ...brk.recurrence },
      timeRange: { ...brk.timeRange },
    })),
  };
}

export function mapFixedCommitmentsIdsForUser(
  userId: string,
  commitments: FixedCommitment[]
): FixedCommitment[] {
  return commitments.map((c) => ({
    ...c,
    id: mapEntityIdToUuid(userId, "fixed_commitment", c.id),
    recurrence: { ...c.recurrence },
    timeRange: { ...c.timeRange },
    overnightLink: c.overnightLink
      ? {
          linkedOccurrenceId: mapEntityIdToUuid(
            userId,
            "overnight_link",
            c.overnightLink.linkedOccurrenceId
          ),
          segment: c.overnightLink.segment,
        }
      : undefined,
  }));
}

export function mapActivitiesAndProgressIdsForUser(
  userId: string,
  activities: Activity[],
  progress: ActivityProgress[],
  priorTotals: PriorProgressTotals[]
): {
  activities: Activity[];
  progress: ActivityProgress[];
  priorProgressTotals: PriorProgressTotals[];
} {
  const actMap = new Map<string, string>();
  const mappedActivities = activities.map((act) => {
    const newId = mapEntityIdToUuid(userId, "activity", act.id);
    actMap.set(act.id, newId);
    return {
      ...act,
      id: newId,
      target: { ...act.target },
      preferences: { ...act.preferences },
    };
  });

  const mapActRef = (rawId: string) =>
    actMap.get(rawId) ?? mapEntityIdToUuid(userId, "activity", rawId);

  const mappedProgress = progress.map((p) => ({
    ...p,
    id: mapEntityIdToUuid(userId, "activity_progress", p.id),
    activityId: mapActRef(p.activityId),
    completedByDate: structuredClone(p.completedByDate),
  }));

  const mappedPrior = priorTotals.map((p) => ({
    ...p,
    activityId: mapActRef(p.activityId),
  }));

  return {
    activities: mappedActivities,
    progress: mappedProgress,
    priorProgressTotals: mappedPrior,
  };
}

export interface PreparedCloudImport {
  availability: AvailabilitySettings;
  fixedCommitments: FixedCommitment[];
  activities: Activity[];
  progress: ActivityProgress[];
  priorProgressTotals: PriorProgressTotals[];
  workspace: {
    weekStartDate: string;
    cutoff: PlannerWorkspaceState["cutoff"] | null;
    preRescueCutoff: PlannerWorkspaceState["preRescueCutoff"] | null;
    temporaryBlockedIntervals: PlannerWorkspaceState["temporaryBlockedIntervals"];
    needsRecalculation: boolean;
  };
  schedule: WeeklySchedule | null;
  rescueEvents: WeekRescueEvent[];
  history: ScheduleHistoryState | null;
  idMapSummary: {
    mappedCount: number;
  };
}

/**
 * Prepares a validated `PlannerWorkspaceState` for atomic PostgreSQL import,
 * remapping every entity ID and foreign key reference deterministically for
 * the verified `userId`. Never mutates the input object.
 */
export function prepareWorkspaceForCloudImport(
  userId: string,
  rawWorkspace: PlannerWorkspaceState,
  options?: {
    /**
     * When replacing an existing cloud schedule at version `V`, pass `V + 1`
     * so schedule versions remain strictly monotonic.
     */
    minimumScheduleVersion?: number;
  }
): PreparedCloudImport {
  const mappedIds = new Set<string>();
  const track = (raw: string, mapped: string) => {
    if (raw !== mapped) mappedIds.add(raw);
    return mapped;
  };

  // Pre-import fingerprint check (only re-stamp if original was already consistent)
  const preImportFpRes = safeComputeConstraintsFingerprint({
    weekStartDate: rawWorkspace.weekStartDate,
    availability: rawWorkspace.availability,
    fixedCommitments: rawWorkspace.fixedCommitments,
    activities: rawWorkspace.activities,
    progress: rawWorkspace.progress,
    priorProgressTotals: rawWorkspace.priorProgressTotals,
    cutoff: rawWorkspace.cutoff,
    temporaryBlockedIntervals: rawWorkspace.temporaryBlockedIntervals,
    rescueEvents: rawWorkspace.rescueEvents,
  });
  const preImportScheduleMatched =
    preImportFpRes.ok &&
    rawWorkspace.schedule !== null &&
    isValidConstraintsFingerprint(rawWorkspace.schedule.constraintsFingerprint) &&
    rawWorkspace.schedule.constraintsFingerprint === preImportFpRes.fingerprint;

  const availability: AvailabilitySettings = {
    ...rawWorkspace.availability,
    dailyWindows: rawWorkspace.availability.dailyWindows.map((d) => ({
      ...d,
      usableWindows: d.usableWindows.map((w) => ({ ...w })),
    })),
    protectedBreaks: rawWorkspace.availability.protectedBreaks.map((brk) => ({
      ...brk,
      id: track(brk.id, mapEntityIdToUuid(userId, "protected_break", brk.id)),
      recurrence: { ...brk.recurrence },
      timeRange: { ...brk.timeRange },
    })),
  };

  const breakMap = new Map<string, string>();
  rawWorkspace.availability.protectedBreaks.forEach((brk, i) => {
    breakMap.set(brk.id, availability.protectedBreaks[i].id);
  });

  const fixedMap = new Map<string, string>();
  const overnightMap = new Map<string, string>();
  const fixedCommitments: FixedCommitment[] = rawWorkspace.fixedCommitments.map(
    (c) => {
      const id = track(c.id, mapEntityIdToUuid(userId, "fixed_commitment", c.id));
      fixedMap.set(c.id, id);
      let overnightLink: FixedCommitment["overnightLink"];
      if (c.overnightLink) {
        const linkedOccurrenceId = track(
          c.overnightLink.linkedOccurrenceId,
          mapEntityIdToUuid(
            userId,
            "overnight_link",
            c.overnightLink.linkedOccurrenceId
          )
        );
        overnightMap.set(c.overnightLink.linkedOccurrenceId, linkedOccurrenceId);
        overnightLink = {
          linkedOccurrenceId,
          segment: c.overnightLink.segment,
        };
      }
      return {
        ...c,
        id,
        recurrence: { ...c.recurrence },
        timeRange: { ...c.timeRange },
        overnightLink,
      };
    }
  );

  const actMap = new Map<string, string>();
  const activities: Activity[] = rawWorkspace.activities.map((act) => {
    const id = track(act.id, mapEntityIdToUuid(userId, "activity", act.id));
    actMap.set(act.id, id);
    return {
      ...act,
      id,
      target: { ...act.target },
      preferences: { ...act.preferences },
    };
  });

  const mapActRef = (rawId: string) =>
    actMap.get(rawId) ?? mapEntityIdToUuid(userId, "activity", rawId);

  const progress: ActivityProgress[] = rawWorkspace.progress.map((p) => ({
    ...p,
    id: track(p.id, mapEntityIdToUuid(userId, "activity_progress", p.id)),
    activityId: mapActRef(p.activityId),
    completedByDate: structuredClone(p.completedByDate),
  }));

  const priorProgressTotals: PriorProgressTotals[] =
    rawWorkspace.priorProgressTotals.map((p) => ({
      ...p,
      activityId: mapActRef(p.activityId),
    }));

  const rescueMap = new Map<string, string>();
  const rawRescueIds = rawWorkspace.rescueEvents.map((e) => e.id);
  rawRescueIds.forEach((rawId) => {
    rescueMap.set(rawId, track(rawId, mapEntityIdToUuid(userId, "rescue_event", rawId)));
  });

  const scheduleId = rawWorkspace.schedule
    ? track(
        rawWorkspace.schedule.id,
        mapEntityIdToUuid(userId, "schedule", rawWorkspace.schedule.id)
      )
    : null;

  const remapSession = (s: ScheduledSession): ScheduledSession => {
    if (s.sourceType === "fixed_commitment") {
      return {
        ...s,
        timeRange: { ...s.timeRange },
        sourceId: fixedMap.get(s.sourceId) ?? s.sourceId,
        linkedOccurrenceId: s.linkedOccurrenceId
          ? overnightMap.get(s.linkedOccurrenceId) ?? s.linkedOccurrenceId
          : undefined,
      };
    }
    if (s.sourceType === "protected_break") {
      return {
        ...s,
        timeRange: { ...s.timeRange },
        sourceId: breakMap.get(s.sourceId) ?? s.sourceId,
      };
    }
    return {
      ...s,
      timeRange: { ...s.timeRange },
      sourceId: mapActRef(s.sourceId),
    };
  };

  const remapSummary = (item: ActivityWeeklySummary): ActivityWeeklySummary => ({
    ...item,
    activityId: mapActRef(item.activityId),
  });

  const remapShortfall = (item: ShortfallItem): ShortfallItem => ({
    ...item,
    activityId: mapActRef(item.activityId),
  });

  const remapSchedule = (
    sched: WeeklySchedule,
    forcedVersion?: number,
    stampFp?: string
  ): WeeklySchedule => {
    const base: WeeklySchedule = {
      ...sched,
      id: scheduleId ?? mapEntityIdToUuid(userId, "schedule", sched.id),
      version: forcedVersion ?? sched.version,
      sessions: sched.sessions.map(remapSession),
      freeSlots: sched.freeSlots.map((f) => ({
        ...f,
        timeRange: { ...f.timeRange },
      })),
      activitySummaries: sched.activitySummaries.map(remapSummary),
      shortfalls: sched.shortfalls.map(remapShortfall),
      summary: { ...sched.summary },
    };
    return stampFp ? stampScheduleWithFingerprint(base, stampFp) : base;
  };

  const remapDiff = (diff: ScheduleDiff): ScheduleDiff => ({
    addedSessions: diff.addedSessions.map((s) => ({
      ...s,
      timeRange: { ...s.timeRange },
      sourceId: mapActRef(s.sourceId),
    })),
    removedSessionIds: [...diff.removedSessionIds],
    movedSessions: diff.movedSessions.map((m) => ({
      ...m,
      fromRange: { ...m.fromRange },
      toRange: { ...m.toRange },
    })),
    shortenedSessions: diff.shortenedSessions.map((m) => ({ ...m })),
  });

  const rescueEvents: WeekRescueEvent[] = rawWorkspace.rescueEvents.map((evt) => ({
    ...evt,
    id: rescueMap.get(evt.id)!,
    affectedActivityIds: evt.affectedActivityIds.map(mapActRef),
    blockedWindow: evt.blockedWindow
      ? {
          ...evt.blockedWindow,
          timeRange: { ...evt.blockedWindow.timeRange },
        }
      : undefined,
    options: evt.options.map((opt) => ({
      ...opt,
      recoveryCost: {
        ...opt.recoveryCost,
        goalAdjustments: opt.recoveryCost.goalAdjustments.map((adj) => ({
          ...adj,
          activityId: mapActRef(adj.activityId),
        })),
      },
      diff: remapDiff(opt.diff),
      resultingSchedule: remapSchedule(opt.resultingSchedule),
    })),
  }));

  // Compute canonical post-UUID fingerprint so stamped schedule & history stay valid
  const postImportFpRes = safeComputeConstraintsFingerprint({
    weekStartDate: rawWorkspace.weekStartDate,
    availability,
    fixedCommitments,
    activities,
    progress,
    priorProgressTotals,
    cutoff: rawWorkspace.cutoff,
    temporaryBlockedIntervals: rawWorkspace.temporaryBlockedIntervals,
    rescueEvents,
  });

  const fallbackValidFp = postImportFpRes.ok
    ? postImportFpRes.fingerprint
    : rawWorkspace.schedule?.constraintsFingerprint ?? "";

  const isReplacingOlderCloudVersion =
    options?.minimumScheduleVersion !== undefined &&
    rawWorkspace.schedule !== null &&
    rawWorkspace.schedule.version < options.minimumScheduleVersion;

  let schedule: WeeklySchedule | null = null;
  let history: ScheduleHistoryState | null = null;
  let needsRecalculation = rawWorkspace.needsRecalculation;

  if (rawWorkspace.schedule) {
    const targetVersion = isReplacingOlderCloudVersion
      ? options!.minimumScheduleVersion!
      : rawWorkspace.schedule.version;

    const stampFp = postImportFpRes.ok
      ? postImportFpRes.fingerprint
      : isValidConstraintsFingerprint(rawWorkspace.schedule.constraintsFingerprint)
        ? rawWorkspace.schedule.constraintsFingerprint
        : undefined;

    if (stampFp) {
      schedule = remapSchedule(rawWorkspace.schedule, targetVersion, stampFp);
    }

    if (!preImportScheduleMatched) {
      needsRecalculation = true;
    }

    // When replacing a higher cloud version, rebase history cleanly onto the new
    // monotonic version so historical version pairs never violate monotonicity.
    if (isReplacingOlderCloudVersion) {
      history = {
        scheduleId: schedule!.id,
        undoStack: [],
        redoStack: [],
        maxEntries: 25,
      };
    } else if (rawWorkspace.history) {
      const remapEntry = (entry: ScheduleHistoryEntry): ScheduleHistoryEntry => {
        const mappedFp =
          postImportFpRes.ok &&
          entry.constraintsFingerprint === rawWorkspace.schedule?.constraintsFingerprint
            ? postImportFpRes.fingerprint
            : isValidConstraintsFingerprint(entry.constraintsFingerprint)
              ? entry.constraintsFingerprint
              : fallbackValidFp;
        return {
          ...entry,
          id: track(
            entry.id,
            mapEntityIdToUuid(userId, "history_entry", entry.id)
          ),
          scheduleId: schedule!.id,
          rescueEventId: entry.rescueEventId
            ? rescueMap.get(entry.rescueEventId)
            : undefined,
          constraintsFingerprint: mappedFp,
          beforeSnapshot: remapSchedule(entry.beforeSnapshot, undefined, mappedFp),
          afterSnapshot: remapSchedule(entry.afterSnapshot, undefined, mappedFp),
          diff: remapDiff(entry.diff),
        };
      };

      history = {
        scheduleId: schedule!.id,
        undoStack: rawWorkspace.history.undoStack.map(remapEntry),
        redoStack: rawWorkspace.history.redoStack.map(remapEntry),
        maxEntries: rawWorkspace.history.maxEntries ?? 25,
      };
    } else {
      history = {
        scheduleId: schedule!.id,
        undoStack: [],
        redoStack: [],
        maxEntries: 25,
      };
    }
  }

  return {
    availability,
    fixedCommitments,
    activities,
    progress,
    priorProgressTotals,
    workspace: {
      weekStartDate: rawWorkspace.weekStartDate,
      cutoff: rawWorkspace.cutoff ?? null,
      preRescueCutoff: rawWorkspace.preRescueCutoff ?? null,
      temporaryBlockedIntervals: rawWorkspace.temporaryBlockedIntervals.map(
        (i) => ({ ...i, timeRange: { ...i.timeRange } })
      ),
      needsRecalculation,
    },
    schedule,
    rescueEvents,
    history,
    idMapSummary: { mappedCount: mappedIds.size },
  };
}
