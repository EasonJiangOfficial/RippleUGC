/**
 * Tests for checkHeartbeatStaleness — specifically that stale heartbeats for
 * INTENTIONALLY-DISABLED services (auto view-sync off, the retired
 * engagement/warmup bot) do NOT fire the false-positive CRITICAL alerts that
 * buried the System Health feed, while a genuinely-stale real worker still
 * alerts.
 *
 * Also covers the auto-resolve-on-recovery behavior: a heartbeat-missed
 * CRITICAL alert must close itself the moment the worker writes a fresh
 * heartbeat again, without waiting on a human to click "resolve" in the UI.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockReadAllHeartbeats = vi.hoisted(() => vi.fn());
/**
 * The EXPECTED-SERVICE ROSTER, mutable per test. `checkHeartbeatStaleness`
 * reads `Object.keys(STALE_THRESHOLDS)` at call time to find services that
 * have NEVER written a heartbeat (absence, which the stale filter structurally
 * cannot see). Default EMPTY so every pre-existing test in this file keeps
 * measuring only the stale path; the absence tests fill it in explicitly.
 */
const mockStaleThresholds = vi.hoisted(() => ({}) as Record<string, number>);
vi.mock("@/lib/worker-heartbeat", () => ({
  readAllHeartbeats: () => mockReadAllHeartbeats(),
  STALE_THRESHOLDS: mockStaleThresholds,
  RETIRED_HEARTBEAT_SERVICES: new Set(["va-trend-alerts"]),
}));

// TOMBSTONE (2026-08-08): `engagement-bot` used to be suppressed CONDITIONALLY,
// behind a mocked `WARMUP_FEATURE_ENABLED` flag that this file flipped per test.
// The in-app warmup product (and that flag) were deleted, so the suppression is
// unconditional and there is nothing left to mock.

const mockGetSiteSettings = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => mockGetSiteSettings(),
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
const mockResolveAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
    resolveAlert: (...a: unknown[]) => mockResolveAlert(...a),
  }),
);
vi.mock("../record", () => ({
  recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  resolveAlert: (...a: unknown[]) => mockResolveAlert(...a),
}));

const mockFindMany = vi.hoisted(() => vi.fn());
const mockUpdateMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { systemAlert: { findMany: (...a: unknown[]) => mockFindMany(...a), updateMany: (...a: unknown[]) => mockUpdateMany(...a) } },
}));

import { checkHeartbeatStaleness } from "@/lib/alerts/heartbeat-staleness";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";

function hb(service: string, stale: boolean) {
  return {
    service,
    status: "ok" as const,
    lastRunAt: new Date(Date.now() - 9_000_000).toISOString(),
    stale,
  };
}

