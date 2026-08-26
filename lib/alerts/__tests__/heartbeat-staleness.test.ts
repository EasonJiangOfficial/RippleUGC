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
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockReadAllHeartbeats = vi.hoisted(() => vi.fn());
vi.mock("@/lib/worker-heartbeat", () => ({
  readAllHeartbeats: () => mockReadAllHeartbeats(),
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
vi.mock("@/lib/prisma", () => ({
  prisma: { systemAlert: { findMany: (...a: unknown[]) => mockFindMany(...a) } },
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
  mockGetSiteSettings.mockResolvedValue({ autoRefreshEnabled: false });
  // Default: no open heartbeat alerts, so the auto-resolve pass is a no-op
  // unless a test explicitly seeds openAlerts.
  mockFindMany.mockResolvedValue([]);
  mockResolveAlert.mockResolvedValue(1);
});

describe("checkHeartbeatStaleness — skips intentionally-disabled services", () => {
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
