/**
 * TrueWeek — Pure Missed-Session Recovery Classifier
 *
 * Zero Node.js APIs and type-only imports from `./types`, so it is safe in both
 * browser components and server/scheduler modules as the single source of truth
 * for distinguishing:
 * - `"unresolved"`               — missed and awaiting recovery
 * - `"rescheduled"`              — covered by an applied rescue option (scheduled)
 * - `"completed_after_recovery"` — covered by an applied rescue replacement now Done
 *
 * Handles exact session-level attribution without mutating or erasing original
 * missed-session history, without double-counting, and without DB migrations:
 *   1. `opt.diff.movedSessions` moving the exact missed session ID to an active
 *      destination slot present in the current schedule.
 *   2. `opt.diff.addedSessions` introducing replacement sessions for the same
 *      activity that are still present as active sessions in the current schedule.
 *
 * Aggregate-only fields (such as `goalAdjustments[].deltaMinutes`) are
 * intentionally NOT used for attribution because they cannot distinguish a
 * newly introduced replacement from an unrelated preserved session.
 */

import type {
  ActivityScheduledSession,
  EntityId,
  WeekRescueEvent,
  WeeklySchedule,
} from "./types";

export type MissedSessionRecoveryState =
  | "unresolved"
  | "rescheduled"
  | "completed_after_recovery";

function compareByChronology(
  a: ActivityScheduledSession,
  b: ActivityScheduledSession
): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.timeRange.startMinute !== b.timeRange.startMinute) {
    return a.timeRange.startMinute - b.timeRange.startMinute;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function classifyMissedSessions(
  schedule: WeeklySchedule,
  rescueEvents?: readonly WeekRescueEvent[],
  excludeEventId?: EntityId
): Map<EntityId, MissedSessionRecoveryState> {
  const result = new Map<EntityId, MissedSessionRecoveryState>();
  const currentById = new Map<EntityId, ActivityScheduledSession>();
  const missedById = new Map<EntityId, ActivityScheduledSession>();
  const missedSessions: ActivityScheduledSession[] = [];
  const activeByActivity = new Map<EntityId, ActivityScheduledSession[]>();

  for (const s of schedule.sessions) {
    if (s.sourceType !== "activity") continue;
    currentById.set(s.id, s);
    if (s.status === "missed") {
      missedById.set(s.id, s);
      missedSessions.push(s);
      result.set(s.id, "unresolved");
    } else if (s.status === "scheduled" || s.status === "completed") {
      const list = activeByActivity.get(s.sourceId) ?? [];
      list.push(s);
      activeByActivity.set(s.sourceId, list);
    }
  }

  if (missedSessions.length === 0 || !rescueEvents || rescueEvents.length === 0) {
    return result;
  }

  const appliedEvents = rescueEvents
    .filter(
      (evt) =>
        evt.status === "applied" &&
        Boolean(evt.appliedOptionId) &&
        (excludeEventId === undefined || evt.id !== excludeEventId)
    )
    .slice()
    .sort((a, b) => {
      const tA = a.resolvedAt ?? a.createdAt;
      const tB = b.resolvedAt ?? b.createdAt;
      if (tA !== tB) return tA < tB ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  // Per-activity pools of replacement minutes (consumed at most once across missed sessions).
  const scheduledReplacementPool = new Map<EntityId, number>();
  const completedReplacementPool = new Map<EntityId, number>();
  const missedIdsCoveredByAppliedRescue = new Set<EntityId>();
  const seenAddedIds = new Set<EntityId>();
  const consumedDestIds = new Set<EntityId>();

  for (const evt of appliedEvents) {
    const opt = evt.options.find((o) => o.id === evt.appliedOptionId);
    if (!opt) continue;

    // Track missed session IDs covered by this applied rescue event.
    // Includes both sessions present as `missed` in `resultingSchedule` and
    // sessions explicitly moved in `opt.diff.movedSessions`.
    const coveredByThisEvent = new Set<EntityId>();
    for (const rs of opt.resultingSchedule?.sessions ?? []) {
      if (rs.sourceType === "activity" && rs.status === "missed") {
        coveredByThisEvent.add(rs.id);
        missedIdsCoveredByAppliedRescue.add(rs.id);
      }
    }

    // Signal 1: direct 1-to-1 move match from `opt.diff.movedSessions`
    // (handles shift-only options with zero `addedSessions`).
    for (const moved of opt.diff?.movedSessions ?? []) {
      const missedSess = missedById.get(moved.sessionId);
      if (!missedSess) continue;
      if (result.get(missedSess.id) !== "unresolved") continue;
      coveredByThisEvent.add(missedSess.id);
      missedIdsCoveredByAppliedRescue.add(missedSess.id);

      const candidates = activeByActivity.get(missedSess.sourceId) ?? [];
      const dest = candidates.find(
        (c) =>
          c.id !== missedSess.id &&
          !consumedDestIds.has(c.id) &&
          c.date === moved.toDate &&
          c.timeRange.startMinute === moved.toRange.startMinute &&
          c.timeRange.endMinute === moved.toRange.endMinute
      );
      if (!dest) continue;

      consumedDestIds.add(dest.id);
      result.set(
        missedSess.id,
        dest.status === "completed" ? "completed_after_recovery" : "rescheduled"
      );
    }

    // Signal 2: replacement sessions explicitly introduced by `opt.diff.addedSessions`.
    // Require the replacement session to still exist as scheduled/completed in the current schedule.
    for (const added of opt.diff?.addedSessions ?? []) {
      if (added.sourceType !== "activity" || seenAddedIds.has(added.id)) continue;
      if (consumedDestIds.has(added.id)) continue;
      const currentCopy = currentById.get(added.id);
      if (!currentCopy) continue;
      seenAddedIds.add(added.id);

      if (currentCopy.status === "completed") {
        consumedDestIds.add(added.id);
        completedReplacementPool.set(
          added.sourceId,
          (completedReplacementPool.get(added.sourceId) ?? 0) + currentCopy.durationMinutes
        );
      } else if (currentCopy.status === "scheduled") {
        consumedDestIds.add(added.id);
        scheduledReplacementPool.set(
          added.sourceId,
          (scheduledReplacementPool.get(added.sourceId) ?? 0) + currentCopy.durationMinutes
        );
      }
    }
  }

  // Match remaining covered missed sessions chronologically against replacement pools.
  const orderedMissed = missedSessions.slice().sort(compareByChronology);
  for (const s of orderedMissed) {
    if (result.get(s.id) !== "unresolved") continue;
    if (!missedIdsCoveredByAppliedRescue.has(s.id)) continue;

    const compPool = completedReplacementPool.get(s.sourceId) ?? 0;
    const schedPool = scheduledReplacementPool.get(s.sourceId) ?? 0;

    if (compPool >= s.durationMinutes) {
      completedReplacementPool.set(s.sourceId, compPool - s.durationMinutes);
      result.set(s.id, "completed_after_recovery");
    } else if (compPool + schedPool >= s.durationMinutes) {
      const fromComp = Math.min(compPool, s.durationMinutes);
      completedReplacementPool.set(s.sourceId, compPool - fromComp);
      scheduledReplacementPool.set(
        s.sourceId,
        schedPool - (s.durationMinutes - fromComp)
      );
      result.set(s.id, "rescheduled");
    }
  }

  return result;
}
