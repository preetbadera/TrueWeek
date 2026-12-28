/**
 * TrueWeek Step 8.3 — Transactional PostgreSQL Planner Repository Tests
 *
 * Runs against the REAL local Amplify Gen 3 backend (`http://localhost:3001`)
 * using `@aws-amplifygen3/db-js`, `pg`, and real local Amplify Auth users
 * verified via `createServerAuth().getUser()`.
 *
 * NEVER runs against production or any cloud backend (refuses non-loopback URLs).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { createServerAdmin, createServerAuth } from "@aws-amplifygen3/auth-js/server";
import { createClient } from "@aws-amplifygen3/backend-client-js";
import type { Pool } from "pg";
import type { ServerAuthState } from "../../src/lib/auth/validation";
import {
  createPlannerRepository,
  DEFAULT_HISTORY_MAX_ENTRIES,
} from "../../src/lib/db/planner-repository";
import { createAmplifyPgPool } from "../../src/lib/db/pool";
import type {
  Activity,
  ActivityProgress,
  AvailabilitySettings,
  FixedCommitment,
  PriorProgressTotals,
  ScheduleHistoryEntry,
  ScheduleHistoryState,
  WeeklySchedule,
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
      `Refusing to run local DB integration tests against non-loopback host: ${parsed.hostname}`
    );
  }
}

assertLoopbackOnly(LOCAL_BACKEND_URL);

const WEEK_START = "2026-12-28"; // Monday
const FP_V1 = `sha256:${"a".repeat(64)}`;
const FP_V2 = `sha256:${"b".repeat(64)}`;
const FP_V3 = `sha256:${"c".repeat(64)}`;

interface LocalTestUser {
  id: string;
  email: string;
  resolveAuth: () => Promise<ServerAuthState>;
}

async function createLocalTestUser(tag: string): Promise<LocalTestUser> {
  const email = `repo-test-${tag}-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.com`;
  const password = `RepoTest!${randomUUID().slice(0, 12)}`;
  const admin = createServerAdmin({ baseUrl: `${LOCAL_BACKEND_URL}/auth` });
  const created = await admin.createUser({
    email,
    password,
    name: `Test User ${tag.toUpperCase()}`,
  });
  if (created.error || !created.data.user?.id) {
    throw new Error(`Failed to create local test user: ${created.error?.message}`);
  }

  // Sign in via real /auth/sign-in/email to capture the genuine backend session cookie.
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
    throw new Error(`Local test sign-in failed with HTTP ${signInRes.status}`);
  }

  const rawCookieLine = signInRes.headers
    .getSetCookie()
    .find((line) => {
      const [pair] = line.split(";");
      const idx = pair.indexOf("=");
      return (
        idx > 0 &&
        pair.slice(0, idx).trim().endsWith("amplifygen3.session_token") &&
        pair.slice(idx + 1).length > 0
      );
    });
  if (!rawCookieLine) {
    throw new Error("Local test sign-in returned no session cookie.");
  }
  const cookieHeader = rawCookieLine.split(";")[0].trim();

  // Verify the backend client SDK is also happy with the local endpoint.
  const _client = createClient(LOCAL_BACKEND_URL, LOCAL_PUBLISHABLE_KEY);
  void _client;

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

function makeFixedCommitment(id: string): FixedCommitment {
  return {
    id,
    title: "Economics Seminar",
    type: "seminar",
    location: "Room 204",
    recurrence: {
      pattern: "weekly",
      daysOfWeek: [0, 2],
      startDate: WEEK_START,
    },
    timeRange: { startMinute: 600, endMinute: 690 },
    bufferBeforeMinutes: 10,
    bufferAfterMinutes: 10,
    source: "manual",
    confirmed: true,
    isLocked: true,
    createdAt: "2026-12-28T08:00:00.000Z",
    updatedAt: "2026-12-28T08:00:00.000Z",
  };
}

function makeOvernightPair(): [FixedCommitment, FixedCommitment, string] {
  const linkedOccurrenceId = randomUUID();
  const seg1: FixedCommitment = {
    id: randomUUID(),
    title: "Hospital Night Shift",
    type: "work_shift",
    recurrence: {
      pattern: "once",
      startDate: "2026-12-28",
    },
    timeRange: { startMinute: 1320, endMinute: 1440 },
    bufferBeforeMinutes: 15,
    bufferAfterMinutes: 0,
    overnightLink: { linkedOccurrenceId, segment: 1 },
    source: "manual",
    confirmed: true,
    isLocked: true,
    createdAt: "2026-12-28T08:00:00.000Z",
    updatedAt: "2026-12-28T08:00:00.000Z",
  };
  const seg2: FixedCommitment = {
    id: randomUUID(),
    title: "Hospital Night Shift",
    type: "work_shift",
    recurrence: {
      pattern: "once",
      startDate: "2026-12-29",
    },
    timeRange: { startMinute: 0, endMinute: 360 },
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 15,
    overnightLink: { linkedOccurrenceId, segment: 2 },
    source: "manual",
    confirmed: true,
    isLocked: true,
    createdAt: "2026-12-28T08:00:00.000Z",
    updatedAt: "2026-12-28T08:00:00.000Z",
  };
  return [seg1, seg2, linkedOccurrenceId];
}

function makeCountActivity(id: string): Activity {
  return {
    id,
    title: "Research Paper Draft",
    category: "project",
    description: "Literature review and draft sections",
    priority: 1,
    isDeadlineBased: true,
    startDate: WEEK_START,
    dueDate: "2027-01-03",
    dueMinute: 1200,
    target: {
      mode: "minimum",
      unit: "count",
      period: "total",
      targetValue: 6,
      minimumValue: 4,
      estimatedMinutesPerUnit: 45,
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

function makeSchedule(
  id: string,
  version: number,
  fingerprint: string,
  generatedBy: WeeklySchedule["generatedBy"] = "initial_plan",
  restoredFromVersion?: number
): WeeklySchedule {
  return {
    id,
    weekStartDate: WEEK_START,
    timezone: "Asia/Kolkata",
    version,
    constraintsFingerprint: fingerprint,
    sessions: [],
    freeSlots: [],
    activitySummaries: [],
    shortfalls: [],
    summary: {
      totalUsableMinutes: 5880,
      fixedCommitmentMinutes: 180,
      commitmentBufferMinutes: 40,
      protectedBreakMinutes: 420,
      scheduledActivityMinutes: 270,
      remainingFreeMinutes: 4970,
      totalShortfallMinutes: 0,
      isFullyFeasible: true,
    },
    generatedAt: "2026-12-28T08:05:00.000Z",
    generatedBy,
    restoredFromVersion,
  };
}

function makeRescueEvent(
  id: string,
  sourceScheduleVersion: number,
  status: WeekRescueEvent["status"] = "pending"
): WeekRescueEvent {
  return {
    id,
    weekStartDate: WEEK_START,
    triggerType: "unplanned_commitment",
    triggerSummary: "Unexpected family errand on Tuesday afternoon",
    effectiveDate: "2026-12-29",
    effectiveMinute: 780,
    affectedActivityIds: [],
    blockedWindow: {
      date: "2026-12-29",
      timeRange: { startMinute: 840, endMinute: 960 },
      reason: "Family errand",
    },
    sourceScheduleVersion,
    options: [],
    status,
    createdAt: "2026-12-28T08:10:00.000Z",
  };
}

function makeHistoryEntry(
  schedule: WeeklySchedule,
  beforeSnapshot: WeeklySchedule,
  rescueEventId?: string
): ScheduleHistoryEntry {
  return {
    id: randomUUID(),
    scheduleId: schedule.id,
    weekStartDate: schedule.weekStartDate,
    actionType: rescueEventId ? "apply_week_rescue" : "recalculate",
    fromVersion: beforeSnapshot.version,
    toVersion: schedule.version,
    summary: rescueEventId ? "Applied Week Rescue" : "Recalculated schedule",
    rescueEventId,
    constraintsFingerprint: schedule.constraintsFingerprint,
    beforeSnapshot,
    afterSnapshot: schedule,
    diff: {
      addedSessions: [],
      removedSessionIds: [],
      movedSessions: [],
      shortenedSessions: [],
    },
    createdAt: "2026-12-28T08:12:00.000Z",
  };
}

describe("PostgreSQL planner repository (local Amplify Gen 3 backend)", () => {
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

  it("rejects unauthenticated and auth_unavailable calls before touching the DB pool", async () => {
    let poolRequested = false;
    const unauthRepo = createPlannerRepository({
      resolveAuth: async () => ({ status: "unauthenticated", user: null }),
      getPool: async () => {
        poolRequested = true;
        return pool;
      },
    });
    const r1 = await unauthRepo.getAvailabilitySettings();
    assert.equal(r1.ok, false);
    assert.equal(r1.error.code, "unauthenticated");
    assert.equal(poolRequested, false);

    const unavailableRepo = createPlannerRepository({
      resolveAuth: async () => ({
        status: "unavailable",
        user: null,
        message: "Backend down",
      }),
      getPool: async () => {
        poolRequested = true;
        return pool;
      },
    });
    const r2 = await unavailableRepo.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(r2.ok, false);
    assert.equal(r2.error.code, "auth_unavailable");
    assert.equal(poolRequested, false);
  });

  it("enforces strict input validation (UUIDs, Monday weekStartDate, isLocked, placeholder fingerprint)", async () => {
    const repoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
    });

    const badDate = await repoA.getWeekWorkspace("2026-12-29"); // Tuesday
    assert.equal(badDate.ok, false);
    assert.equal(badDate.error.code, "validation_failed");

    const badId = await repoA.deleteActivity("not-a-uuid");
    assert.equal(badId.ok, false);
    assert.equal(badId.error.code, "validation_failed");

    const badLock = await repoA.upsertFixedCommitment({
      ...makeFixedCommitment(randomUUID()),
      isLocked: false as unknown as true,
    });
    assert.equal(badLock.ok, false);
    assert.equal(badLock.error.code, "validation_failed");

    const emptyFp = await repoA.commitScheduleTransition({
      weekStartDate: WEEK_START,
      expectedVersion: null,
      schedule: makeSchedule(randomUUID(), 1, ""),
      history: {
        scheduleId: randomUUID(),
        undoStack: [],
        redoStack: [],
        maxEntries: DEFAULT_HISTORY_MAX_ENTRIES,
      },
    });
    assert.equal(emptyFp.ok, false);
    assert.equal(emptyFp.error.code, "validation_failed");
  });

  it("round-trips all 9 tables accurately and enforces full cross-user isolation between User A and User B", async () => {
    const repoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
    });
    const repoB = createPlannerRepository({
      resolveAuth: userB.resolveAuth,
      getPool: async () => pool,
    });

    const availA = makeAvailability();
    const fixA = makeFixedCommitment(randomUUID());
    const [seg1A, seg2A, linkedIdA] = makeOvernightPair();
    const actA = makeCountActivity(randomUUID());
    const progA: ActivityProgress = {
      id: randomUUID(),
      activityId: actA.id,
      weekStartDate: WEEK_START,
      completedByDate: {
        "2026-12-28": { completedMinutes: 112, completedUnits: 2.5 },
      },
      completedMinutes: 112,
      completedUnits: 2.5,
      missedMinutes: 15,
      updatedAt: "2026-12-28T08:00:00.000Z",
    };
    const priorA: PriorProgressTotals = {
      activityId: actA.id,
      priorCompletedMinutes: 67,
      priorCompletedUnits: 1.5,
    };

    assert.equal((await repoA.upsertAvailabilitySettings(availA)).ok, true);
    assert.equal((await repoA.upsertFixedCommitment(fixA)).ok, true);

    // Reject single-segment write for overnight pair
    const singleSeg = await repoA.upsertFixedCommitment(seg1A);
    assert.equal(singleSeg.ok, false);
    assert.equal(singleSeg.error.code, "validation_failed");

    // Atomic overnight pair write
    const pairRes = await repoA.upsertFixedCommitmentPair(seg1A, seg2A);
    assert.equal(pairRes.ok, true);

    // Reject deleting only one segment of an overnight pair
    const singleDel = await repoA.deleteFixedCommitment(seg1A.id);
    assert.equal(singleDel.ok, false);
    assert.equal(singleDel.error.code, "validation_failed");

    assert.equal((await repoA.upsertActivity(actA)).ok, true);

    const progRes = await repoA.upsertActivityProgress(progA);
    assert.equal(progRes.ok, true);
    if (progRes.ok) {
      assert.equal(typeof progRes.data.completedUnits, "number");
      assert.equal(progRes.data.completedUnits, 2.5);
      assert.equal(progRes.data.weekStartDate, WEEK_START);
    }

    const priorRes = await repoA.upsertPriorProgressTotals(WEEK_START, priorA);
    assert.equal(priorRes.ok, true);
    if (priorRes.ok) {
      assert.equal(priorRes.data.priorCompletedUnits, 1.5);
    }

    const schedIdA = randomUUID();
    const schedV1 = makeSchedule(schedIdA, 1, FP_V1, "initial_plan");
    const rescueA = makeRescueEvent(randomUUID(), 1, "applied");
    const commit1 = await repoA.commitScheduleTransition({
      weekStartDate: WEEK_START,
      expectedVersion: null,
      schedule: schedV1,
      history: {
        scheduleId: schedIdA,
        undoStack: [],
        redoStack: [],
        maxEntries: DEFAULT_HISTORY_MAX_ENTRIES,
      },
      rescueEvents: [rescueA],
      workspace: {
        cutoff: { effectiveDate: "2026-12-29", effectiveMinute: 780 },
        preRescueCutoff: null,
        temporaryBlockedIntervals: [],
        needsRecalculation: false,
      },
    });
    assert.equal(commit1.ok, true);

    // User A loads complete snapshot across all 9 tables
    const snapA = await repoA.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(snapA.ok, true);
    if (snapA.ok) {
      assert.equal(snapA.data.availability?.timezone, "Asia/Kolkata");
      assert.equal(snapA.data.fixedCommitments.length, 3);
      assert.equal(snapA.data.activities.length, 1);
      assert.equal(snapA.data.activities[0].dueDate, "2027-01-03");
      assert.equal(snapA.data.progress.length, 1);
      assert.equal(snapA.data.progress[0].completedUnits, 2.5);
      assert.equal(snapA.data.priorProgressTotals.length, 1);
      assert.equal(snapA.data.priorProgressTotals[0].priorCompletedUnits, 1.5);
      assert.equal(snapA.data.workspace?.needsRecalculation, false);
      assert.equal(snapA.data.schedule?.version, 1);
      assert.equal(snapA.data.rescueEvents.length, 1);
      assert.equal(snapA.data.history?.scheduleId, schedIdA);
    }

    // User B MUST see zero of User A's records
    const snapB = await repoB.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(snapB.ok, true);
    if (snapB.ok) {
      assert.equal(snapB.data.availability, null);
      assert.deepEqual(snapB.data.fixedCommitments, []);
      assert.deepEqual(snapB.data.activities, []);
      assert.deepEqual(snapB.data.progress, []);
      assert.deepEqual(snapB.data.priorProgressTotals, []);
      assert.equal(snapB.data.workspace, null);
      assert.equal(snapB.data.schedule, null);
      assert.deepEqual(snapB.data.rescueEvents, []);
      assert.equal(snapB.data.history, null);
    }

    // User B cannot delete, overwrite, or link against User A's IDs
    const delFixB = await repoB.deleteFixedCommitment(fixA.id);
    assert.equal(delFixB.ok, false);
    assert.equal(delFixB.error.code, "not_found");

    const delPairB = await repoB.deleteOvernightCommitmentPair(linkedIdA);
    assert.equal(delPairB.ok, false);
    assert.equal(delPairB.error.code, "not_found");

    const hijackFixB = await repoB.upsertFixedCommitment({
      ...fixA,
      title: "Hijacked",
    });
    assert.equal(hijackFixB.ok, false);
    assert.equal(hijackFixB.error.code, "conflict");

    const hijackActB = await repoB.upsertActivity({
      ...actA,
      title: "Hijacked Activity",
    });
    assert.equal(hijackActB.ok, false);
    assert.equal(hijackActB.error.code, "conflict");

    const hijackRescueB = await repoB.upsertWeekRescueEvent({
      ...rescueA,
      triggerSummary: "Hijacked Rescue",
    });
    assert.equal(hijackRescueB.ok, false);
    assert.equal(hijackRescueB.error.code, "conflict");

    const crossProgB = await repoB.upsertActivityProgress({
      ...progA,
      id: randomUUID(),
    });
    assert.equal(crossProgB.ok, false);
    assert.equal(crossProgB.error.code, "not_found");

    // Verify User A's original rows remained completely untouched
    const fixAfter = await repoA.listFixedCommitments();
    assert.equal(fixAfter.ok, true);
    if (fixAfter.ok) {
      const seminar = fixAfter.data.find((c) => c.id === fixA.id);
      assert.equal(seminar?.title, "Economics Seminar");
    }

    // Atomic overnight delete works for owning User A
    const delPairA = await repoA.deleteOvernightCommitmentPair(linkedIdA);
    assert.equal(delPairA.ok, true);
    if (delPairA.ok) {
      assert.equal(delPairA.data.deletedCount, 2);
    }
  });

  it("enforces optimistic concurrency, version monotonicity, and concurrent-write races", async () => {
    const repoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
    });

    const currentRes = await repoA.getWeeklySchedule(WEEK_START);
    assert.equal(currentRes.ok, true);
    assert.ok(currentRes.ok && currentRes.data);
    const schedV1 = currentRes.data;

    // Duplicate initial insert rejected
    const dupSchedId = randomUUID();
    const dupInit = await repoA.commitScheduleTransition({
      weekStartDate: WEEK_START,
      expectedVersion: null,
      schedule: makeSchedule(dupSchedId, 1, FP_V1),
      history: {
        scheduleId: dupSchedId,
        undoStack: [],
        redoStack: [],
        maxEntries: DEFAULT_HISTORY_MAX_ENTRIES,
      },
    });
    assert.equal(dupInit.ok, false);
    assert.equal(dupInit.error.code, "version_conflict");

    // Version skip rejected (1 -> 3)
    const skipRes = await repoA.commitScheduleTransition({
      weekStartDate: WEEK_START,
      expectedVersion: 1,
      schedule: makeSchedule(schedV1.id, 3, FP_V2, "recalculate"),
      history: {
        scheduleId: schedV1.id,
        undoStack: [],
        redoStack: [],
        maxEntries: DEFAULT_HISTORY_MAX_ENTRIES,
      },
    });
    assert.equal(skipRes.ok, false);
    assert.equal(skipRes.error.code, "version_conflict");

    // Valid concurrent race: two writers both try expectedVersion 1 -> 2
    const schedV2a = makeSchedule(schedV1.id, 2, FP_V2, "recalculate");
    const schedV2b = makeSchedule(schedV1.id, 2, FP_V3, "recalculate");
    const histV2a: ScheduleHistoryState = {
      scheduleId: schedV1.id,
      undoStack: [makeHistoryEntry(schedV2a, schedV1)],
      redoStack: [],
      maxEntries: DEFAULT_HISTORY_MAX_ENTRIES,
    };
    const histV2b: ScheduleHistoryState = {
      scheduleId: schedV1.id,
      undoStack: [makeHistoryEntry(schedV2b, schedV1)],
      redoStack: [],
      maxEntries: DEFAULT_HISTORY_MAX_ENTRIES,
    };

    const [r1, r2] = await Promise.all([
      repoA.commitScheduleTransition({
        weekStartDate: WEEK_START,
        expectedVersion: 1,
        schedule: schedV2a,
        history: histV2a,
      }),
      repoA.commitScheduleTransition({
        weekStartDate: WEEK_START,
        expectedVersion: 1,
        schedule: schedV2b,
        history: histV2b,
      }),
    ]);

    const successes = [r1, r2].filter((r) => r.ok);
    const conflicts = [r1, r2].filter(
      (r) => !r.ok && r.error.code === "version_conflict"
    );
    assert.equal(successes.length, 1);
    assert.equal(conflicts.length, 1);

    // Stale expectedVersion 1 fails explicitly with actualVersion 2
    const staleWrite = await repoA.commitScheduleTransition({
      weekStartDate: WEEK_START,
      expectedVersion: 1,
      schedule: makeSchedule(schedV1.id, 2, FP_V2, "recalculate"),
      history: histV2a,
    });
    assert.equal(staleWrite.ok, false);
    assert.equal(staleWrite.error.code, "version_conflict");
    assert.equal(staleWrite.error.actualVersion, 2);
  });

  it("rolls back ALL tables atomically if a failure occurs mid-transaction", async () => {
    const repoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
    });

    const beforeSnap = await repoA.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(beforeSnap.ok, true);
    assert.ok(beforeSnap.ok && beforeSnap.data.schedule && beforeSnap.data.history);

    const prevSchedule = beforeSnap.data.schedule;
    const prevVersion = prevSchedule.version;
    const prevHistoryCount =
      beforeSnap.data.history.undoStack.length +
      beforeSnap.data.history.redoStack.length;
    const prevRescueCount = beforeSnap.data.rescueEvents.length;
    const prevNeedsRecalc = beforeSnap.data.workspace?.needsRecalculation;

    const failingRepo = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
      __internalBeforeHistoryWriteForTest: async () => {
        throw new Error("Simulated mid-transaction crash");
      },
    });

    const nextSchedule = makeSchedule(
      prevSchedule.id,
      prevVersion + 1,
      FP_V3,
      "week_rescue"
    );
    const newRescue = makeRescueEvent(randomUUID(), prevVersion, "applied");
    const nextHistory: ScheduleHistoryState = {
      scheduleId: prevSchedule.id,
      undoStack: [
        ...beforeSnap.data.history.undoStack,
        makeHistoryEntry(nextSchedule, prevSchedule, newRescue.id),
      ],
      redoStack: [],
      maxEntries: DEFAULT_HISTORY_MAX_ENTRIES,
    };

    const failRes = await failingRepo.commitScheduleTransition({
      weekStartDate: WEEK_START,
      expectedVersion: prevVersion,
      schedule: nextSchedule,
      history: nextHistory,
      rescueEvents: [newRescue],
      workspace: {
        cutoff: { effectiveDate: "2026-12-30", effectiveMinute: 900 },
        preRescueCutoff: { effectiveDate: "2026-12-29", effectiveMinute: 780 },
        temporaryBlockedIntervals: [],
        needsRecalculation: true,
      },
    });

    assert.equal(failRes.ok, false);
    assert.equal(failRes.error.code, "database_error");

    // Verify NOTHING from the failed transaction persisted in ANY table
    const afterSnap = await repoA.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(afterSnap.ok, true);
    if (afterSnap.ok) {
      assert.equal(afterSnap.data.schedule?.version, prevVersion);
      assert.equal(
        afterSnap.data.schedule?.constraintsFingerprint,
        prevSchedule.constraintsFingerprint
      );
      assert.equal(afterSnap.data.rescueEvents.length, prevRescueCount);
      assert.equal(
        (afterSnap.data.history?.undoStack.length ?? 0) +
          (afterSnap.data.history?.redoStack.length ?? 0),
        prevHistoryCount
      );
      assert.equal(
        afterSnap.data.workspace?.needsRecalculation,
        prevNeedsRecalc
      );
    }
  });
});
