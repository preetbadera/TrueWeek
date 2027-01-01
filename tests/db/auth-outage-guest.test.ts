/**
 * TrueWeek Step 8.9.5 — Guest Mode & Auth-Outage Regression Tests
 *
 * Exercises the REAL `src/lib/auth/server.ts` (`getCurrentUser()` and
 * `hasAmplifySessionCookie()`) wired into `createCloudPlannerService()`
 * against a local 127.0.0.1 HTTP server simulating HTTP 503, HTTP 500,
 * network errors, and missing backend configuration.
 *
 * Never contacts preview, production, or any real AWS resource.
 */

import assert from "node:assert/strict";
import http from "node:http";
import Module from "node:module";
import { after, before, describe, it } from "node:test";
import { createPlannerRepository } from "../../src/lib/db/planner-repository";
import { createCloudPlannerService } from "../../src/lib/planner/cloud-service";
import { createSampleWeekWorkspace } from "../../src/lib/planner/format";
import type { PlannerInputsPayload } from "../../src/lib/planner/types";
import type { WeekRescueEvent } from "../../src/lib/scheduler/types";

type CookieItem = { name: string; value: string };
type CookieSetRecord = {
  name: string;
  value: string;
  options?: {
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: string;
    path?: string;
    maxAge?: number;
  };
};

let recordedCookieSets: CookieSetRecord[] = [];

function makeCookieStore(items: CookieItem[]) {
  return {
    getAll: () => items.map((c) => ({ ...c })),
    get: (name: string) => items.find((c) => c.name === name),
    set: (
      name: string,
      value: string,
      options?: CookieSetRecord["options"]
    ) => {
      recordedCookieSets.push({ name, value, options });
      const idx = activeCookies.findIndex((c) => c.name === name);
      if (options?.maxAge === 0 || value === "") {
        if (idx >= 0) activeCookies.splice(idx, 1);
      } else if (idx >= 0) {
        activeCookies[idx] = { name, value };
      } else {
        activeCookies.push({ name, value });
      }
    },
    toString: () => items.map((c) => `${c.name}=${encodeURIComponent(c.value)}`).join("; "),
  };
}

let activeCookies: CookieItem[] = [];
let originalLoad: typeof Module.prototype.require | undefined;
let serverAuthMod: typeof import("../../src/lib/auth/server");

const WEEK_START = "2026-12-28"; // Monday

