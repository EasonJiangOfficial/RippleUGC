/**
 * Tests for checkHeartbeatStaleness — specifically that stale heartbeats for
 * INTENTIONALLY-DISABLED services (auto view-sync off, warmup off) do NOT fire
 * the false-positive CRITICAL alerts that buried the System Health feed, while
 * a genuinely-stale real worker still alerts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockReadAllHeartbeats = vi.hoisted(() => vi.fn());
vi.mock("@/lib/worker-heartbeat", () => ({
  readAllHeartbeats: () => mockReadAllHeartbeats(),
}));

// Warmup OFF (prod) by default — flips engagement-bot into the disabled set.
const warmupFlag = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/feature-flags", () => ({
  get WARMUP_FEATURE_ENABLED() {
    return warmupFlag.value;
  },
}));

const mockGetSiteSettings = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => mockGetSiteSettings(),
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
}));
vi.mock("../record", () => ({
  recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
}));

import { checkHeartbeatStaleness } from "@/lib/alerts/heartbeat-staleness";

function hb(service: string, stale: boolean) {
  return {
    service,
    status: "ok" as const,
    lastRunAt: new Date(Date.now() - 9_000_000).toISOString(),
    stale,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  warmupFlag.value = false;
  mockGetSiteSettings.mockResolvedValue({ autoRefreshEnabled: false });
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

  it("does NOT alert for stale engagement-bot when warmup is OFF", async () => {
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
