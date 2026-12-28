/**
 * TrueWeek Step 8.9.12 — PostgreSQL Persistence & Parity Tests for Session Check-ins
 *
 * Tests `createCloudPlannerService()` and `createPlannerRepository()` against the
 * real local Amplify Gen 3 backend (`http://localhost:3001` / PostgreSQL 17).
 * Refuses non-loopback hosts.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { createServerAdmin, createServerAuth } from "@aws-amplifygen3/auth-js/server";
import type { Pool } from "pg";
import type { ServerAuthState } from "../../src/lib/auth/validation";
import { createPlannerRepository } from "../../src/lib/db/planner-repository";
import { createAmplifyPgPool } from "../../src/lib/db/pool";
import { createCloudPlannerService } from "../../src/lib/planner/cloud-service";
import type {
  Activity,
  ActivityScheduledSession,
  AvailabilitySettings,
  WeekRescueEvent,
} from "../../src/lib/scheduler/types";

const LOCAL_BACKEND_URL =
  process.env.AMPLIFY_BACKEND_URL?.trim() || "http://localhost:3001";
const LOCAL_PUBLISHABLE_KEY =
  process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY?.trim() || "hpk_v1.local";

function assertLoopbackOnly(url: string) {
  const parsed = new URL(url);
  if (
    parsed.hostname !== "localhost" &&
    parsed.hostname !== "127.0.0.1" &&
    parsed.hostname !== "::1"
  ) {
    throw new Error(
      `Refusing to run local session-checkin DB tests against non-loopback host: ${parsed.hostname}`
    );
  }
}

assertLoopbackOnly(LOCAL_BACKEND_URL);

// Use a past Monday so every generated session has strictly ended under server clock
const PAST_WEEK_START = "2026-10-12";
// Use a future Monday so every generated session is strictly upcoming under server clock
const FUTURE_WEEK_START = "2027-02-01";

async function createLocalTestUser(tag: string) {
  const email = `checkin-db-${tag}-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.com`;
  const password = `CheckIn!${randomUUID().slice(0, 12)}`;
  const admin = createServerAdmin({ baseUrl: `${LOCAL_BACKEND_URL}/auth` });
  const created = await admin.createUser({
    email,
    password,
    name: `Checkin User ${tag}`,
  });
  if (created.error || !created.data.user?.id) {
    throw new Error(`Failed to create test user: ${created.error?.message}`);
  }

  const signInRes = await fetch(`${LOCAL_BACKEND_URL}/auth/sign-in/email`, {
    method: "POST",
    headers: {
      apikey: LOCAL_PUBLISHABLE_KEY,
      "content-type": "application/json",
      origin: new URL(LOCAL_BACKEND_URL).origin,
    },
    body: JSON.stringify({ email, password }),
  });
  if (!signInRes.ok) {
    throw new Error(`Local sign-in failed: HTTP ${signInRes.status}`);
  }

  const cookieLine = signInRes.headers.getSetCookie().find((line) => {
    const [pair] = line.split(";");
    const idx = pair.indexOf("=");
    return (
      idx > 0 &&
      pair.slice(0, idx).trim().endsWith("amplifygen3.session_token") &&
      pair.slice(idx + 1).length > 0
    );
  });
  if (!cookieLine) throw new Error("No session cookie issued.");
  const cookieHeader = cookieLine.split(";")[0].trim();

  const resolveAuth = async (): Promise<ServerAuthState> => {
    const serverAuth = createServerAuth({
      baseUrl: `${LOCAL_BACKEND_URL}/auth`,
      publishableKey: LOCAL_PUBLISHABLE_KEY,
      cookies: cookieHeader,
    });
    const { data, error } = await serverAuth.getUser();
    if (error || !data?.user?.id) {
      return { status: "unauthenticated", user: null };
    }
    return {
      status: "authenticated",
      user: {
        id: data.user.id,
        email: data.user.email ?? null,
        name: data.user.name ?? null,
        emailVerified: Boolean(data.user.emailVerified),
        createdAt: data.user.created_at,
      },
    };
  };

  return { id: created.data.user.id, email, resolveAuth };
}

function makeAvailability(): AvailabilitySettings {
  return {
    timezone: "UTC",
    defaultBreakMinutes: 15,
    maxWeeklyActivityMinutes: 1500,
    lateEveningStartMinute: 1260,
    dailyWindows: ([0, 1, 2, 3, 4, 5, 6] as const).map((dayOfWeek) => ({
      dayOfWeek,
      usableWindows: [{ startMinute: 480, endMinute: 1140 }],
      isPreferredRestDay: dayOfWeek === 6,
    })),
    protectedBreaks: [],
    updatedAt: "2026-10-12T06:00:00Z",
  };
}

function makeEssayActivity(weekStartDate: string): Activity {
  return {
    id: randomUUID(),
    title: "Sociology Paper",
    category: "assignment",
    priority: 1,
    isDeadlineBased: true,
    dueDate:
      weekStartDate === PAST_WEEK_START ? "2026-10-18" : "2027-02-07",
    startDate: weekStartDate,
    target: {
      mode: "fixed",
      unit: "minutes",
      period: "weekly",
      targetValue: 120,
    },
    preferences: {
      minSessionMinutes: 60,
      maxSessionMinutes: 60,
      canSplit: true,
      preferredTimeOfDay: "morning",
      avoidRestDays: true,
    },
    status: "active",
    createdAt: "2026-10-12T06:00:00Z",
    updatedAt: "2026-10-12T06:00:00Z",
  };
}

describe("Step 8.9.12 — Cloud & Guest Session Check-in Persistence", () => {
  let pool: Pool;
  let user: Awaited<ReturnType<typeof createLocalTestUser>>;
  let futureUser: Awaited<ReturnType<typeof createLocalTestUser>>;

  before(async () => {
    pool = await createAmplifyPgPool({
      backendUrl: LOCAL_BACKEND_URL,
      local: true,
      max: 4,
    });
    user = await createLocalTestUser("alice");
    futureUser = await createLocalTestUser("bob");
  });

  after(async () => {
    const admin = createServerAdmin({ baseUrl: `${LOCAL_BACKEND_URL}/auth` });
    if (user?.id) await admin.deleteUser({ userId: user.id });
    if (futureUser?.id) await admin.deleteUser({ userId: futureUser.id });
    await pool?.end();
  });

  it("keeps guest markSessionStatus stateless with zero DB access", async () => {
    let dbCalled = false;
    const guestRepo = createPlannerRepository({
      resolveAuth: async () => {
        dbCalled = true;
        return { status: "unauthenticated", user: null };
      },
      getPool: async () => {
        dbCalled = true;
        return pool;
      },
    });
    const guestService = createCloudPlannerService({
      repository: guestRepo,
      resolveAuth: async () => ({ status: "unauthenticated", user: null }),
    });
    const availability = makeAvailability();
    const act = makeEssayActivity(PAST_WEEK_START);
    const plan = await guestService.planWeek({
      weekStartDate: PAST_WEEK_START,
      availability,
      fixedCommitments: [],
      activities: [act],
      progress: [],
      priorProgressTotals: [],
      temporaryBlockedIntervals: [],
      rescueEvents: [],
    });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.persistence, "guest");
    const sess = plan.schedule.sessions.find(
      (s): s is ActivityScheduledSession => s.sourceType === "activity"
    )!;
    const checked = await guestService.markSessionStatus({
      currentSchedule: plan.schedule,
      history: plan.history,
      inputs: {
        weekStartDate: PAST_WEEK_START,
        availability,
        fixedCommitments: [],
        activities: [act],
        progress: [],
        priorProgressTotals: [],
        temporaryBlockedIntervals: [],
        rescueEvents: [],
      },
      sessionId: sess.id,
      newStatus: "completed",
      now: { date: "2026-10-16", minute: 600 },
    });
    assert.equal(checked.ok, true);
    if (checked.ok) {
      assert.equal(checked.persistence, "guest");
      assert.equal(checked.progress[0]?.completedMinutes, 60);
    }
    assert.equal(dbCalled, false);
  });

  it("persists Done/Missed check-ins atomically in PostgreSQL and enforces server clock against future sessions", async () => {
    const repo = createPlannerRepository({
      resolveAuth: user.resolveAuth,
      getPool: async () => pool,
    });
    const service = createCloudPlannerService({
      repository: repo,
      resolveAuth: user.resolveAuth,
    });

    const availability = makeAvailability();
    const pastAct = makeEssayActivity(PAST_WEEK_START);

    // Seed past week in cloud via explicit import
    const seededPast = await repo.importOrReplaceWeekTransaction({
      mode: "import_if_empty",
      weekStartDate: PAST_WEEK_START,
      availability,
      fixedCommitments: [],
      activities: [pastAct],
      progress: [],
      priorProgressTotals: [],
      workspace: {
        temporaryBlockedIntervals: [],
        needsRecalculation: false,
      },
      schedule: null,
      rescueEvents: [],
      history: null,
    });
    assert.equal(seededPast.ok, true, seededPast.ok ? "" : `seededPast failed: ${seededPast.error.message}`);

    const planned = await service.planWeek({
      weekStartDate: PAST_WEEK_START,
      availability,
      fixedCommitments: [],
      activities: [pastAct],
      progress: [],
      priorProgressTotals: [],
      temporaryBlockedIntervals: [],
      rescueEvents: [],
    });
    assert.equal(planned.ok, true, planned.ok ? "" : `planned failed: ${planned.message}`);
    if (!planned.ok) return;
    assert.equal(planned.persistence, "cloud");

    const sessions = planned.schedule.sessions.filter(
      (s): s is ActivityScheduledSession => s.sourceType === "activity"
    );
    assert.equal(sessions.length, 2);

    // Mark first session Done in cloud (server clock is after 2026-10-12)
    const doneRes = await service.markSessionStatus({
      currentSchedule: planned.schedule,
      history: planned.history,
      inputs: {
        weekStartDate: PAST_WEEK_START,
        availability,
        fixedCommitments: [],
        activities: [pastAct],
        progress: [],
        priorProgressTotals: [],
        temporaryBlockedIntervals: [],
        rescueEvents: [],
      },
      sessionId: sessions[0].id,
      newStatus: "completed",
    });
    assert.equal(doneRes.ok, true, doneRes.ok ? "" : `doneRes failed: ${doneRes.message}`);
    if (!doneRes.ok) return;
    assert.equal(doneRes.persistence, "cloud");

    // Verify reload from DB carries exact completed status and completedByDate
    const reloaded = await repo.loadAuthenticatedWeekSnapshot(PAST_WEEK_START);
    assert.equal(reloaded.ok, true);
    if (!reloaded.ok) return;
    const savedSess = reloaded.data.schedule?.sessions.find(
      (s) => s.id === sessions[0].id
    ) as ActivityScheduledSession;
    assert.equal(savedSess.status, "completed");
    assert.equal(reloaded.data.progress.length, 1);
    assert.equal(reloaded.data.progress[0].completedMinutes, 60);

    // Mark second session Missed inside a Week Rescue event & verify Undo/Re-apply persists missedMinutes atomically
    const rescueEvent: WeekRescueEvent = {
      id: randomUUID(),
      weekStartDate: PAST_WEEK_START,
      triggerType: "missed_session",
      triggerSummary: "Missed second paper block",
      effectiveDate: "2026-10-16",
      effectiveMinute: 540,
      affectedActivityIds: [pastAct.id],
      sourceScheduleVersion: doneRes.schedule.version,
      options: [],
      status: "pending",
      createdAt: "2026-10-16T09:00:00Z",
    };

    const gen = await service.generateRescue({
      currentSchedule: doneRes.schedule,
      inputs: {
        weekStartDate: PAST_WEEK_START,
        availability,
        fixedCommitments: [],
        activities: [pastAct],
        progress: doneRes.progress,
        priorProgressTotals: [],
        temporaryBlockedIntervals: [],
        rescueEvents: [],
      },
      event: rescueEvent,
      missedSessionIds: [sessions[1].id],
    });
    assert.equal(gen.ok, true, gen.ok ? "" : `gen failed: ${gen.message}`);
    if (!gen.ok || !gen.recommendedOptionId) return;

    const applied = await service.applyRescue({
      currentSchedule: doneRes.schedule,
      history: doneRes.history,
      inputs: {
        weekStartDate: PAST_WEEK_START,
        availability,
        fixedCommitments: [],
        activities: [pastAct],
        progress: doneRes.progress,
        priorProgressTotals: [],
        temporaryBlockedIntervals: [],
        rescueEvents: [],
      },
      event: gen.event,
      selectedOptionId: gen.recommendedOptionId,
    });
    assert.equal(applied.ok, true, applied.ok ? "" : `applied failed: ${applied.message}`);
    if (!applied.ok) return;
    assert.equal(applied.progressUpdated, true);

    const afterApplySnap = await repo.loadAuthenticatedWeekSnapshot(PAST_WEEK_START);
    assert.equal(afterApplySnap.ok, true);
    if (!afterApplySnap.ok) return;
    assert.equal(afterApplySnap.data.progress[0].missedMinutes, 60);
    assert.equal(afterApplySnap.data.progress[0].completedMinutes, 60);

    // Undo in cloud reverts missedMinutes back to 0 while keeping completedMinutes = 60
    const undone = await service.restoreSchedule(
      {
        history: applied.history,
        currentSchedule: applied.schedule,
        inputs: {
          weekStartDate: PAST_WEEK_START,
          availability,
          fixedCommitments: [],
          activities: [pastAct],
          progress: applied.progress,
          priorProgressTotals: [],
          cutoff: applied.appliedCutoff,
          temporaryBlockedIntervals: [],
          rescueEvents: applied.rescueEvents,
        },
        expectedVersion: applied.schedule.version,
        previousCutoff: applied.previousCutoff,
      },
      "undo"
    );
    assert.equal(undone.ok, true, undone.ok ? "" : `undone failed: ${undone.reason}: ${undone.message}`);
    if (!undone.ok) return;

    const afterUndoSnap = await repo.loadAuthenticatedWeekSnapshot(PAST_WEEK_START);
    assert.equal(afterUndoSnap.ok, true);
    if (!afterUndoSnap.ok) return;
    assert.equal(afterUndoSnap.data.progress[0].missedMinutes, 0);
    assert.equal(afterUndoSnap.data.progress[0].completedMinutes, 60);
    const undoneSess = afterUndoSnap.data.schedule?.sessions.find(
      (s) => s.id === sessions[1].id
    ) as ActivityScheduledSession;
    assert.equal(undoneSess.status, "scheduled");

    // Redo in cloud restores missedMinutes = 60 and status = "missed" atomically
    const redone = await service.restoreSchedule(
      {
        history: undone.history,
        currentSchedule: undone.schedule,
        inputs: {
          weekStartDate: PAST_WEEK_START,
          availability,
          fixedCommitments: [],
          activities: [pastAct],
          progress: undone.progress,
          priorProgressTotals: [],
          cutoff: undone.cutoffUpdated ? undone.nextCutoff ?? undefined : undefined,
          temporaryBlockedIntervals: [],
          rescueEvents: undone.rescueEvents,
        },
        expectedVersion: undone.schedule.version,
        previousCutoff: applied.previousCutoff,
      },
      "redo"
    );
    assert.equal(
      redone.ok,
      true,
      redone.ok ? "" : `redone failed: ${redone.reason}: ${redone.message}`
    );
    if (!redone.ok) return;

    const afterRedoSnap = await repo.loadAuthenticatedWeekSnapshot(PAST_WEEK_START);
    assert.equal(afterRedoSnap.ok, true);
    if (!afterRedoSnap.ok) return;
    assert.equal(afterRedoSnap.data.progress[0].missedMinutes, 60);
    assert.equal(afterRedoSnap.data.progress[0].completedMinutes, 60);
    const redoneSess = afterRedoSnap.data.schedule?.sessions.find(
      (s) => s.id === sessions[1].id
    ) as ActivityScheduledSession;
    assert.equal(redoneSess.status, "missed");

    // Server clock enforcement: future session rejected even if caller lies about `now`
    const futureRepo = createPlannerRepository({
      resolveAuth: futureUser.resolveAuth,
      getPool: async () => pool,
    });
    const futureService = createCloudPlannerService({
      repository: futureRepo,
      resolveAuth: futureUser.resolveAuth,
    });
    const futureAct = makeEssayActivity(FUTURE_WEEK_START);
    const seededFuture = await futureRepo.importOrReplaceWeekTransaction({
      mode: "import_if_empty",
      weekStartDate: FUTURE_WEEK_START,
      availability,
      fixedCommitments: [],
      activities: [futureAct],
      progress: [],
      priorProgressTotals: [],
      workspace: {
        temporaryBlockedIntervals: [],
        needsRecalculation: false,
      },
      schedule: null,
      rescueEvents: [],
      history: null,
    });
    assert.equal(seededFuture.ok, true, seededFuture.ok ? "" : `seededFuture failed: ${seededFuture.error.message}`);

    const futurePlan = await futureService.planWeek({
      weekStartDate: FUTURE_WEEK_START,
      availability,
      fixedCommitments: [],
      activities: [futureAct],
      progress: [],
      priorProgressTotals: [],
      temporaryBlockedIntervals: [],
      rescueEvents: [],
    });
    assert.equal(futurePlan.ok, true, futurePlan.ok ? "" : `futurePlan failed: ${futurePlan.message}`);
    if (!futurePlan.ok) return;
    const futureSess = futurePlan.schedule.sessions.find(
      (s): s is ActivityScheduledSession => s.sourceType === "activity"
    )!;

    const cheatedCheckin = await futureService.markSessionStatus({
      currentSchedule: futurePlan.schedule,
      history: futurePlan.history,
      inputs: {
        weekStartDate: FUTURE_WEEK_START,
        availability,
        fixedCommitments: [],
        activities: [futureAct],
        progress: [],
        priorProgressTotals: [],
        temporaryBlockedIntervals: [],
        rescueEvents: [],
      },
      sessionId: futureSess.id,
      newStatus: "completed",
      now: { date: "2028-01-01", minute: 900 }, // spoofed client clock
    });
    assert.equal(cheatedCheckin.ok, false);
    if (!cheatedCheckin.ok) {
      assert.equal(cheatedCheckin.reason, "session_not_ended");
    }
  });

  it("rolls back progress and schedule atomically if commitScheduleTransition fails", async () => {
    const repo = createPlannerRepository({
      resolveAuth: user.resolveAuth,
      getPool: async () => pool,
    });
    const beforeSnap = await repo.loadAuthenticatedWeekSnapshot(PAST_WEEK_START);
    assert.equal(beforeSnap.ok, true);
    if (!beforeSnap.ok || !beforeSnap.data.schedule) return;

    const beforeVersion = beforeSnap.data.schedule.version;
    const beforeCompleted = beforeSnap.data.progress[0]?.completedMinutes ?? 0;

    // Pass mismatched weekStartDate in progress to force mid-transaction failure
    const failed = await repo.commitScheduleTransition({
      weekStartDate: PAST_WEEK_START,
      expectedVersion: beforeVersion,
      schedule: { ...beforeSnap.data.schedule, version: beforeVersion + 1 },
      history: beforeSnap.data.history!,
      progress: [
        {
          id: randomUUID(),
          activityId: beforeSnap.data.activities[0].id,
          weekStartDate: "2026-10-19", // intentional mismatch!
          completedByDate: {
            "2026-10-19": { completedMinutes: 999, completedUnits: 0 },
          },
          completedMinutes: 999,
          completedUnits: 0,
          missedMinutes: 0,
          updatedAt: "2026-10-19T12:00:00Z",
        },
      ],
      workspace: {
        temporaryBlockedIntervals: [],
        needsRecalculation: false,
      },
    });
    assert.equal(failed.ok, false);

    const afterSnap = await repo.loadAuthenticatedWeekSnapshot(PAST_WEEK_START);
    assert.equal(afterSnap.ok, true);
    if (!afterSnap.ok || !afterSnap.data.schedule) return;
    assert.equal(afterSnap.data.schedule.version, beforeVersion);
    assert.equal(afterSnap.data.progress[0]?.completedMinutes ?? 0, beforeCompleted);
  });
});