/** Open heartbeat-missed alert rows returned by the findMany query. */
function openHeartbeatAlerts(...entityIds: string[]) {
  return entityIds.map((entityId) => ({ entityId }));
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(mockStaleThresholds)) delete mockStaleThresholds[k];
  mockGetSiteSettings.mockResolvedValue({ autoRefreshEnabled: false });
  // Default: no open heartbeat alerts, so the auto-resolve pass is a no-op
  // unless a test explicitly seeds openAlerts.
  mockFindMany.mockResolvedValue([]);
  mockUpdateMany.mockResolvedValue({count: 1});
  mockResolveAlert.mockResolvedValue(1);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("checkHeartbeatStaleness — skips intentionally-disabled services", () => {
  it.each(["source", "code", "entityType", "entityId", "resolvedAt"])("does not retire an alert whose %s changes after selection", async field => {
    const row: Record<string, unknown> = { source: ALERT_SOURCES.INTERNAL_ALERTS, code: ALERT_CODES.WORKER_STALLED, entityType: "ServiceHeartbeat", entityId: "va-trend-alerts", resolvedAt: null };
    mockReadAllHeartbeats.mockResolvedValue({ services: {}, workerStartedAt: null });
    mockFindMany.mockImplementation(async () => {
      const selected = [{ entityId: row.entityId }];
      row[field] = field === "resolvedAt" ? new Date() : "different-owner";
      return selected;
    });
    mockUpdateMany.mockImplementation(async ({ where }) => ({ count: Object.entries(where).every(([key, value]) => row[key] === value) ? 1 : 0 }));
    const report = await checkHeartbeatStaleness();
    expect(report.recoveredServices).toEqual([]);
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockResolveAlert).not.toHaveBeenCalled();
  });

  it("resolves the retired alert even when the reader no longer returns its heartbeat", async () => {
    mockReadAllHeartbeats.mockResolvedValue({ services: {}, workerStartedAt: null });
    mockFindMany.mockResolvedValue(openHeartbeatAlerts("va-trend-alerts"));
    const report = await checkHeartbeatStaleness();
    expect(report.recoveredServices).toEqual(["va-trend-alerts"]);
    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { source: ALERT_SOURCES.INTERNAL_ALERTS, code: ALERT_CODES.WORKER_STALLED, entityType: "ServiceHeartbeat", entityId: "va-trend-alerts", resolvedAt: null },
      data: { resolvedAt: expect.any(Date), resolvedBy: "auto/heartbeat-retirement" },
    });
  });

  it("retires only its exact old heartbeat alert without suppressing active or unknown stale workers", async () => {
    const own = { source: ALERT_SOURCES.INTERNAL_ALERTS, code: ALERT_CODES.WORKER_STALLED, entityType: "ServiceHeartbeat", entityId: "va-trend-alerts", resolvedAt: null as Date | null };
    const rows = [own, { ...own, source: "worker/other" }, { ...own, entityType: "CronObservation" }, { ...own, entityId: "posting-bot" }];
    mockFindMany.mockImplementation(({ where }) => rows.filter(row => Object.entries(where).every(([key, value]) => row[key as keyof typeof own] === value)));
    mockUpdateMany.mockImplementation(async ({ where, data }) => {
      const matches = rows.filter(row => Object.entries(where).every(([key, value]) => row[key as keyof typeof own] === value));
      for (const row of matches) Object.assign(row, data);
      return { count: matches.length };
    });
    mockReadAllHeartbeats.mockResolvedValue({ services: {
      "va-trend-alerts": hb("va-trend-alerts", true),
      "posting-bot": hb("posting-bot", true),
      "unknown-worker": hb("unknown-worker", true),
    }, workerStartedAt: null });
    const report = await checkHeartbeatStaleness();
    expect(report.staleServices).toEqual(["posting-bot", "unknown-worker"]);
    expect(mockRecordAlert.mock.calls.map(([input]) => input.entityId)).toEqual(["posting-bot", "unknown-worker"]);
    expect(own.resolvedAt).toBeInstanceOf(Date);
    expect(rows.slice(1).every(row => row.resolvedAt === null)).toBe(true);
    expect(mockFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ entityType: "ServiceHeartbeat" }) }));
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockResolveAlert).not.toHaveBeenCalled();
    await checkHeartbeatStaleness();
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
  });
  it("does NOT alert for stale auto-refresh-views when auto view-sync is OFF", async () => {
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "auto-refresh-views": hb("auto-refresh-views", true) },
      workerStartedAt: null,
    });
    const report = await checkHeartbeatStaleness();
    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(report.staleCount).toBe(0);
    expect(report.skippedDisabled).toContain("auto-refresh-views");
  });

  it("does NOT alert for the stale engagement-bot heartbeat (the bot is deleted, so its staleness is by design)", async () => {
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "engagement-bot": hb("engagement-bot", true) },
      workerStartedAt: null,
    });
    const report = await checkHeartbeatStaleness();
    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(report.skippedDisabled).toContain("engagement-bot");
  });

  it("DOES alert for a genuinely-stale real worker (drive-watcher)", async () => {
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "google-drive-watcher": hb("google-drive-watcher", true) },
      workerStartedAt: null,
    });
    const report = await checkHeartbeatStaleness();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({
      severity: "CRITICAL",
      entityId: "google-drive-watcher",
    });
    expect(report.staleCount).toBe(1);
  });

  it("DOES alert for stale auto-refresh-views when auto view-sync is ON (re-enabled)", async () => {
    mockGetSiteSettings.mockResolvedValue({ autoRefreshEnabled: true });
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "auto-refresh-views": hb("auto-refresh-views", true) },
      workerStartedAt: null,
    });
    await checkHeartbeatStaleness();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
  });

  it("fails OPEN (still alerts) when site settings can't be read", async () => {
    mockGetSiteSettings.mockRejectedValue(new Error("db down"));
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "auto-refresh-views": hb("auto-refresh-views", true) },
      workerStartedAt: null,
    });
    await checkHeartbeatStaleness();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
  });

  it("non-stale services never alert", async () => {
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "google-drive-watcher": hb("google-drive-watcher", false) },
      workerStartedAt: null,
    });
    const report = await checkHeartbeatStaleness();
    expect(mockRecordAlert).not.toHaveBeenCalled();
    expect(report.staleCount).toBe(0);
  });
});

