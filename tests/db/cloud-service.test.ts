/**
 * TrueWeek Step 8.4 — Dual-Mode Cloud Planner Service Integration Tests
 *
 * Tests `createCloudPlannerService()` against the REAL local Amplify Gen 3
 * backend (`http://localhost:3001` / PostgreSQL 17) using real local Auth users
 * verified via `createServerAuth().getUser()`.
 *
 * NEVER runs against production or any cloud backend (refuses non-loopback URLs).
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
import { createSampleWeekWorkspace } from "../../src/lib/planner/format";
import type {
  Activity,
  AvailabilitySettings,
  FixedCommitment,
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
      `Refusing to run local cloud-service tests against non-loopback host: ${parsed.hostname}`
    );
  }
}

assertLoopbackOnly(LOCAL_BACKEND_URL);

const WEEK_START = "2026-12-28"; // Monday

interface LocalTestUser {
  id: string;
  email: string;
  resolveAuth: () => Promise<ServerAuthState>;
}

async function createLocalTestUser(tag: string): Promise<LocalTestUser> {
  const email = `cloud-svc-${tag}-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.com`;
  const password = `CloudSvc!${randomUUID().slice(0, 12)}`;
  const admin = createServerAdmin({ baseUrl: `${LOCAL_BACKEND_URL}/auth` });
  const created = await admin.createUser({
    email,
    password,
    name: `Cloud User ${tag.toUpperCase()}`,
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

function makeSeededAvailability(): AvailabilitySettings {
  return {
    timezone: "Asia/Kolkata",
    dailyWindows: ([0, 1, 2, 3, 4, 5, 6] as const).map((dayOfWeek) => ({
      dayOfWeek,
      usableWindows: [{ startMinute: 480, endMinute: 1320 }],
      isPreferredRestDay: dayOfWeek === 6,
    })),
    defaultBreakMinutes: 15,
    maxWeeklyActivityMinutes: 2400,
    lateEveningStartMinute: 1260,
    protectedBreaks: [
      {
        id: randomUUID(),
        label: "Dinner",
        recurrence: {
          pattern: "weekly",
          daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
          startDate: WEEK_START,
        },
        timeRange: { startMinute: 1170, endMinute: 1230 },
      },
    ],
    updatedAt: "2026-12-28T08:00:00.000Z",
  };
}

function makeSeededCommitment(): FixedCommitment {
  return {
    id: randomUUID(),
    title: "Sociology Lecture",
    type: "lecture",
    recurrence: {
      pattern: "weekly",
      daysOfWeek: [0, 2],
      startDate: WEEK_START,
    },
    timeRange: { startMinute: 600, endMinute: 660 },
    bufferBeforeMinutes: 10,
    bufferAfterMinutes: 10,
    source: "manual",
    confirmed: true,
    isLocked: true,
    createdAt: "2026-12-28T08:00:00.000Z",
    updatedAt: "2026-12-28T08:00:00.000Z",
  };
}

function makeSeededActivity(): Activity {
  return {
    id: randomUUID(),
    title: "Seminar Presentation Prep",
    category: "assignment",
    priority: 1,
    isDeadlineBased: true,
    startDate: WEEK_START,
    dueDate: "2027-01-02",
    dueMinute: 1080,
    target: {
      mode: "flexible",
      unit: "minutes",
      period: "weekly",
      targetValue: 180,
    },
    preferences: {
      minSessionMinutes: 30,
      maxSessionMinutes: 90,
      canSplit: true,
      preferredTimeOfDay: "morning",
      avoidRestDays: true,
    },
    status: "active",
    createdAt: "2026-12-28T08:00:00.000Z",
    updatedAt: "2026-12-28T08:00:00.000Z",
  };
}

describe("Dual-mode cloud planner service (local Amplify Gen 3 backend)", () => {
  let pool: Pool;
  let userA: LocalTestUser;
  let userB: LocalTestUser;

  before(async () => {
    pool = await createAmplifyPgPool({
      backendUrl: LOCAL_BACKEND_URL,
      local: true,
      max: 6,
    });
    userA = await createLocalTestUser("a");
    userB = await createLocalTestUser("b");
  });

  after(async () => {
    const admin = createServerAdmin({ baseUrl: `${LOCAL_BACKEND_URL}/auth` });
    if (userA) await admin.deleteUser({ userId: userA.id });
    if (userB) await admin.deleteUser({ userId: userB.id });
    if (pool) await pool.end();
  });

  it("keeps guest mode stateless with zero DB access and fails closed when auth is unavailable", async () => {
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
      resolveAuth: async () => ({ status: "unauthenticated", user: null }),
      repository: guestRepo,
    });

    const sample = createSampleWeekWorkspace(WEEK_START, "Asia/Kolkata");
    const guestPlan = await guestService.planWeek({
      weekStartDate: sample.weekStartDate,
      availability: sample.availability,
      fixedCommitments: sample.fixedCommitments,
      activities: sample.activities,
      progress: sample.progress,
      priorProgressTotals: sample.priorProgressTotals,
      temporaryBlockedIntervals: sample.temporaryBlockedIntervals,
      rescueEvents: sample.rescueEvents,
    });
    assert.equal(guestPlan.ok, true);
    if (guestPlan.ok) {
      assert.equal(guestPlan.persistence, "guest");
      assert.equal(guestPlan.schedule.version, 1);
    }
    assert.equal(dbCalled, false);

    // Auth backend unavailable MUST fail closed (never falls back to guest)
    const downService = createCloudPlannerService({
      resolveAuth: async () => ({
        status: "unavailable",
        user: null,
        message: "Auth down",
      }),
      repository: guestRepo,
    });
    const downPlan = await downService.planWeek({
      weekStartDate: sample.weekStartDate,
      availability: sample.availability,
      fixedCommitments: sample.fixedCommitments,
      activities: sample.activities,
    });
    assert.equal(downPlan.ok, false);
    if (!downPlan.ok) {
      assert.equal(downPlan.reason, "auth_unavailable");
    }
  });

  it("reports authenticated_pending_import without auto-importing local data or overwriting anything", async () => {
    const repoB = createPlannerRepository({
      resolveAuth: userB.resolveAuth,
      getPool: async () => pool,
    });
    const svcB = createCloudPlannerService({
      resolveAuth: userB.resolveAuth,
      repository: repoB,
    });

    const initial = await svcB.loadInitialPlannerState(WEEK_START);
    assert.equal(initial.cloudStatus.mode, "authenticated_pending_import");
    assert.equal(initial.initialCloudWorkspace, null);

    // Calling planWeek with guest sample data MUST NOT auto-import into Postgres
    const sample = createSampleWeekWorkspace(WEEK_START, "Asia/Kolkata");
    const res = await svcB.planWeek({
      weekStartDate: sample.weekStartDate,
      availability: sample.availability,
      fixedCommitments: sample.fixedCommitments,
      activities: sample.activities,
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.reason, "cloud_import_pending");
    }

    // Confirm ZERO rows were written for User B
    const snapB = await repoB.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(snapB.ok, true);
    if (snapB.ok) {
      assert.equal(snapB.data.availability, null);
      assert.equal(snapB.data.schedule, null);
      assert.deepEqual(snapB.data.activities, []);
    }
  });

  it("persists planWeek -> generateRescue -> applyRescue -> undo -> redo atomically with isolation and conflict checks", async () => {
    const repoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
    });
    const svcA = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: repoA,
    });
    const repoB = createPlannerRepository({
      resolveAuth: userB.resolveAuth,
      getPool: async () => pool,
    });
    const svcB = createCloudPlannerService({
      resolveAuth: userB.resolveAuth,
      repository: repoB,
    });

    // Seed User A's cloud inputs via repository (simulating an already-imported cloud account)
    assert.equal((await repoA.upsertAvailabilitySettings(makeSeededAvailability())).ok, true);
    assert.equal((await repoA.upsertFixedCommitment(makeSeededCommitment())).ok, true);
    assert.equal((await repoA.upsertActivity(makeSeededActivity())).ok, true);

    const initA = await svcA.loadInitialPlannerState(WEEK_START);
    assert.equal(initA.cloudStatus.mode, "authenticated_ready");
    assert.ok(initA.initialCloudWorkspace);

    const wsA = initA.initialCloudWorkspace;

    // 1. planWeek creates cloud v1 with UUID schedule id
    const planRes = await svcA.planWeek({
      weekStartDate: wsA.weekStartDate,
      availability: wsA.availability,
      fixedCommitments: wsA.fixedCommitments,
      activities: wsA.activities,
    });
    assert.equal(planRes.ok, true);
    assert.ok(planRes.ok);
    assert.equal(planRes.persistence, "cloud");
    assert.equal(planRes.schedule.version, 1);

    // 2. generateRescue persists a pending UUID event with deterministic options
    const pendingEvent: WeekRescueEvent = {
      id: "rescue-non-uuid-client-id",
      weekStartDate: WEEK_START,
      triggerType: "unplanned_commitment",
      triggerSummary: "Unexpected clinic appointment on Wednesday",
      effectiveDate: "2026-12-30",
      effectiveMinute: 540,
      affectedActivityIds: [],
      blockedWindow: {
        date: "2026-12-30",
        timeRange: { startMinute: 540, endMinute: 720 },
        reason: "Clinic visit",
      },
      sourceScheduleVersion: 1,
      options: [],
      status: "pending",
      createdAt: "2026-12-28T08:15:00.000Z",
    };

    const genRes = await svcA.generateRescue({
      currentSchedule: planRes.schedule,
      inputs: {
        weekStartDate: wsA.weekStartDate,
        availability: wsA.availability,
        fixedCommitments: wsA.fixedCommitments,
        activities: wsA.activities,
      },
      event: pendingEvent,
    });
    assert.equal(genRes.ok, true);
    assert.ok(genRes.ok);
    assert.equal(genRes.persistence, "cloud");
    assert.match(
      genRes.event.id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    assert.ok(genRes.event.options.length > 0);
    const chosenOptionId =
      genRes.recommendedOptionId ?? genRes.event.options[0].id;

    // 3. User B cannot apply User A's rescue event
    const crossApply = await svcB.applyRescue({
      currentSchedule: planRes.schedule,
      history: planRes.history,
      inputs: {
        weekStartDate: wsA.weekStartDate,
        availability: wsA.availability,
        fixedCommitments: wsA.fixedCommitments,
        activities: wsA.activities,
      },
      event: genRes.event,
      selectedOptionId: chosenOptionId,
    });
    assert.equal(crossApply.ok, false);
    if (!crossApply.ok) {
      assert.equal(crossApply.reason, "cloud_import_pending");
    }

    // 4. applyRescue atomically saves v2 + history + applied rescue event + cutoff
    const applyRes = await svcA.applyRescue({
      currentSchedule: planRes.schedule,
      history: planRes.history,
      inputs: {
        weekStartDate: wsA.weekStartDate,
        availability: wsA.availability,
        fixedCommitments: wsA.fixedCommitments,
        activities: wsA.activities,
      },
      event: genRes.event,
      selectedOptionId: chosenOptionId,
    });
    assert.equal(applyRes.ok, true);
    assert.ok(applyRes.ok);
    assert.equal(applyRes.persistence, "cloud");
    assert.equal(applyRes.schedule.version, 2);
    assert.equal(applyRes.history.undoStack.length, 1);

    // 5. Stale version conflict rejected cleanly (client claims v1 while cloud is v2)
    const staleRedo = await svcA.restoreSchedule(
      {
        history: planRes.history,
        currentSchedule: planRes.schedule,
        inputs: {
          weekStartDate: wsA.weekStartDate,
          availability: wsA.availability,
          fixedCommitments: wsA.fixedCommitments,
          activities: wsA.activities,
        },
        expectedVersion: 1,
      },
      "undo"
    );
    assert.equal(staleRedo.ok, false);
    if (!staleRedo.ok) {
      assert.equal(staleRedo.reason, "version_conflict");
    }

    // 6. Undo commits v3 and marks rescue event reverted
    const undoRes = await svcA.restoreSchedule(
      {
        history: applyRes.history,
        currentSchedule: applyRes.schedule,
        inputs: {
          weekStartDate: wsA.weekStartDate,
          availability: wsA.availability,
          fixedCommitments: wsA.fixedCommitments,
          activities: wsA.activities,
          rescueEvents: applyRes.rescueEvents,
        },
        expectedVersion: 2,
      },
      "undo"
    );
    assert.equal(undoRes.ok, true);
    assert.ok(undoRes.ok);
    assert.equal(undoRes.persistence, "cloud");
    assert.equal(undoRes.schedule.version, 3);
    assert.equal(undoRes.history.undoStack.length, 0);
    assert.equal(undoRes.history.redoStack.length, 1);
    assert.equal(undoRes.rescueEvents[0].status, "reverted");

    // 7. Database failure during Redo MUST NOT return ok:true or modify cloud v3
    const failingRepoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
      __internalBeforeHistoryWriteForTest: async () => {
        throw new Error("Simulated DB failure on redo");
      },
    });
    const failingSvcA = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: failingRepoA,
    });
    const failRedo = await failingSvcA.restoreSchedule(
      {
        history: undoRes.history,
        currentSchedule: undoRes.schedule,
        inputs: {
          weekStartDate: wsA.weekStartDate,
          availability: wsA.availability,
          fixedCommitments: wsA.fixedCommitments,
          activities: wsA.activities,
          rescueEvents: undoRes.rescueEvents,
        },
        expectedVersion: 3,
      },
      "redo"
    );
    assert.equal(failRedo.ok, false);
    if (!failRedo.ok) {
      assert.equal(failRedo.reason, "database_error");
    }

    const afterFailSnap = await repoA.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(afterFailSnap.ok, true);
    assert.ok(afterFailSnap.ok);
    assert.equal(afterFailSnap.data.schedule?.version, 3);
    assert.equal(afterFailSnap.data.rescueEvents[0].status, "reverted");

    // 8. Real Redo commits v4 and restores rescue status to applied
    const redoRes = await svcA.restoreSchedule(
      {
        history: undoRes.history,
        currentSchedule: undoRes.schedule,
        inputs: {
          weekStartDate: wsA.weekStartDate,
          availability: wsA.availability,
          fixedCommitments: wsA.fixedCommitments,
          activities: wsA.activities,
          rescueEvents: undoRes.rescueEvents,
        },
        expectedVersion: 3,
      },
      "redo"
    );
    assert.equal(redoRes.ok, true);
    assert.ok(redoRes.ok);
    assert.equal(redoRes.persistence, "cloud");
    assert.equal(redoRes.schedule.version, 4);
    assert.equal(redoRes.history.undoStack.length, 1);
    assert.equal(redoRes.history.redoStack.length, 0);
    assert.equal(redoRes.rescueEvents[0].status, "applied");

    // 9. Auth expiry after load: repository rejects with unauthenticated & service
    //    never writes to PostgreSQL or falls back to mutating User A's cloud data.
    const expiredRepo = createPlannerRepository({
      resolveAuth: async () => ({ status: "unauthenticated", user: null }),
      getPool: async () => pool,
    });
    const directReadAfterExpiry = await expiredRepo.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(directReadAfterExpiry.ok, false);
    if (!directReadAfterExpiry.ok) {
      assert.equal(directReadAfterExpiry.error.code, "unauthenticated");
    }
    const expiredSvc = createCloudPlannerService({
      resolveAuth: async () => ({ status: "unauthenticated", user: null }),
      repository: expiredRepo,
    });
    const expiredPlan = await expiredSvc.planWeek({
      weekStartDate: wsA.weekStartDate,
      availability: wsA.availability,
      fixedCommitments: wsA.fixedCommitments,
      activities: wsA.activities,
    });
    assert.equal(expiredPlan.ok, true);
    if (expiredPlan.ok) {
      assert.equal(expiredPlan.persistence, "guest");
    }
    // Verify User A's persisted cloud v4 schedule was completely untouched
    const verifySnapA = await repoA.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(verifySnapA.ok, true);
    assert.ok(verifySnapA.ok);
    assert.equal(verifySnapA.data.schedule?.version, 4);
  });
});
