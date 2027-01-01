/**
 * TrueWeek Step 8.9.41.3.2 — Cloud "Can I Say Yes?" Server Integration Tests
 *
 * Exercises `createCloudPlannerService().simulateCommitment()` and
 * `simulateCommitmentService()` against the REAL local Amplify Gen 3 backend
 * (PostgreSQL 17 + local Auth) using real authenticated test users and an
 * injectable `now: () => Date` server clock.
 *
 * NEVER runs against preview, production, or any non-loopback backend.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { createServerAdmin, createServerAuth } from "@aws-amplifygen3/auth-js/server";
import type { Pool } from "pg";
import type { ServerAuthState } from "../../src/lib/auth/validation";
import {
  createPlannerRepository,
  type PlannerRepository,
} from "../../src/lib/db/planner-repository";
import { createAmplifyPgPool } from "../../src/lib/db/pool";
import { createCloudPlannerService } from "../../src/lib/planner/cloud-service";
import { simulateCommitmentService } from "../../src/lib/planner/server-service";
import { createSampleWeekWorkspace } from "../../src/lib/planner/format";
import type { SimulateCommitmentRequest } from "../../src/lib/planner/types";
import type {
  AvailabilitySettings,
  FixedCommitment,
  IsoDate,
  WeeklySchedule,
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
      `Refusing to run local what-if cloud tests against non-loopback host: ${parsed.hostname}`
    );
  }
}

assertLoopbackOnly(LOCAL_BACKEND_URL);

const WEEK_START: IsoDate = "2027-02-01"; // Future Monday (avoids real wall-clock cutoff)
const SATURDAY: IsoDate = "2027-02-06"; // Saturday

interface LocalTestUser {
  id: string;
  email: string;
  resolveAuth: () => Promise<ServerAuthState>;
}

async function createLocalTestUser(tag: string): Promise<LocalTestUser> {
  const email = `whatif-${tag}-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.com`;
  const password = `WhatIf!${randomUUID().slice(0, 12)}`;
  const admin = createServerAdmin({ baseUrl: `${LOCAL_BACKEND_URL}/auth` });
  const created = await admin.createUser({
    email,
    password,
    name: `WhatIf User ${tag.toUpperCase()}`,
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

function makeSeededAvailability(timezone = "Asia/Kolkata"): AvailabilitySettings {
  return {
    timezone,
    dailyWindows: ([0, 1, 2, 3, 4, 5, 6] as const).map((dayOfWeek) => ({
      dayOfWeek,
      usableWindows: [{ startMinute: 480, endMinute: 1320 }], // 08:00–22:00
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
        timeRange: { startMinute: 1170, endMinute: 1230 }, // 19:30–20:30
      },
    ],
    updatedAt: "2027-02-01T02:00:00.000Z",
  };
}

function makeSeededCommitment(
  title: string,
  date: IsoDate,
  startMinute: number,
  endMinute: number
): FixedCommitment {
  return {
    id: randomUUID(),
    title,
    type: "lecture",
    recurrence: { pattern: "once", startDate: date },
    timeRange: { startMinute, endMinute },
    source: "manual",
    confirmed: true,
    isLocked: true,
    createdAt: "2027-02-01T02:00:00.000Z",
    updatedAt: "2027-02-01T02:00:00.000Z",
  };
}

async function dumpAllUserTables(pool: Pool, userId: string): Promise<string> {
  const tables = [
    ["availability_settings", "user_id"],
    ["fixed_commitments", "id"],
    ["activities", "id"],
    ["activity_progress", "id"],
    ["prior_progress_totals", "id"],
    ["week_workspaces", "week_start_date"],
    ["weekly_schedules", "id"],
    ["week_rescue_events", "id"],
    ["schedule_history_entries", "id"],
  ] as const;

  const snapshot: Record<string, unknown[]> = {};
  for (const [table, orderCol] of tables) {
    const res = await pool.query(
      `select * from public.${table} where user_id = $1 order by ${orderCol} asc`,
      [userId]
    );
    snapshot[table] = res.rows;
  }
  return JSON.stringify(snapshot);
}

function createReadOnlyRepoSpy(realRepo: PlannerRepository): PlannerRepository {
  return new Proxy(realRepo, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      const name = String(prop);
      if (name === "loadAuthenticatedWeekSnapshot") {
        return value.bind(target);
      }
      return () => {
        throw new Error(`Unexpected repository write/call during simulation: ${name}`);
      };
    },
  });
}

function createThrowingRepoSpy(): PlannerRepository {
  return new Proxy({} as PlannerRepository, {
    get(_target, prop) {
      return () => {
        throw new Error(`DB repository must not be touched (${String(prop)})`);
      };
    },
  });
}

async function seedUserWithPlan(
  pool: Pool,
  user: LocalTestUser,
  options?: {
    commitment?: FixedCommitment;
    timezone?: string;
    skipSchedule?: boolean;
  }
): Promise<{
  schedule: WeeklySchedule | null;
  repo: PlannerRepository;
  service: ReturnType<typeof createCloudPlannerService>;
}> {
  const repo = createPlannerRepository({
    resolveAuth: user.resolveAuth,
    getPool: async () => pool,
  });
  const baseWorkspace = createSampleWeekWorkspace(WEEK_START);
  const availability = makeSeededAvailability(options?.timezone ?? "Asia/Kolkata");
  const commitments = options?.commitment
    ? [options.commitment]
    : [makeSeededCommitment("Macroeconomics Lecture", WEEK_START, 600, 720)];

  const imported = await repo.importOrReplaceWeekTransaction({
    mode: "import_if_empty",
    weekStartDate: WEEK_START,
    availability,
    fixedCommitments: commitments,
    activities: baseWorkspace.activities.map((a) => ({
      ...a,
      id: randomUUID(),
      createdAt: "2027-02-01T02:00:00.000Z",
      updatedAt: "2027-02-01T02:00:00.000Z",
    })),
    progress: [],
    priorProgressTotals: [],
    workspace: {
      cutoff: null,
      preRescueCutoff: null,
      temporaryBlockedIntervals: [],
      needsRecalculation: options?.skipSchedule ? true : false,
    },
    schedule: null,
    rescueEvents: [],
    history: null,
  });
  if (!imported.ok) {
    throw new Error(`Seed import failed: ${imported.error.message}`);
  }

  // Deterministic clock: 2026-12-28 02:30 UTC = 2026-12-28 08:00 IST
  const service = createCloudPlannerService({
    resolveAuth: user.resolveAuth,
    repository: repo,
    now: () => new Date("2027-02-01T02:30:00.000Z"),
  });

  if (options?.skipSchedule) {
    return { schedule: null, repo, service };
  }

  const planned = await service.planWeek({
    weekStartDate: WEEK_START,
    availability,
    fixedCommitments: commitments,
    activities: imported.data.activities,
    progress: [],
    priorProgressTotals: [],
  });
  if (!planned.ok) {
    throw new Error(`Seed planWeek failed: ${planned.message}`);
  }
  return { schedule: planned.schedule, repo, service };
}

describe("Step 8.9.41.3.2 — Cloud simulateCommitment() integration", () => {
  let pool: Pool;
  let userA: LocalTestUser;
  let userB: LocalTestUser;
  let userEmpty: LocalTestUser;
  let userNoSchedule: LocalTestUser;
  let userBadTz: LocalTestUser;

  before(async () => {
    pool = await createAmplifyPgPool({
      backendUrl: LOCAL_BACKEND_URL,
      local: true,
      max: 6,
    });
    userA = await createLocalTestUser("a");
    userB = await createLocalTestUser("b");
    userEmpty = await createLocalTestUser("empty");
    userNoSchedule = await createLocalTestUser("nosched");
    userBadTz = await createLocalTestUser("badtz");
  });

  after(async () => {
    if (pool) {
      const ids = [userA?.id, userB?.id, userEmpty?.id, userNoSchedule?.id, userBadTz?.id].filter(
        Boolean
      );
      if (ids.length > 0) {
        for (const table of [
          "schedule_history_entries",
          "week_rescue_events",
          "weekly_schedules",
          "week_workspaces",
          "prior_progress_totals",
          "activity_progress",
          "activities",
          "fixed_commitments",
          "availability_settings",
        ]) {
          await pool.query(`delete from public.${table} where user_id = any($1::text[])`, [
            ids,
          ]);
        }
      }
      await pool.end();
    }
    const admin = createServerAdmin({ baseUrl: `${LOCAL_BACKEND_URL}/auth` });
    for (const user of [userA, userB, userEmpty, userNoSchedule, userBadTz]) {
      if (user?.id) await admin.deleteUser({ userId: user.id });
    }
  });

  it("rejects unauthenticated requests and fails closed when auth is unavailable with zero DB calls", async () => {
    const spyRepo = createThrowingRepoSpy();
    const unauthSvc = createCloudPlannerService({
      resolveAuth: async () => ({ status: "unauthenticated", user: null }),
      repository: spyRepo,
    });
    const unauthRes = await unauthSvc.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: {
        title: "Library shift",
        date: SATURDAY,
        timeRange: { startMinute: 780, endMinute: 960 },
      },
    });
    assert.equal(unauthRes.ok, false);
    if (!unauthRes.ok) {
      assert.equal(unauthRes.reason, "unauthenticated");
    }

    const outageSvc = createCloudPlannerService({
      resolveAuth: async () => ({
        status: "unavailable",
        user: null,
        message: "Auth backend unavailable.",
      }),
      repository: spyRepo,
    });
    const outageRes = await outageSvc.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: {
        title: "Library shift",
        date: SATURDAY,
        timeRange: { startMinute: 780, endMinute: 960 },
      },
    });
    assert.equal(outageRes.ok, false);
    if (!outageRes.ok) {
      assert.equal(outageRes.reason, "auth_unavailable");
    }
  });

  it("succeeds for authenticated user, detects own conflicts, isolates users, and writes zero DB rows", async () => {
    const seededA = await seedUserWithPlan(pool, userA, {
      commitment: makeSeededCommitment("Macroeconomics Lecture", WEEK_START, 600, 720), // Mon 10:00–12:00
    });
    await seedUserWithPlan(pool, userB, {
      commitment: makeSeededCommitment("Chemistry Lab", SATURDAY, 780, 960), // Sat 13:00–16:00 (User B only)
    });

    const beforeA = await dumpAllUserTables(pool, userA.id);
    const beforeB = await dumpAllUserTables(pool, userB.id);

    // Wrap real repo in a read-only spy that throws on ANY write method
    const readOnlyA = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: createReadOnlyRepoSpy(seededA.repo),
      now: () => new Date("2027-02-01T02:30:00.000Z"), // 08:00 IST
    });

    // Saturday 13:00–16:00 hits User B's lab, NOT User A's schedule
    const fitRes = await readOnlyA.simulateCommitment({
      weekStartDate: WEEK_START,
      expectedVersion: seededA.schedule!.version,
      proposed: {
        title: "Library shift",
        type: "work_shift",
        date: SATURDAY,
        timeRange: { startMinute: 780, endMinute: 960 },
      },
    });
    assert.equal(fitRes.ok, true);
    if (fitRes.ok) {
      assert.equal(fitRes.persistence, "cloud");
      assert.equal(fitRes.baselineVersion, seededA.schedule!.version);
      assert.equal(fitRes.evaluatedAt, "2027-02-01T02:30:00.000Z");
      assert.equal(fitRes.simulation.conflicts.length, 0);
      assert.equal(fitRes.simulation.proposed.title, "Library shift");
      assert.equal(fitRes.simulation.proposed.durationMinutes, 180);
    }

    // Monday 10:30–11:30 hits User A's Macroeconomics Lecture
    const conflictRes = await readOnlyA.simulateCommitment({
      weekStartDate: WEEK_START,
      expectedVersion: seededA.schedule!.version,
      proposed: {
        title: "Dentist",
        date: WEEK_START,
        timeRange: { startMinute: 630, endMinute: 690 },
      },
    });
    assert.equal(conflictRes.ok, true);
    if (conflictRes.ok) {
      assert.equal(conflictRes.simulation.fits, false);
      assert.equal(conflictRes.simulation.verdict, "cant_fit");
      assert.equal(conflictRes.simulation.conflicts[0]?.kind, "fixed_commitment");
      assert.equal(conflictRes.simulation.conflicts[0]?.title, "Macroeconomics Lecture");
    }

    // Confirm User B sees Chemistry Lab conflict on Saturday 13:00–16:00
    const svcB = createCloudPlannerService({
      resolveAuth: userB.resolveAuth,
      repository: createPlannerRepository({
        resolveAuth: userB.resolveAuth,
        getPool: async () => pool,
      }),
      now: () => new Date("2027-02-01T02:30:00.000Z"),
    });
    const userBConflict = await svcB.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: {
        title: "Extra shift",
        date: SATURDAY,
        timeRange: { startMinute: 840, endMinute: 900 },
      },
    });
    assert.equal(userBConflict.ok, true);
    if (userBConflict.ok) {
      assert.equal(userBConflict.simulation.fits, false);
      assert.equal(userBConflict.simulation.conflicts[0]?.title, "Chemistry Lab");
    }

    // Zero writes to ANY of the 9 tables for both users
    assert.equal(await dumpAllUserTables(pool, userA.id), beforeA);
    assert.equal(await dumpAllUserTables(pool, userB.id), beforeB);
  });

  it("rejects missing cloud data, missing baseline, stale baseline, version conflict, and tampered fingerprint", async () => {
    // 1. Empty user -> cloud_import_pending
    const emptySvc = createCloudPlannerService({
      resolveAuth: userEmpty.resolveAuth,
      repository: createPlannerRepository({
        resolveAuth: userEmpty.resolveAuth,
        getPool: async () => pool,
      }),
      now: () => new Date("2027-02-01T02:30:00.000Z"),
    });
    const emptyRes = await emptySvc.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: { date: SATURDAY, timeRange: { startMinute: 780, endMinute: 840 } },
    });
    assert.equal(emptyRes.ok, false);
    if (!emptyRes.ok) assert.equal(emptyRes.reason, "cloud_import_pending");

    // 2. Availability present but no baseline schedule -> stale_constraints
    const noSched = await seedUserWithPlan(pool, userNoSchedule, { skipSchedule: true });
    const noSchedRes = await noSched.service.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: { date: SATURDAY, timeRange: { startMinute: 780, endMinute: 840 } },
    });
    assert.equal(noSchedRes.ok, false);
    if (!noSchedRes.ok) assert.equal(noSchedRes.reason, "stale_constraints");

    // Use userA for version mismatch, needsRecalculation, and fingerprint tamper checks
    const repoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
    });
    const svcA = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: repoA,
      now: () => new Date("2027-02-01T02:30:00.000Z"),
    });
    const snapA = await repoA.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(snapA.ok, true);
    if (!snapA.ok || !snapA.data.schedule) return;
    const realFp = snapA.data.schedule.constraintsFingerprint;
    const realVersion = snapA.data.schedule.version;

    // 3. expectedVersion mismatch -> version_conflict
    const verRes = await svcA.simulateCommitment({
      weekStartDate: WEEK_START,
      expectedVersion: realVersion + 99,
      proposed: { date: SATURDAY, timeRange: { startMinute: 780, endMinute: 840 } },
    });
    assert.equal(verRes.ok, false);
    if (!verRes.ok) assert.equal(verRes.reason, "version_conflict");

    // 4. Client-supplied fake userId / expectedFingerprint / now are ignored safely
    const spoofedReq = {
      weekStartDate: WEEK_START,
      expectedVersion: realVersion,
      userId: userB.id,
      expectedFingerprint: `sha256:${"f".repeat(64)}`,
      now: { date: "2099-01-01", minute: 0 },
      proposed: {
        title: "Weekend Tutoring",
        date: SATURDAY,
        timeRange: { startMinute: 840, endMinute: 900 },
      },
    } as SimulateCommitmentRequest;
    const spoofRes = await svcA.simulateCommitment(spoofedReq);
    assert.equal(spoofRes.ok, true);
    if (spoofRes.ok) {
      assert.equal(spoofRes.simulation.conflicts.length, 0);
    }

    // 5. needs_recalculation = true -> stale_constraints (fails closed)
    await pool.query(
      `update public.week_workspaces set needs_recalculation = true where user_id = $1 and week_start_date = $2::date`,
      [userA.id, WEEK_START]
    );
    try {
      const staleFlagRes = await svcA.simulateCommitment({
        weekStartDate: WEEK_START,
        proposed: { date: SATURDAY, timeRange: { startMinute: 780, endMinute: 840 } },
      });
      assert.equal(staleFlagRes.ok, false);
      if (!staleFlagRes.ok) assert.equal(staleFlagRes.reason, "stale_constraints");
    } finally {
      await pool.query(
        `update public.week_workspaces set needs_recalculation = false where user_id = $1 and week_start_date = $2::date`,
        [userA.id, WEEK_START]
      );
    }

    // 6. Tampered DB constraints_fingerprint -> server-side fingerprint mismatch rejects as stale_constraints
    const bogusFp = `sha256:${"b".repeat(64)}`;
    await pool.query(
      `update public.weekly_schedules set constraints_fingerprint = $1 where user_id = $2 and week_start_date = $3::date`,
      [bogusFp, userA.id, WEEK_START]
    );
    try {
      const fpRes = await svcA.simulateCommitment({
        weekStartDate: WEEK_START,
        proposed: { date: SATURDAY, timeRange: { startMinute: 780, endMinute: 840 } },
      });
      assert.equal(fpRes.ok, false);
      if (!fpRes.ok) {
        assert.equal(fpRes.reason, "stale_constraints");
        assert.equal(fpRes.validation?.errors[0]?.code, "STALE_BASELINE");
      }
    } finally {
      await pool.query(
        `update public.weekly_schedules set constraints_fingerprint = $1 where user_id = $2 and week_start_date = $3::date`,
        [realFp, userA.id, WEEK_START]
      );
    }
  });

  it("rejects invalid/missing timezones without falling back to host clock", async () => {
    const seeded = await seedUserWithPlan(pool, userBadTz);
    // Corrupt timezone directly in PostgreSQL to simulate bad stored configuration
    await pool.query(
      `update public.availability_settings set timezone = $1 where user_id = $2`,
      ["Mars/Olympus_Mons", userBadTz.id]
    );
    const badTzRes = await seeded.service.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: { date: SATURDAY, timeRange: { startMinute: 780, endMinute: 840 } },
    });
    assert.equal(badTzRes.ok, false);
    if (!badTzRes.ok) {
      assert.equal(badTzRes.reason, "validation_failed");
      assert.equal(badTzRes.validation?.errors[0]?.code, "INVALID_TIMEZONE");
    }

    // Direct service check with empty timezone string
    const directRes = simulateCommitmentService({
      baselineSchedule: seeded.schedule!,
      inputs: {
        weekStartDate: WEEK_START,
        availability: makeSeededAvailability(""),
        fixedCommitments: [],
        activities: [],
      },
      proposed: { date: SATURDAY, timeRange: { startMinute: 780, endMinute: 840 } },
      now: { date: WEEK_START, minute: 480 },
    });
    assert.equal(directRes.ok, false);
    if (!directRes.ok) {
      assert.equal(directRes.reason, "validation_failed");
      assert.equal(directRes.validation?.errors[0]?.code, "INVALID_TIMEZONE");
    }
  });

  it("rejects invalid proposed commitments and elapsed slots using injected timezone-aware server clock", async () => {
    const repoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
    });
    // 2027-02-01T05:30:00Z == 2027-02-01 11:00 AM in Asia/Kolkata (UTC+5:30)
    const middaySvc = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: repoA,
      now: () => new Date("2027-02-01T05:30:00.000Z"),
    });

    // Past commitment relative to 11:00 IST (Mon 10:00–11:00) -> COMMITMENT_IN_PAST
    const pastRes = await middaySvc.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: {
        title: "Past slot",
        date: WEEK_START,
        timeRange: { startMinute: 600, endMinute: 660 },
      },
    });
    assert.equal(pastRes.ok, false);
    if (!pastRes.ok) {
      assert.equal(pastRes.reason, "validation_failed");
      assert.equal(pastRes.validation?.errors[0]?.code, "COMMITMENT_IN_PAST");
    }

    // UTC-date-boundary check: 2027-01-31T20:00:00Z == 2027-02-01 01:30 AM IST (already Monday in user's TZ!)
    const istMidnightSvc = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: repoA,
      now: () => new Date("2027-01-31T20:00:00.000Z"),
    });
    const earlyPast = await istMidnightSvc.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: {
        title: "Before 01:30 IST",
        date: WEEK_START,
        timeRange: { startMinute: 60, endMinute: 120 }, // 01:00–02:00 IST
      },
    });
    assert.equal(earlyPast.ok, false);
    if (!earlyPast.ok) {
      assert.equal(earlyPast.validation?.errors[0]?.code, "COMMITMENT_IN_PAST");
    }

    // Invalid date
    const badDate = await middaySvc.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: { date: "2026-02-30", timeRange: { startMinute: 780, endMinute: 840 } },
    });
    assert.equal(badDate.ok, false);
    if (!badDate.ok) {
      assert.equal(badDate.reason, "validation_failed");
      assert.equal(badDate.validation?.errors[0]?.code, "INVALID_DATE");
    }

    // Date outside active week
    const outWeek = await middaySvc.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: { date: "2027-02-08", timeRange: { startMinute: 780, endMinute: 840 } },
    });
    assert.equal(outWeek.ok, false);
    if (!outWeek.ok) {
      assert.equal(outWeek.reason, "validation_failed");
      assert.equal(outWeek.validation?.errors[0]?.code, "DATE_OUTSIDE_WEEK");
    }

    // Negative buffer
    const badBuffer = await middaySvc.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: {
        date: SATURDAY,
        timeRange: { startMinute: 780, endMinute: 840 },
        bufferBeforeMinutes: -10,
      },
    });
    assert.equal(badBuffer.ok, false);
    if (!badBuffer.ok) {
      assert.equal(badBuffer.reason, "validation_failed");
      assert.equal(badBuffer.validation?.errors[0]?.code, "INVALID_BUFFER");
    }

    // Malformed proposed object
    const malformed = await middaySvc.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: null as unknown as SimulateCommitmentRequest["proposed"],
    });
    assert.equal(malformed.ok, false);
    if (!malformed.ok) {
      assert.equal(malformed.reason, "validation_failed");
      assert.equal(malformed.validation?.errors[0]?.code, "INVALID_PROPOSED_COMMITMENT");
    }

    // Also reject invalid top-level weekStartDate
    const badWeek = await middaySvc.simulateCommitment({
      weekStartDate: "not-a-date",
      proposed: { date: SATURDAY, timeRange: { startMinute: 780, endMinute: 840 } },
    });
    assert.equal(badWeek.ok, false);
    if (!badWeek.ok) {
      assert.equal(badWeek.reason, "validation_failed");
      assert.equal(badWeek.validation?.errors[0]?.code, "INVALID_DATE");
    }
  });

  it("rejects invalid proposed.type, non-string proposed.title, non-Monday weekStartDate, invalid expectedVersion, and sanitizes internal errors", async () => {
    const repoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
    });
    const svcA = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: repoA,
      now: () => new Date("2027-02-01T02:30:00.000Z"),
    });

    // 1. Invalid proposed.type string
    const badTypeStr = await svcA.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: {
        title: "Club Shift",
        type: "hacked_type" as SimulateCommitmentRequest["proposed"]["type"],
        date: SATURDAY,
        timeRange: { startMinute: 780, endMinute: 840 },
      },
    });
    assert.equal(badTypeStr.ok, false);
    if (!badTypeStr.ok) {
      assert.equal(badTypeStr.reason, "validation_failed");
      assert.equal(badTypeStr.validation?.errors[0]?.code, "INVALID_COMMITMENT_TYPE");
    }

    // 2. Non-string proposed.type values (number, null, object)
    for (const invalidType of [123, null, { kind: "lecture" }]) {
      const res = await svcA.simulateCommitment({
        weekStartDate: WEEK_START,
        proposed: {
          title: "Club Shift",
          type: invalidType as unknown as SimulateCommitmentRequest["proposed"]["type"],
          date: SATURDAY,
          timeRange: { startMinute: 780, endMinute: 840 },
        },
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.reason, "validation_failed");
        assert.equal(res.validation?.errors[0]?.code, "INVALID_COMMITMENT_TYPE");
      }
    }

    // 3. Non-string proposed.title values (number, null, array)
    for (const invalidTitle of [42, null, ["Library shift"]]) {
      const res = await svcA.simulateCommitment({
        weekStartDate: WEEK_START,
        proposed: {
          title: invalidTitle as unknown as string,
          type: "work_shift",
          date: SATURDAY,
          timeRange: { startMinute: 780, endMinute: 840 },
        },
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.reason, "validation_failed");
        assert.equal(res.validation?.errors[0]?.code, "INVALID_TITLE");
      }
    }

    // 4. Non-Monday weekStartDate (2027-02-02 is Tuesday)
    const nonMonday = await svcA.simulateCommitment({
      weekStartDate: "2027-02-02",
      proposed: {
        date: SATURDAY,
        timeRange: { startMinute: 780, endMinute: 840 },
      },
    });
    assert.equal(nonMonday.ok, false);
    if (!nonMonday.ok) {
      assert.equal(nonMonday.reason, "validation_failed");
    }

    // 5. Invalid expectedVersion values: 0, -1, 1.5
    for (const invalidVersion of [0, -1, 1.5]) {
      const res = await svcA.simulateCommitment({
        weekStartDate: WEEK_START,
        expectedVersion: invalidVersion,
        proposed: {
          date: SATURDAY,
          timeRange: { startMinute: 780, endMinute: 840 },
        },
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.reason, "validation_failed");
        assert.equal(res.validation?.errors[0]?.code, "INVALID_VERSION");
      }
    }

    // 6. Unexpected repository exception returns sanitized internal_error (no raw leak)
    const secretError = "SECRET_DB_PASSWORD_OR_STACK_DETAIL";
    const crashingRepo = new Proxy({} as PlannerRepository, {
      get(_target, prop) {
        if (String(prop) === "loadAuthenticatedWeekSnapshot") {
          return async () => {
            throw new Error(secretError);
          };
        }
        return () => {
          throw new Error(`Unexpected call: ${String(prop)}`);
        };
      },
    });
    const crashingSvc = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: crashingRepo,
      now: () => new Date("2027-02-01T02:30:00.000Z"),
    });
    const crashRes = await crashingSvc.simulateCommitment({
      weekStartDate: WEEK_START,
      proposed: {
        date: SATURDAY,
        timeRange: { startMinute: 780, endMinute: 840 },
      },
    });
    assert.equal(crashRes.ok, false);
    if (!crashRes.ok) {
      assert.equal(crashRes.reason, "internal_error");
      assert.ok(!crashRes.message.includes(secretError));
      assert.equal(
        crashRes.message,
        "Unexpected error while simulating this commitment."
      );
    }
  });
});
