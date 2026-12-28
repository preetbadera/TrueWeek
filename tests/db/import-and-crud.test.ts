/**
 * TrueWeek Step 8.5 — Explicit Guest-to-Cloud Import, Conflict Resolution
 * & Authenticated Planner CRUD Integration Tests
 *
 * Runs against the REAL local Amplify Gen 3 backend (`http://localhost:3001` /
 * PostgreSQL 17) using real local Auth users verified via `createServerAuth().getUser()`.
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
import {
  mapEntityIdToUuid,
  prepareWorkspaceForCloudImport,
} from "../../src/lib/planner/import-prepare";
import { buildImportPreview } from "../../src/lib/planner/import-preview";
import type { PlannerWorkspaceState } from "../../src/lib/planner/types";
import type { FixedCommitment } from "../../src/lib/scheduler/types";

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
      `Refusing to run local import/CRUD tests against non-loopback host: ${parsed.hostname}`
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
  const email = `imp-crud-${tag}-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.com`;
  const password = `ImpCrud!${randomUUID().slice(0, 12)}`;
  const admin = createServerAdmin({ baseUrl: `${LOCAL_BACKEND_URL}/auth` });
  const created = await admin.createUser({
    email,
    password,
    name: `Import User ${tag.toUpperCase()}`,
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

function makeOvernightPair(prefix: string): [FixedCommitment, FixedCommitment] {
  const linkId = `${prefix}-link`;
  return [
    {
      id: `${prefix}-s1`,
      title: "Library Night Desk",
      type: "work_shift",
      recurrence: { pattern: "once", startDate: "2026-12-28" },
      timeRange: { startMinute: 1320, endMinute: 1440 },
      bufferBeforeMinutes: 10,
      bufferAfterMinutes: 0,
      overnightLink: { linkedOccurrenceId: linkId, segment: 1 },
      source: "manual",
      confirmed: true,
      isLocked: true,
      createdAt: "2026-12-28T08:00:00.000Z",
      updatedAt: "2026-12-28T08:00:00.000Z",
    },
    {
      id: `${prefix}-s2`,
      title: "Library Night Desk",
      type: "work_shift",
      recurrence: { pattern: "once", startDate: "2026-12-29" },
      timeRange: { startMinute: 0, endMinute: 240 },
      bufferBeforeMinutes: 0,
      bufferAfterMinutes: 10,
      overnightLink: { linkedOccurrenceId: linkId, segment: 2 },
      source: "manual",
      confirmed: true,
      isLocked: true,
      createdAt: "2026-12-28T08:00:00.000Z",
      updatedAt: "2026-12-28T08:00:00.000Z",
    },
  ];
}

describe("Step 8.5 — Guest-to-Cloud Import, Conflict Resolution & Authenticated CRUD", () => {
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

  it("maps non-UUID IDs deterministically per user while preserving all relationships", () => {
    const sample = createSampleWeekWorkspace(WEEK_START, "Asia/Kolkata");
    const [seg1, seg2] = makeOvernightPair("ov-sample");
    const withOvernight: PlannerWorkspaceState = {
      ...sample,
      fixedCommitments: [...sample.fixedCommitments, seg1, seg2],
    };

    const prep1 = prepareWorkspaceForCloudImport(userA.id, withOvernight);
    const prep2 = prepareWorkspaceForCloudImport(userA.id, withOvernight);
    const prepB = prepareWorkspaceForCloudImport(userB.id, withOvernight);

    // Same user -> identical UUIDs (idempotent)
    assert.deepEqual(
      prep1.activities.map((a) => a.id),
      prep2.activities.map((a) => a.id)
    );
    assert.equal(prep1.progress[0].activityId, prep1.activities.find((a) => a.title === sample.activities.find((s) => s.id === sample.progress[0].activityId)?.title)?.id);

    // Overnight pair shares exact remapped linkedOccurrenceId
    const mappedSegs = prep1.fixedCommitments.filter((c) => c.overnightLink);
    assert.equal(mappedSegs.length, 2);
    assert.equal(
      mappedSegs[0].overnightLink?.linkedOccurrenceId,
      mappedSegs[1].overnightLink?.linkedOccurrenceId
    );
    assert.notEqual(
      mappedSegs[0].overnightLink?.linkedOccurrenceId,
      "ov-sample-link"
    );

    // Different users -> distinct UUIDs (zero cross-user collision)
    assert.notEqual(
      mapEntityIdToUuid(userA.id, "activity", "act-essay"),
      mapEntityIdToUuid(userB.id, "activity", "act-essay")
    );
    assert.notEqual(prep1.activities[0].id, prepB.activities[0].id);

    // Valid UUIDs pass through unchanged
    const existingUuid = randomUUID();
    assert.equal(
      mapEntityIdToUuid(userA.id, "activity", existingUuid),
      existingUuid.toLowerCase()
    );
  });

  it("preview validates without mutating cloud and rejects malformed local data safely", async () => {
    const repoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
    });
    const svcA = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: repoA,
    });

    const sample = createSampleWeekWorkspace(WEEK_START, "Asia/Kolkata");
    const previewRes = await svcA.previewLocalImport(sample);
    assert.equal(previewRes.ok, true);
    assert.ok(previewRes.ok);
    assert.equal(previewRes.preview.valid, true);
    assert.equal(previewRes.cloud.exists, false);
    assert.ok(previewRes.preview.nonUuidIdCount > 0);

    // Cloud remains completely empty after preview
    const snapAfterPreview = await repoA.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(snapAfterPreview.ok, true);
    if (snapAfterPreview.ok) {
      assert.equal(snapAfterPreview.data.availability, null);
      assert.deepEqual(snapAfterPreview.data.activities, []);
    }

    // Malformed local workspace rejected cleanly
    const badWorkspace = {
      ...sample,
      schemaVersion: 99,
      fixedCommitments: [
        {
          ...sample.fixedCommitments[0],
          isLocked: false,
        },
      ],
    } as unknown as PlannerWorkspaceState;

    const badPreview = buildImportPreview(badWorkspace);
    assert.equal(badPreview.valid, false);
    assert.ok(badPreview.errors.length >= 2);

    const badImport = await svcA.importGuestPlan({
      workspace: badWorkspace,
      mode: "import_if_empty",
    });
    assert.equal(badImport.ok, false);
    if (!badImport.ok) {
      assert.equal(badImport.reason, "validation_failed");
    }
  });

  it("rolls back ALL tables on mid-import failure and handles concurrent imports safely", async () => {
    const failingRepoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
      __internalBeforeImportCommitForTest: async () => {
        throw new Error("Simulated crash during import");
      },
    });
    const failingSvcA = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: failingRepoA,
    });

    const sample = createSampleWeekWorkspace(WEEK_START, "Asia/Kolkata");
    const [seg1, seg2] = makeOvernightPair("ov-imp");
    const importWs: PlannerWorkspaceState = {
      ...sample,
      fixedCommitments: [...sample.fixedCommitments, seg1, seg2],
    };

    const failRes = await failingSvcA.importGuestPlan({
      workspace: importWs,
      mode: "import_if_empty",
    });
    assert.equal(failRes.ok, false);
    if (!failRes.ok) {
      assert.equal(failRes.reason, "database_error");
    }

    const repoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
    });
    const afterFail = await repoA.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(afterFail.ok, true);
    if (afterFail.ok) {
      assert.equal(afterFail.data.availability, null);
      assert.deepEqual(afterFail.data.fixedCommitments, []);
      assert.deepEqual(afterFail.data.activities, []);
      assert.deepEqual(afterFail.data.progress, []);
    }

    // Two concurrent imports for User A: exactly ONE succeeds, ONE gets conflict
    const svcA = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: repoA,
    });
    const [r1, r2] = await Promise.all([
      svcA.importGuestPlan({ workspace: importWs, mode: "import_if_empty" }),
      svcA.importGuestPlan({ workspace: importWs, mode: "import_if_empty" }),
    ]);

    const okList = [r1, r2].filter((r) => r.ok);
    const conflictList = [r1, r2].filter(
      (r) => !r.ok && r.reason === "conflict"
    );
    assert.equal(okList.length, 1);
    assert.equal(conflictList.length, 1);

    // Repeated import also blocked with conflict (never silently overwrites!)
    const retry = await svcA.importGuestPlan({
      workspace: importWs,
      mode: "import_if_empty",
    });
    assert.equal(retry.ok, false);
    if (!retry.ok) {
      assert.equal(retry.reason, "conflict");
    }

    // User A can generate cloud schedule v1 after import
    const importedWs = okList[0].ok ? okList[0].workspace : null;
    assert.ok(importedWs);
    const planRes = await svcA.planWeek({
      weekStartDate: importedWs.weekStartDate,
      availability: importedWs.availability,
      fixedCommitments: importedWs.fixedCommitments,
      activities: importedWs.activities,
    });
    assert.equal(planRes.ok, true);
    assert.ok(planRes.ok);
    assert.equal(planRes.schedule.version, 1);

    // User B importing identical sample preset stays 100% isolated from User A
    const repoB = createPlannerRepository({
      resolveAuth: userB.resolveAuth,
      getPool: async () => pool,
    });
    const svcB = createCloudPlannerService({
      resolveAuth: userB.resolveAuth,
      repository: repoB,
    });
    const importB = await svcB.importGuestPlan({
      workspace: importWs,
      mode: "import_if_empty",
    });
    assert.equal(importB.ok, true);

    // User A's replace_existing MUST require explicit confirmReplace: true
    const unconfirmedReplace = await svcA.importGuestPlan({
      workspace: {
        ...sample,
        schedule: planRes.schedule,
      },
      mode: "replace_existing",
      confirmReplace: false,
      expectedCloudVersion: 1,
    });
    assert.equal(unconfirmedReplace.ok, false);
    if (!unconfirmedReplace.ok) {
      assert.equal(unconfirmedReplace.reason, "confirmation_required");
    }

    // Stale expectedCloudVersion rejected on replace_existing
    const staleReplace = await svcA.importGuestPlan({
      workspace: {
        ...sample,
        schedule: planRes.schedule,
      },
      mode: "replace_existing",
      confirmReplace: true,
      expectedCloudVersion: 99,
    });
    assert.equal(staleReplace.ok, false);
    if (!staleReplace.ok) {
      assert.equal(staleReplace.reason, "version_conflict");
    }

    // Confirmed replace_existing advances version monotonically (1 -> 2)
    const confirmedReplace = await svcA.importGuestPlan({
      workspace: {
        ...sample,
        schedule: planRes.schedule,
      },
      mode: "replace_existing",
      confirmReplace: true,
      expectedCloudVersion: 1,
    });
    assert.equal(confirmedReplace.ok, true);
    if (confirmedReplace.ok) {
      assert.equal(confirmedReplace.replacedExisting, true);
      assert.equal(confirmedReplace.cloudStatus.version, 2);
    }

    // Verify User B's imported plan was completely untouched by User A's replacement
    const snapB = await repoB.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(snapB.ok, true);
    if (snapB.ok) {
      assert.equal(
        snapB.data.fixedCommitments.length,
        importWs.fixedCommitments.length
      );
    }
  });

  it("supports authenticated CRUD for availability, commitments (incl. overnight pairs), activities, progress, and prior totals", async () => {
    const repoA = createPlannerRepository({
      resolveAuth: userA.resolveAuth,
      getPool: async () => pool,
    });
    const svcA = createCloudPlannerService({
      resolveAuth: userA.resolveAuth,
      repository: repoA,
    });

    const snap = await repoA.loadAuthenticatedWeekSnapshot(WEEK_START);
    assert.equal(snap.ok, true);
    assert.ok(snap.ok && snap.data.availability);

    // 1. Update availability
    const availRes = await svcA.saveAvailability(WEEK_START, {
      ...snap.data.availability,
      defaultBreakMinutes: 20,
    });
    assert.equal(availRes.ok, true);
    if (availRes.ok) {
      assert.equal(availRes.data.defaultBreakMinutes, 20);
      assert.equal(availRes.needsRecalculation, true);
    }

    // 2. Save fixed commitments including a newly added non-UUID overnight pair
    const [seg1, seg2] = makeOvernightPair("ov-crud");
    const fixRes = await svcA.saveFixedCommitments(WEEK_START, [
      ...snap.data.fixedCommitments,
      seg1,
      seg2,
    ]);
    assert.equal(fixRes.ok, true);
    if (fixRes.ok) {
      assert.equal(fixRes.data.length, snap.data.fixedCommitments.length + 2);
    }

    // Reject broken single overnight segment atomically (cloud state untouched)
    const brokenFix = await svcA.saveFixedCommitments(WEEK_START, [seg1]);
    assert.equal(brokenFix.ok, false);
    if (!brokenFix.ok) {
      assert.equal(brokenFix.reason, "validation_failed");
    }

    // 3. Save updated activity + progress + prior totals
    const firstAct = snap.data.activities[0];
    const updatedActs = snap.data.activities.map((a) =>
      a.id === firstAct.id ? { ...a, title: "Updated Seminar Goal" } : a
    );
    const updatedProgress = snap.data.progress.map((p) => ({ ...p }));
    const updatedPrior = snap.data.priorProgressTotals.map((p) => ({ ...p }));

    const actRes = await svcA.saveActivities(
      WEEK_START,
      updatedActs,
      updatedProgress,
      updatedPrior
    );
    assert.equal(actRes.ok, true);
    if (actRes.ok) {
      assert.equal(
        actRes.data.activities.find((a) => a.id === firstAct.id)?.title,
        "Updated Seminar Goal"
      );
    }

    // Expired auth on CRUD fails closed with unauthenticated
    const expiredSvc = createCloudPlannerService({
      resolveAuth: async () => ({ status: "unauthenticated", user: null }),
      repository: repoA,
    });
    const expiredSave = await expiredSvc.saveAvailability(
      WEEK_START,
      snap.data.availability
    );
    assert.equal(expiredSave.ok, false);
    if (!expiredSave.ok) {
      assert.equal(expiredSave.reason, "unauthenticated");
    }
  });
});