describe("checkHeartbeatStaleness — auto-resolve on recovery", () => {
  it("fresh heartbeat + OPEN heartbeat alert → resolved exactly once, with the auto-resolve marker", async () => {
    mockFindMany.mockResolvedValue(openHeartbeatAlerts("google-drive-watcher"));
    mockResolveAlert.mockResolvedValue(1);
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "google-drive-watcher": hb("google-drive-watcher", false) },
      workerStartedAt: null,
    });

    const report = await checkHeartbeatStaleness();

    expect(mockFindMany).toHaveBeenCalledWith({
      where: {
        source: ALERT_SOURCES.INTERNAL_ALERTS,
        code: ALERT_CODES.WORKER_STALLED,
        entityType: "ServiceHeartbeat",
        resolvedAt: null,
      },
      select: { entityId: true },
    });
    expect(mockResolveAlert).toHaveBeenCalledTimes(1);
    expect(mockResolveAlert).toHaveBeenCalledWith({
      source: ALERT_SOURCES.INTERNAL_ALERTS,
      code: ALERT_CODES.WORKER_STALLED,
      entityType: "ServiceHeartbeat",
      entityId: "google-drive-watcher",
      resolvedBy: "auto/heartbeat-recovery",
    });
    expect(report.recoveredServices).toEqual(["google-drive-watcher"]);
  });

  it("fresh heartbeat + NO open alert → no resolveAlert call, no throw", async () => {
    mockFindMany.mockResolvedValue([]);
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "google-drive-watcher": hb("google-drive-watcher", false) },
      workerStartedAt: null,
    });

    const report = await checkHeartbeatStaleness();

    expect(mockResolveAlert).not.toHaveBeenCalled();
    expect(report.recoveredServices).toEqual([]);
  });

  it("fresh heartbeat + OPEN NON-heartbeat alert (different entity) → untouched", async () => {
    // A billing-alert row can never surface here in the first place because
    // the findMany query is hard-scoped to (INTERNAL_ALERTS, WORKER_STALLED);
    // simulate the DB layer faithfully by returning only entities that
    // actually match that scope, and assert the resolve call NEVER escapes
    // the heartbeat source+code — i.e. it can't be redirected at a billing
    // alert even if one happens to share the recovered service's name as its
    // entityId.
    mockFindMany.mockResolvedValue(openHeartbeatAlerts("stripe-reconciliation"));
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "stripe-reconciliation": hb("stripe-reconciliation", false) },
      workerStartedAt: null,
    });

    await checkHeartbeatStaleness();

    expect(mockResolveAlert).toHaveBeenCalledTimes(1);
    const call = mockResolveAlert.mock.calls[0][0];
    // Scope is fixed to the heartbeat class — never a billing source/code.
    expect(call.source).toBe(ALERT_SOURCES.INTERNAL_ALERTS);
    expect(call.code).toBe(ALERT_CODES.WORKER_STALLED);
  });

  it("stale heartbeat → alert NOT resolved", async () => {
    mockFindMany.mockResolvedValue(openHeartbeatAlerts("google-drive-watcher"));
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "google-drive-watcher": hb("google-drive-watcher", true) },
      workerStartedAt: null,
    });

    const report = await checkHeartbeatStaleness();

    expect(mockResolveAlert).not.toHaveBeenCalled();
    expect(report.recoveredServices).toEqual([]);
    // The stale service still gets its (deduped) CRITICAL fired.
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
  });

  it("service missing entirely from the heartbeat hash (not just stale) is NOT treated as recovered", async () => {
    mockFindMany.mockResolvedValue(openHeartbeatAlerts("google-drive-watcher"));
    // TTL-expired: the service never appears in `all.services` at all.
    mockReadAllHeartbeats.mockResolvedValue({
      services: {},
      workerStartedAt: null,
    });

    const report = await checkHeartbeatStaleness();

    expect(mockResolveAlert).not.toHaveBeenCalled();
    expect(report.recoveredServices).toEqual([]);
  });

  it("double recovery tick → second tick is a no-op (exact write counts)", async () => {
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "google-drive-watcher": hb("google-drive-watcher", false) },
      workerStartedAt: null,
    });

    // First tick: an open alert exists and gets resolved.
    mockFindMany.mockResolvedValueOnce(openHeartbeatAlerts("google-drive-watcher"));
    mockResolveAlert.mockResolvedValueOnce(1);
    const first = await checkHeartbeatStaleness();
    expect(mockResolveAlert).toHaveBeenCalledTimes(1);
    expect(first.recoveredServices).toEqual(["google-drive-watcher"]);

    // Second tick: the row is now resolved, so findMany's resolvedAt:null
    // filter no longer returns it — the auto-resolve pass calls resolveAlert
    // zero additional times (not a second resolve, not a throw).
    mockFindMany.mockResolvedValueOnce([]);
    const second = await checkHeartbeatStaleness();
    expect(mockResolveAlert).toHaveBeenCalledTimes(1); // still 1, not 2
    expect(second.recoveredServices).toEqual([]);
  });

  it("resolveAlert returning 0 (lost the race to a concurrent replica) is not reported as recovered", async () => {
    mockFindMany.mockResolvedValue(openHeartbeatAlerts("google-drive-watcher"));
    mockResolveAlert.mockResolvedValue(0);
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "google-drive-watcher": hb("google-drive-watcher", false) },
      workerStartedAt: null,
    });

    const report = await checkHeartbeatStaleness();

    expect(mockResolveAlert).toHaveBeenCalledTimes(1);
    expect(report.recoveredServices).toEqual([]);
  });
});