describe("Step 8.9.5 — Guest mode & fail-closed auth outage guards", () => {
  let server: http.Server;
  let mockStatus = 503;
  let authHitCount = 0;
  let mockBackendUrl = "";
  let prevBackendUrl: string | undefined;
  let prevPublishableKey: string | undefined;

  before(async () => {
    prevBackendUrl = process.env.AMPLIFY_BACKEND_URL;
    prevPublishableKey = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY;

    // Intercept `next/headers` cleanly before loading `src/lib/auth/server.ts`
    const modAny = Module as unknown as {
      _load: (request: string, parent: unknown, isMain: boolean) => unknown;
    };
    const prevLoad = modAny._load;
    originalLoad = prevLoad as unknown as typeof Module.prototype.require;
    modAny._load = function (request: string, parent: unknown, isMain: boolean) {
      if (request === "next/headers") {
        return {
          cookies: async () => makeCookieStore(activeCookies),
        };
      }
      return prevLoad.call(this, request, parent, isMain);
    };

    serverAuthMod = await import("../../src/lib/auth/server.js");

    server = http.createServer((_req, res) => {
      authHitCount += 1;
      res.writeHead(mockStatus, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          code: mockStatus === 503 ? "SERVICE_UNAVAILABLE" : "INTERNAL_SERVER_ERROR",
          message: "Simulated auth outage",
        })
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind local mock auth server");
    }
    mockBackendUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (originalLoad) {
      const modAny = Module as unknown as { _load: unknown };
      modAny._load = originalLoad;
    }
    if (prevBackendUrl === undefined) delete process.env.AMPLIFY_BACKEND_URL;
    else process.env.AMPLIFY_BACKEND_URL = prevBackendUrl;
    if (prevPublishableKey === undefined)
      delete process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY;
    else process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY = prevPublishableKey;
  });

  it("matches only non-empty amplifygen3.session_token cookies", () => {
    assert.equal(serverAuthMod.hasAmplifySessionCookie(makeCookieStore([])), false);
    assert.equal(
      serverAuthMod.hasAmplifySessionCookie(
        makeCookieStore([{ name: "other_cookie", value: "abc" }])
      ),
      false
    );
    assert.equal(
      serverAuthMod.hasAmplifySessionCookie(
        makeCookieStore([{ name: "amplifygen3.session_token", value: "" }])
      ),
      false
    );
    assert.equal(
      serverAuthMod.hasAmplifySessionCookie(
        makeCookieStore([{ name: "amplifygen3.session_token", value: "   " }])
      ),
      false
    );
    assert.equal(
      serverAuthMod.hasAmplifySessionCookie(
        makeCookieStore([{ name: "amplifygen3.session_token", value: "tok" }])
      ),
      true
    );
    assert.equal(
      serverAuthMod.hasAmplifySessionCookie(
        makeCookieStore([{ name: "__Host-amplifygen3.session_token", value: "tok" }])
      ),
      true
    );
    assert.equal(
      serverAuthMod.hasAmplifySessionCookie(
        makeCookieStore([{ name: "__Secure-amplifygen3.session_token", value: "tok" }])
      ),
      true
    );
  });

  it("returns unauthenticated with zero auth HTTP calls for cookie-less guests during HTTP 503 and missing config", async () => {
    // 1. No cookie + HTTP 503
    activeCookies = [];
    authHitCount = 0;
    mockStatus = 503;
    process.env.AMPLIFY_BACKEND_URL = mockBackendUrl;
    process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY = "hpk_v1.local";

    const noCookie503 = await serverAuthMod.getCurrentUser();
    assert.deepEqual(noCookie503, { status: "unauthenticated", user: null });
    assert.equal(authHitCount, 0);

    // 2. Empty cleared cookie + HTTP 503
    activeCookies = [{ name: "amplifygen3.session_token", value: "" }];
    const emptyCookie503 = await serverAuthMod.getCurrentUser();
    assert.deepEqual(emptyCookie503, { status: "unauthenticated", user: null });
    assert.equal(authHitCount, 0);

    // 3. No cookie + missing backend env vars
    activeCookies = [];
    delete process.env.AMPLIFY_BACKEND_URL;
    delete process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY;

    const noCookieUnconfigured = await serverAuthMod.getCurrentUser();
    assert.deepEqual(noCookieUnconfigured, {
      status: "unauthenticated",
      user: null,
    });
    assert.equal(authHitCount, 0);
  });

  it("fails closed (unavailable) when a session cookie is present during HTTP 503, HTTP 500, and network error", async () => {
    process.env.AMPLIFY_BACKEND_URL = mockBackendUrl;
    process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY = "hpk_v1.local";

    // HTTP 503 with local session cookie
    activeCookies = [{ name: "amplifygen3.session_token", value: "active-tok" }];
    authHitCount = 0;
    mockStatus = 503;
    const res503 = await serverAuthMod.getCurrentUser();
    assert.equal(res503.status, "unavailable");
    assert.ok(authHitCount > 0);

    // HTTP 503 with HTTPS __Host- cookie
    activeCookies = [{ name: "__Host-amplifygen3.session_token", value: "active-tok" }];
    authHitCount = 0;
    const res503Host = await serverAuthMod.getCurrentUser();
    assert.equal(res503Host.status, "unavailable");
    assert.ok(authHitCount > 0);

    // HTTP 500
    authHitCount = 0;
    mockStatus = 500;
    const res500 = await serverAuthMod.getCurrentUser();
    assert.equal(res500.status, "unavailable");
    assert.ok(authHitCount > 0);

    // Network failure (closed local port)
    process.env.AMPLIFY_BACKEND_URL = "http://127.0.0.1:1";
    const resNet = await serverAuthMod.getCurrentUser();
    assert.equal(resNet.status, "unavailable");

    // Missing backend config WITH session cookie still fails closed
    delete process.env.AMPLIFY_BACKEND_URL;
    delete process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY;
    const resMissingCfg = await serverAuthMod.getCurrentUser();
    assert.equal(resMissingCfg.status, "unavailable");
  });

  it("runs complete guest planner workflow under HTTP 503 with zero DB calls and keeps cloud-only actions blocked", async () => {
    process.env.AMPLIFY_BACKEND_URL = mockBackendUrl;
    process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY = "hpk_v1.local";
    mockStatus = 503;
    authHitCount = 0;

    let dbTouched = false;
    const spyRepo = createPlannerRepository({
      resolveAuth: serverAuthMod.getCurrentUser,
      getPool: async () => {
        dbTouched = true;
        throw new Error("PostgreSQL must not be accessed!");
      },
    });
    const service = createCloudPlannerService({
      resolveAuth: serverAuthMod.getCurrentUser,
      repository: spyRepo,
    });

    const sample = createSampleWeekWorkspace(WEEK_START, "Asia/Kolkata");
    const inputs: PlannerInputsPayload = {
      weekStartDate: sample.weekStartDate,
      availability: sample.availability,
      fixedCommitments: sample.fixedCommitments,
      activities: sample.activities,
      progress: sample.progress,
      priorProgressTotals: sample.priorProgressTotals,
      temporaryBlockedIntervals: sample.temporaryBlockedIntervals,
      rescueEvents: sample.rescueEvents,
    };

    // --- Guest mode (no cookie) under HTTP 503 ---
    activeCookies = [];

    const ssr = await service.loadInitialPlannerState(WEEK_START);
    assert.equal(ssr.cloudStatus.mode, "guest");
    assert.equal(ssr.initialAuth.status, "unauthenticated");

    const plan1 = await service.planWeek({
      ...inputs,
      generatedBy: "initial_plan",
      generatedAt: "2026-12-28T08:00:00Z",
    });
    assert.equal(plan1.ok, true);
    if (!plan1.ok) return;
    assert.equal(plan1.persistence, "guest");
    assert.equal(plan1.schedule.version, 1);

    // Regenerate
    const plan2 = await service.planWeek({
      ...inputs,
      previousSchedule: plan1.schedule,
      previousHistory: plan1.history,
      generatedBy: "recalculate",
      generatedAt: "2026-12-28T08:05:00Z",
    });
    assert.equal(plan2.ok, true);
    if (!plan2.ok) return;
    assert.equal(plan2.persistence, "guest");
    assert.equal(plan2.schedule.version, 2);

    // Week Rescue generate & apply
    const rescueEvent: WeekRescueEvent = {
      id: "rsc-503-guest",
      weekStartDate: WEEK_START,
      triggerType: "unplanned_commitment",
      triggerSummary: "Clinic visit during auth outage",
      effectiveDate: "2026-12-30",
      effectiveMinute: 480,
      affectedActivityIds: [],
      blockedWindow: {
        date: "2026-12-30",
        timeRange: { startMinute: 660, endMinute: 840 },
        reason: "Clinic visit",
      },
      sourceScheduleVersion: plan2.schedule.version,
      options: [],
      status: "pending",
      createdAt: "2026-12-29T08:00:00Z",
    };

    const genRescue = await service.generateRescue({
      currentSchedule: plan2.schedule,
      inputs,
      event: rescueEvent,
      generatedAt: "2026-12-29T08:00:00Z",
    });
    assert.equal(genRescue.ok, true);
    if (!genRescue.ok || !genRescue.recommendedOptionId) return;
    assert.equal(genRescue.persistence, "guest");

    const applied = await service.applyRescue({
      currentSchedule: plan2.schedule,
      history: plan2.history,
      inputs,
      event: genRescue.event,
      selectedOptionId: genRescue.recommendedOptionId,
      resolvedAt: "2026-12-29T08:01:00Z",
    });
    assert.equal(applied.ok, true);
    if (!applied.ok) return;
    assert.equal(applied.persistence, "guest");
    assert.equal(applied.schedule.version, 3);

    // Undo & Re-apply
    const undone = await service.restoreSchedule(
      {
        history: applied.history,
        currentSchedule: applied.schedule,
        inputs: {
          ...inputs,
          cutoff: applied.appliedCutoff,
          rescueEvents: applied.rescueEvents,
        },
        expectedVersion: 3,
        previousCutoff: applied.previousCutoff,
      },
      "undo"
    );
    assert.equal(undone.ok, true);
    if (!undone.ok) return;
    assert.equal(undone.persistence, "guest");
    assert.equal(undone.schedule.version, 4);

    const redone = await service.restoreSchedule(
      {
        history: undone.history,
        currentSchedule: undone.schedule,
        inputs: {
          ...inputs,
          cutoff: undone.nextCutoff ?? undefined,
          rescueEvents: undone.rescueEvents,
        },
        expectedVersion: 4,
        previousCutoff: applied.previousCutoff,
      },
      "redo"
    );
    assert.equal(redone.ok, true);
    if (!redone.ok) return;
    assert.equal(redone.persistence, "guest");
    assert.equal(redone.schedule.version, 5);

    // Cloud-only actions MUST NOT fall back to guest (no cookie => unauthenticated)
    const cloudOnlyNoCookie = await Promise.all([
      service.previewLocalImport(sample),
      service.importGuestPlan({ workspace: sample, mode: "import_if_empty" }),
      service.saveAvailability(WEEK_START, sample.availability),
      service.saveFixedCommitments(WEEK_START, sample.fixedCommitments),
      service.saveActivities(
        WEEK_START,
        sample.activities,
        sample.progress,
        sample.priorProgressTotals
      ),
    ]);
    for (const r of cloudOnlyNoCookie) {
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.reason, "unauthenticated");
    }

    assert.equal(authHitCount, 0);
    assert.equal(dbTouched, false);

    // --- Request WITH session cookie under HTTP 503 MUST fail closed ---
    activeCookies = [{ name: "amplifygen3.session_token", value: "active-tok" }];
    authHitCount = 0;

    const ssrAuth = await service.loadInitialPlannerState(WEEK_START);
    assert.equal(ssrAuth.cloudStatus.mode, "auth_unavailable");

    const authBlockedResults = await Promise.all([
      service.planWeek({ ...inputs }),
      service.generateRescue({
        currentSchedule: plan1.schedule,
        inputs,
        event: rescueEvent,
      }),
      service.applyRescue({
        currentSchedule: plan1.schedule,
        history: plan1.history,
        inputs,
        event: genRescue.event,
        selectedOptionId: genRescue.recommendedOptionId,
      }),
      service.restoreSchedule(
        {
          history: applied.history,
          currentSchedule: applied.schedule,
          inputs,
          expectedVersion: 3,
        },
        "undo"
      ),
      service.restoreSchedule(
        {
          history: undone.history,
          currentSchedule: undone.schedule,
          inputs,
          expectedVersion: 4,
        },
        "redo"
      ),
      service.previewLocalImport(sample),
      service.importGuestPlan({ workspace: sample, mode: "import_if_empty" }),
      service.saveAvailability(WEEK_START, sample.availability),
      service.saveFixedCommitments(WEEK_START, sample.fixedCommitments),
      service.saveActivities(
        WEEK_START,
        sample.activities,
        sample.progress,
        sample.priorProgressTotals
      ),
    ]);
    for (const r of authBlockedResults) {
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.reason, "auth_unavailable");
    }
    assert.ok(authHitCount > 0);
    assert.equal(dbTouched, false);
  });

  it("clears all three Amplify session cookies on explicit sign-out during 503 and network errors, restores guest mode, and never touches PostgreSQL", async () => {
    const sample = createSampleWeekWorkspace(WEEK_START, "Asia/Kolkata");
    const inputs: PlannerInputsPayload = {
      weekStartDate: sample.weekStartDate,
      availability: sample.availability,
      fixedCommitments: sample.fixedCommitments,
      activities: sample.activities,
      progress: sample.progress,
      priorProgressTotals: sample.priorProgressTotals,
      temporaryBlockedIntervals: sample.temporaryBlockedIntervals,
      rescueEvents: sample.rescueEvents,
    };

    let dbTouched = false;
    const spyRepo = createPlannerRepository({
      resolveAuth: serverAuthMod.getCurrentUser,
      getPool: async () => {
        dbTouched = true;
        throw new Error("PostgreSQL must not be accessed during outage recovery!");
      },
    });
    const service = createCloudPlannerService({
      resolveAuth: serverAuthMod.getCurrentUser,
      repository: spyRepo,
    });

    const expectedCookies = [
      "__Host-amplifygen3.session_token",
      "__Secure-amplifygen3.session_token",
      "amplifygen3.session_token",
    ];

    // Scenario A: HTTP 503 outage with stale session cookie
    process.env.AMPLIFY_BACKEND_URL = mockBackendUrl;
    process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY = "hpk_v1.local";
    mockStatus = 503;
    activeCookies = [
      { name: "amplifygen3.session_token", value: "stale-tok" },
      { name: "__Host-amplifygen3.session_token", value: "stale-host-tok" },
      { name: "__Secure-amplifygen3.session_token", value: "stale-sec-tok" },
    ];
    recordedCookieSets = [];

    // Before explicit clear: MUST fail closed (never auto-downgrade)
    const beforeState = await service.loadInitialPlannerState(WEEK_START);
    assert.equal(beforeState.cloudStatus.mode, "auth_unavailable");
    const blockedPlan = await service.planWeek({ ...inputs });
    assert.equal(blockedPlan.ok, false);
    if (!blockedPlan.ok) assert.equal(blockedPlan.reason, "auth_unavailable");

    // User explicitly clicks "Clear session and continue as guest" -> signOutOnServer()
    await serverAuthMod.signOutOnServer();

    assert.equal(recordedCookieSets.length, 3);
    for (const cookieName of expectedCookies) {
      const rec = recordedCookieSets.find((c) => c.name === cookieName);
      assert.ok(rec, `expected clearing cookie for ${cookieName}`);
      assert.equal(rec.value, "");
      assert.equal(rec.options?.maxAge, 0);
      assert.equal(rec.options?.httpOnly, true);
      assert.equal(rec.options?.sameSite, "lax");
      assert.equal(rec.options?.path, "/");
      assert.equal(rec.options?.secure, cookieName.startsWith("__"));
    }

    // After explicit clear: getCurrentUser reports unauthenticated & guest plan succeeds
    authHitCount = 0;
    const afterUser = await serverAuthMod.getCurrentUser();
    assert.deepEqual(afterUser, { status: "unauthenticated", user: null });
    assert.equal(authHitCount, 0);

    const afterState = await service.loadInitialPlannerState(WEEK_START);
    assert.equal(afterState.cloudStatus.mode, "guest");
    const guestPlan = await service.planWeek({
      ...inputs,
      generatedBy: "initial_plan",
      generatedAt: "2026-12-28T08:00:00Z",
    });
    assert.equal(guestPlan.ok, true);
    if (guestPlan.ok) {
      assert.equal(guestPlan.persistence, "guest");
      assert.equal(guestPlan.schedule.version, 1);
    }

    // Scenario B: Network failure / sign-out endpoint throws
    process.env.AMPLIFY_BACKEND_URL = "http://127.0.0.1:1";
    activeCookies = [
      { name: "amplifygen3.session_token", value: "stale-tok-net" },
    ];
    recordedCookieSets = [];

    const netBlocked = await serverAuthMod.getCurrentUser();
    assert.equal(netBlocked.status, "unavailable");

    await serverAuthMod.signOutOnServer();
    assert.deepEqual(
      recordedCookieSets.map((c) => c.name),
      expectedCookies
    );
    assert.equal(activeCookies.length, 0);

    const netAfter = await serverAuthMod.getCurrentUser();
    assert.deepEqual(netAfter, { status: "unauthenticated", user: null });

    // Cloud database was NEVER touched at any point
    assert.equal(dbTouched, false);
  });
});
