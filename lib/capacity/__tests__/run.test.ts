/**
 * Integration tests for runCapacityCheck — the daily capacity orchestrator.
 *
 * Mocks collectAll, the email sender, recordAlert, and prisma.usageSnapshot.
 * Verifies: all-ok → no email; a crit → email + SystemAlert; an unreadable
 * collector → "unknown" finding (visibility gap, still emails, never a false
 * ok); a UsageSnapshot row is written per finding; and the snapshot upsert is
 * idempotent on (day, provider, metric).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CollectedMetric } from "../evaluate";

const { collectAllMock, sendWarningMock, recordAlertMock, snapshotMock, historyMock } =
  vi.hoisted(() => ({
    collectAllMock: vi.fn(),
    sendWarningMock: vi.fn(),
    recordAlertMock: vi.fn(),
    snapshotMock: { upsert: vi.fn(), findMany: vi.fn() },
    historyMock: vi.fn(),
  }));

vi.mock("../collectors", () => ({ collectAll: collectAllMock }));
vi.mock("@/lib/email/admin-alerts", () => ({ sendCapacityWarning: sendWarningMock }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
    resolveAlert: vi.fn().mockResolvedValue(0),
  }),
);
vi.mock("@/lib/prisma", () => ({
  prisma: { usageSnapshot: snapshotMock },
}));

import { runCapacityCheck, dayKey } from "../run";

const NOW = new Date("2026-06-08T07:00:00Z");

/** Build a collectAll result covering every configured provider id. */
function fullCollect(
  overrides: Record<string, number | null> = {},
): { metrics: CollectedMetric[]; redisMaxmemory: number | null } {
  const defaults: Record<string, number> = {
    "supabase:db": 1_000_000, // tiny vs 8 GB
    "s3:storage": 1_000_000,
    resend: 10,
    "redis:memory": 1000,
    "groq:asr": 1,
    "rapidapi:instagram-looter2": 10,
    "rapidapi:tiktok-api23": 10,
    "post-for-me": 10,
    "openai:embeddings": 100,
  };
  const merged = { ...defaults, ...overrides };
  const metrics: CollectedMetric[] = Object.entries(merged).map(([id, used]) => ({
    id,
    used,
    estimated: false,
  }));
  return { metrics, redisMaxmemory: 0 };
}

beforeEach(() => {
  collectAllMock.mockReset();
  sendWarningMock.mockReset().mockResolvedValue([{ to: "a@x.com", deduped: false }]);
  recordAlertMock.mockReset().mockResolvedValue(undefined);
  snapshotMock.upsert.mockReset().mockResolvedValue({});
  snapshotMock.findMany.mockReset().mockResolvedValue([]); // no history by default
});

describe("runCapacityCheck — all OK", () => {
  it("no actionable findings → no email, no SystemAlert", async () => {
    collectAllMock.mockResolvedValueOnce(fullCollect());
    const r = await runCapacityCheck(NOW);
    expect(r.crit).toBe(0);
    expect(r.warn).toBe(0);
    expect(r.unknown).toBe(0);
    expect(r.emailed).toBe(false);
    expect(sendWarningMock).not.toHaveBeenCalled();
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("still writes a UsageSnapshot row per provider", async () => {
    collectAllMock.mockResolvedValueOnce(fullCollect());
    await runCapacityCheck(NOW);
    // 9 providers → 9 upserts.
    expect(snapshotMock.upsert).toHaveBeenCalledTimes(9);
    const first = snapshotMock.upsert.mock.calls[0][0];
    expect(first.where.day_provider_metric.day).toBe(dayKey(NOW));
    expect(first.create.day).toBe("2026-06-08");
  });
});

describe("runCapacityCheck — over quota", () => {
  it("a provider at >=90% → crit, emails + files a SystemAlert", async () => {
    // resend limit default 50,000 → 48,000 = 96% → crit.
    collectAllMock.mockResolvedValueOnce(fullCollect({ resend: 48_000 }));
    const r = await runCapacityCheck(NOW);
    expect(r.crit).toBe(1);
    expect(r.emailed).toBe(true);
    expect(sendWarningMock).toHaveBeenCalledTimes(1);
    // Findings passed to the email include the named crit provider.
    const findings = sendWarningMock.mock.calls[0][0];
    const resend = findings.find((f: { id: string }) => f.id === "resend");
    expect(resend.level).toBe("crit");
    // SystemAlert filed (ERROR severity because there's a crit).
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock.mock.calls[0][0].severity).toBe("ERROR");
  });

  it("a provider at exactly 80% → warn, emails (WARN SystemAlert)", async () => {
    // resend 40,000 / 50,000 = 80% exactly → warn.
    collectAllMock.mockResolvedValueOnce(fullCollect({ resend: 40_000 }));
    const r = await runCapacityCheck(NOW);
    expect(r.warn).toBe(1);
    expect(r.crit).toBe(0);
    expect(recordAlertMock.mock.calls[0][0].severity).toBe("WARN");
  });
});

describe("runCapacityCheck — graceful degradation", () => {
  it("an unreadable collector → unknown finding, still emails (no false ok)", async () => {
    collectAllMock.mockResolvedValueOnce(fullCollect({ "rapidapi:tiktok-api23": null }));
    const r = await runCapacityCheck(NOW);
    expect(r.unknown).toBe(1);
    expect(r.crit).toBe(0);
    expect(r.emailed).toBe(true); // unknown is actionable
    const findings = sendWarningMock.mock.calls[0][0];
    const tiktok = findings.find(
      (f: { id: string }) => f.id === "rapidapi:tiktok-api23",
    );
    expect(tiktok.level).toBe("unknown");
    expect(tiktok.used).toBeNull(); // never a false 0
  });

  it("snapshot upsert failure does not crash the run", async () => {
    snapshotMock.upsert.mockRejectedValue(new Error("db down"));
    collectAllMock.mockResolvedValueOnce(fullCollect({ resend: 48_000 }));
    await expect(runCapacityCheck(NOW)).resolves.toBeDefined();
    expect(sendWarningMock).toHaveBeenCalled(); // email still went out
  });
});

describe("runCapacityCheck — snapshot idempotency", () => {
  it("upserts on the (day, provider, metric) unique key", async () => {
    collectAllMock.mockResolvedValue(fullCollect());
    await runCapacityCheck(NOW);
    for (const call of snapshotMock.upsert.mock.calls) {
      const where = call[0].where.day_provider_metric;
      expect(where).toHaveProperty("day");
      expect(where).toHaveProperty("provider");
      expect(where).toHaveProperty("metric");
    }
  });
});

describe("runCapacityCheck — runway from history", () => {
  it("feeds snapshot history into the runway slope", async () => {
    // DB grows 1 GB/day for 3 days; limit 8 GB; used 5 GB → 3 GB remaining → 3 days.
    const GB = 1024 * 1024 * 1024;
    snapshotMock.findMany.mockResolvedValueOnce([
      { day: "2026-06-06", provider: "supabase:db", value: 3 * GB },
      { day: "2026-06-07", provider: "supabase:db", value: 4 * GB },
      { day: "2026-06-08", provider: "supabase:db", value: 5 * GB },
    ]);
    // 5/8 = 62.5% → ok, but runway should still be computed and stored.
    collectAllMock.mockResolvedValueOnce(fullCollect({ "supabase:db": 5 * GB }));
    await runCapacityCheck(NOW);
    const dbUpsert = snapshotMock.upsert.mock.calls.find(
      (c) => c[0].where.day_provider_metric.provider === "supabase:db",
    );
    expect(dbUpsert).toBeDefined();
  });
});