// ─── The two states the `stale` filter structurally cannot see ──────────────
//
// `stale` is computed from `lastRunAt` alone, so it is blind at both ends:
//   · a cron THROWING on every tick keeps a FRESH lastRunAt (QA D7), and
//   · a cron that has NEVER run has no entry at all (QA E2/G8/J5).
// Both used to be silence. These pin the two branches that ended it.

describe("checkHeartbeatStaleness — a FRESH heartbeat that reports status=error", () => {
  it("alerts, under its own code, and is NOT reported as stale", async () => {
    mockReadAllHeartbeats.mockResolvedValue({
      services: {
        "clip-retention-sweep": { ...hb("clip-retention-sweep", false), status: "error" as const, message: "AccessDenied" },
      },
      workerStartedAt: null,
    });

    const report = await checkHeartbeatStaleness();

    expect(report.erroringServices).toEqual(["clip-retention-sweep"]);
    expect(report.staleServices).toEqual([]);
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({
      source: ALERT_SOURCES.INTERNAL_ALERTS,
      // A DIFFERENT code from WORKER_STALLED on purpose — "running and failing"
      // and "not running" are separate incidents, and sharing a fingerprint
      // would let a recovery from one auto-resolve the other.
      code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
      entityType: "ServiceHeartbeat",
      entityId: "clip-retention-sweep",
    });
  });

  it("stays quiet for a service that is intentionally disabled", async () => {
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "engagement-bot": { ...hb("engagement-bot", false), status: "error" as const } },
      workerStartedAt: null,
    });

    const report = await checkHeartbeatStaleness();

    expect(report.erroringServices).toEqual([]);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});

// SPEC CHANGE (owner 2026-10-23, "Don't offer any credits."): the daily
// example cron in this block was credit-cycle-rollover, which is retired. The
// stand-in is stripe-reconciliation, another live daily housekeeping cron.
describe("credit-cycle-rollover is retired (2026-10-23)", () => {
  it("sits in the REAL RETIRED_HEARTBEAT_SERVICES and has no staleness threshold", async () => {
    const actual = await vi.importActual<typeof import("@/lib/worker-heartbeat")>("@/lib/worker-heartbeat");
    expect(actual.RETIRED_HEARTBEAT_SERVICES.has("credit-cycle-rollover")).toBe(true);
    expect(Object.keys(actual.STALE_THRESHOLDS)).not.toContain("credit-cycle-rollover");
  });
});

describe("checkHeartbeatStaleness — expected services that have NEVER written", () => {
  it("gives a newly started worker one full service cadence before calling an absent cron stalled", async () => {
    const now = new Date("2026-09-07T20:00:00.000Z");
    vi.spyOn(Date, "now").mockReturnValue(now.getTime());
    Object.assign(mockStaleThresholds, {
      "edit-request-timeout-sweep": 30 * 60_000,
      "stripe-reconciliation": 27 * 60 * 60_000,
    });
    mockReadAllHeartbeats.mockResolvedValue({
      services: {},
      workerStartedAt: new Date(now.getTime() - 2 * 60 * 60_000).toISOString(),
    });

    const report = await checkHeartbeatStaleness();

    expect(report.absentServices).toContain("edit-request-timeout-sweep");
    expect(report.absentServices).not.toContain("stripe-reconciliation");
  });

  it("reports a daily cron that is still absent after a full cadence", async () => {
    const now = new Date("2026-09-09T00:00:00.000Z");
    vi.spyOn(Date, "now").mockReturnValue(now.getTime());
    Object.assign(mockStaleThresholds, { "stripe-reconciliation": 27 * 60 * 60_000 });
    mockReadAllHeartbeats.mockResolvedValue({
      services: {},
      workerStartedAt: new Date(now.getTime() - 28 * 60 * 60_000).toISOString(),
    });

    const report = await checkHeartbeatStaleness();

    expect(report.absentServices).toContain("stripe-reconciliation");
  });

  it("reports the absent ones and does NOT file one alert row each", async () => {
    Object.assign(mockStaleThresholds, {
      "escrow-disburse": 1,
      "edit-request-timeout-sweep": 1,
      "stripe-reconciliation": 1,
    });
    mockReadAllHeartbeats.mockResolvedValue({
      services: { "escrow-disburse": hb("escrow-disburse", false) },
      workerStartedAt: null,
    });

    const report = await checkHeartbeatStaleness();

    expect(report.absentServices).toEqual(["edit-request-timeout-sweep", "stripe-reconciliation"]);
    // They ARE in staleServices — that is the field every caller pages on.
    expect(report.staleServices).toEqual(["edit-request-timeout-sweep", "stripe-reconciliation"]);
    expect(report.staleCount).toBe(2);
    // …but N CRITICAL rows for one fact is the storm `disabledServiceNames`
    // exists to avoid. worker/index.ts files ONE aggregate row instead.
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("never reports a disabled service as absent", async () => {
    Object.assign(mockStaleThresholds, { "engagement-bot": 1, "auto-refresh-views": 1 });
    mockReadAllHeartbeats.mockResolvedValue({ services: {}, workerStartedAt: null });

    const report = await checkHeartbeatStaleness();

    expect(report.absentServices).toEqual([]);
  });
});


describe("auto-refresh completed-with-errors alert and scoped recovery",()=>{
  const runAt="2026-09-07T17:20:08.413Z";
  function current(status:"ok"|"error"|"running",message:string,stale=false){
    mockGetSiteSettings.mockResolvedValue({autoRefreshEnabled:true});
    mockReadAllHeartbeats.mockResolvedValue({services:{"auto-refresh-views":{service:"auto-refresh-views",status,message,lastRunAt:runAt,stale}}});
  }
  it("37 failed accounts create the existing active ERROR alert with a scoped ownership marker",async()=>{
    current("error","Completed with errors: 76 users, 7613 posts synced, 37 errors");
    await checkHeartbeatStaleness();
    expect(mockRecordAlert).toHaveBeenCalledWith(expect.objectContaining({severity:"ERROR",code:ALERT_CODES.WORKER_UNHANDLED_ERROR,entityType:"ServiceHeartbeat",entityId:"auto-refresh-views",context:expect.objectContaining({heartbeatFailure:"auto-refresh-views",lastRunAt:runAt})}));
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });
  it("full clean completion atomically resolves only older monitor-owned auto-refresh incidents",async()=>{
    current("ok","76 users, 7613 posts synced, 0 errors");
    await checkHeartbeatStaleness();
    expect(mockUpdateMany).toHaveBeenCalledWith({where:{source:ALERT_SOURCES.INTERNAL_ALERTS,code:ALERT_CODES.WORKER_UNHANDLED_ERROR,entityType:"ServiceHeartbeat",entityId:"auto-refresh-views",resolvedAt:null,lastSeenAt:{lt:new Date(runAt)},context:{path:["heartbeatFailure"],equals:"auto-refresh-views"}},data:{resolvedAt:expect.any(Date),resolvedBy:"auto/auto-refresh-clean-completion"}});
    expect(mockResolveAlert).not.toHaveBeenCalled();
  });
  it("a clean same-day catch-up that resumed finished users also resolves",async()=>{
    current("ok","40 users, 3100 posts synced, 0 errors; 36 users already done today");
    await checkHeartbeatStaleness();
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["ok","40 users, 3100 posts synced, 0 errors; 36 users already done today; extra",false],
    ["ok","40 users, 3100 posts synced, 3 errors; 36 users already done today",false],
    ["ok","BOUNDED — 76 users, 7613 posts synced, 0 errors",false],
    ["ok","old arbitrary success",false],
    ["running","76 users, 7613 posts synced, 0 errors",false],
    ["ok","76 users, 7613 posts synced, 0 errors",true],
    ["ok","76 users, 7613 posts synced, 37 errors",false],
  ] as const)("does not resolve from incomplete or nonclean evidence",async(status,message,stale)=>{
    current(status,message,stale);await checkHeartbeatStaleness();expect(mockUpdateMany).not.toHaveBeenCalled();
  });
  it("a concurrently refreshed or already closed incident is a zero-row no-op",async()=>{
    current("ok","76 users, 7613 posts synced, 0 errors");mockUpdateMany.mockResolvedValue({count:0});
    await expect(checkHeartbeatStaleness()).resolves.toBeDefined();expect(mockUpdateMany).toHaveBeenCalledTimes(1);
  });
});

describe("normal heartbeat error recovery", () => {
  const completedAt = "2026-09-23T18:50:03.000Z";

  it("closes only an older open error for a fresh completed success", async () => {
    mockReadAllHeartbeats.mockResolvedValue({ services: {
      "stripe-reconciliation": { service: "stripe-reconciliation", status: "ok", message: "4 accounts checked", lastRunAt: completedAt, stale: false },
    }, workerStartedAt: null });
    await checkHeartbeatStaleness();
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { source: ALERT_SOURCES.INTERNAL_ALERTS, code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        entityType: "ServiceHeartbeat", entityId: "stripe-reconciliation", resolvedAt: null,
        lastSeenAt: { lt: new Date(completedAt) } },
      data: { resolvedAt: expect.any(Date), resolvedBy: "auto/heartbeat-error-recovery" },
    });
  });

  it.each([
    { status: "error", message: "Failed", stale: false },
    { status: "running", message: "Running", stale: false },
    { status: "ok", message: "Skipped: disabled; no Swello requests", stale: false },
    { status: "ok", message: "rotation skipped (not-errored-today)", stale: false },
    { status: "ok", message: "rotation skipped (retries-exhausted)", stale: false },
    { status: "ok", message: "4 accounts checked", stale: true },
    { status: "ok", message: "4 accounts checked", stale: false, time: "invalid" },
  ] as { status: string; message: string; stale: boolean; time?: string }[])("does not close on error, running, skipped, stale, or invalid completion", async ({ status, message, stale, time }) => {
    mockReadAllHeartbeats.mockResolvedValue({ services: {
      "stripe-reconciliation": { service: "stripe-reconciliation", status, message, lastRunAt: time ?? completedAt, stale },
    }, workerStartedAt: null });
    await checkHeartbeatStaleness();
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it("treats a completed summary with zero skipped items as successful", async () => {
    mockGetSiteSettings.mockResolvedValue({ autoRefreshEnabled: true, inspirationAutoRefresh: true });
    mockReadAllHeartbeats.mockResolvedValue({ services: {
      "refresh-orchestrator": { service: "refresh-orchestrator", status: "ok", message: "Scanned 0, skipped 0", lastRunAt: completedAt, stale: false },
    }, workerStartedAt: null });
    await checkHeartbeatStaleness();
    expect(mockUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ entityId: "refresh-orchestrator" }) }));
  });

  it.each([
    ["0 violation(s), treasury skipped, 0 stale reservation(s)", false],
    ["1 violation(s), treasury ok, 0 stale reservation(s)", false],
    ["Clean — 4 account(s), treasury OK", true],
  ])("requires a clean escrow reconciliation: %s", async (message, clean) => {
    mockReadAllHeartbeats.mockResolvedValue({ services: {
      "escrow-reconcile": { service: "escrow-reconcile", status: "ok", message, lastRunAt: completedAt, stale: false },
    }, workerStartedAt: null });
    await checkHeartbeatStaleness();
    expect(mockUpdateMany).toHaveBeenCalledTimes(clean ? 1 : 0);
  });

  it("uses an atomic newer-than-failure guard and leaves auto-refresh to its stricter path", async () => {
    mockUpdateMany.mockResolvedValue({ count: 0 }); // newer failure or another resolver won
    mockGetSiteSettings.mockResolvedValue({ autoRefreshEnabled: true });
    mockReadAllHeartbeats.mockResolvedValue({ services: {
      "stripe-reconciliation": { service: "stripe-reconciliation", status: "ok", lastRunAt: completedAt, stale: false },
      "auto-refresh-views": { service: "auto-refresh-views", status: "ok", message: "old arbitrary success", lastRunAt: completedAt, stale: false },
    }, workerStartedAt: null });
    await expect(checkHeartbeatStaleness()).resolves.toBeDefined();
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockUpdateMany.mock.calls[0][0].where.entityId).toBe("stripe-reconciliation");
    expect(mockUpdateMany.mock.calls[0][0].where.lastSeenAt).toEqual({ lt: new Date(completedAt) });
  });
});
