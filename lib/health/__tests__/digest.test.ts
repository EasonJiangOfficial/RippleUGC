/**
 * Integration tests for the health-alert digest run body.
 *
 * Mocks prisma (alert selection) + the email senders. Verifies the selection
 * filter, the CRITICAL-immediate path, the ERROR-digest path, the 10-min bucket
 * key, and that a burst of ERROR codes batches into a single digest call.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, sendDigestMock, sendCriticalMock } = vi.hoisted(() => ({
  prismaMock: { systemAlert: { findMany: vi.fn() } },
  sendDigestMock: vi.fn(),
  sendCriticalMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/email/admin-alerts", () => ({
  sendHealthAlertDigest: sendDigestMock,
  sendCriticalAlert: sendCriticalMock,
}));

import { runHealthAlertDigest, bucket10min, DIGEST_LOOKBACK_MS } from "../digest";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "a1",
    severity: "ERROR",
    source: "worker/x",
    code: "C",
    message: "m",
    occurrenceCount: 1,
    lastSeenAt: new Date("2026-06-08T14:30:00Z"),
    reopenCount: 0,
    ...overrides,
  };
}

beforeEach(() => {
  prismaMock.systemAlert.findMany.mockReset();
  sendDigestMock.mockReset().mockResolvedValue([{ to: "a@x.com", deduped: false }]);
  sendCriticalMock.mockReset().mockResolvedValue([{ to: "a@x.com", deduped: false }]);
});

describe("bucket10min", () => {
  it("floors minutes to the 10-min bucket (UTC)", () => {
    expect(bucket10min(new Date("2026-06-08T14:32:10Z"))).toBe("2026-06-08-1430");
    expect(bucket10min(new Date("2026-06-08T14:39:59Z"))).toBe("2026-06-08-1430");
    expect(bucket10min(new Date("2026-06-08T14:40:00Z"))).toBe("2026-06-08-1440");
    expect(bucket10min(new Date("2026-06-08T09:05:00Z"))).toBe("2026-06-08-0900");
  });

  it("two ticks within the same window share a key", () => {
    const a = bucket10min(new Date("2026-06-08T14:31:00Z"));
    const b = bucket10min(new Date("2026-06-08T14:38:00Z"));
    expect(a).toBe(b);
  });
});

describe("selection filter", () => {
  it("queries resolvedAt:null, ERROR+CRITICAL, lastSeenAt > since", async () => {
    prismaMock.systemAlert.findMany.mockResolvedValueOnce([]);
    const now = new Date("2026-06-08T14:35:00Z");
    await runHealthAlertDigest(now);
    const where = prismaMock.systemAlert.findMany.mock.calls[0][0].where;
    expect(where.resolvedAt).toBeNull();
    expect(where.severity).toEqual({ in: ["ERROR", "CRITICAL"] });
    expect(where.lastSeenAt.gt).toEqual(new Date(now.getTime() - DIGEST_LOOKBACK_MS));
  });

  it("zero alerts → no emails sent", async () => {
    prismaMock.systemAlert.findMany.mockResolvedValueOnce([]);
    const r = await runHealthAlertDigest();
    expect(sendDigestMock).not.toHaveBeenCalled();
    expect(sendCriticalMock).not.toHaveBeenCalled();
    expect(r).toEqual({
      errorAlerts: 0,
      criticalAlerts: 0,
      digestSent: false,
      criticalSent: 0,
    });
  });
});

describe("CRITICAL immediate path", () => {
  it("each CRITICAL is emailed immediately, NOT in the digest", async () => {
    prismaMock.systemAlert.findMany.mockResolvedValueOnce([
      row({ id: "c1", severity: "CRITICAL" }),
      row({ id: "c2", severity: "CRITICAL" }),
    ]);
    const r = await runHealthAlertDigest();
    expect(sendCriticalMock).toHaveBeenCalledTimes(2);
    expect(sendDigestMock).not.toHaveBeenCalled(); // no ERRORs → no digest
    expect(r.criticalAlerts).toBe(2);
    expect(r.criticalSent).toBe(2);
  });

  it("a fully-deduped CRITICAL is not counted as freshly paged", async () => {
    sendCriticalMock.mockResolvedValueOnce([{ to: "a@x.com", deduped: true }]);
    prismaMock.systemAlert.findMany.mockResolvedValueOnce([
      row({ id: "c1", severity: "CRITICAL" }),
    ]);
    const r = await runHealthAlertDigest();
    expect(r.criticalSent).toBe(0);
  });
});

describe("ERROR digest path", () => {
  it("ERROR rows are batched into a single digest with the window key", async () => {
    prismaMock.systemAlert.findMany.mockResolvedValueOnce([
      row({ id: "e1" }),
      row({ id: "e2" }),
    ]);
    const r = await runHealthAlertDigest(new Date("2026-06-08T14:35:00Z"));
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    const [alerts, windowKey] = sendDigestMock.mock.calls[0];
    expect(alerts).toHaveLength(2);
    expect(windowKey).toBe("2026-06-08-1430");
    expect(r.errorAlerts).toBe(2);
    expect(r.digestSent).toBe(true);
  });

  it("8 ERROR codes → ONE digest call (burst batched)", async () => {
    prismaMock.systemAlert.findMany.mockResolvedValueOnce(
      Array.from({ length: 8 }, (_, i) => row({ id: `e${i}`, code: `C${i}` })),
    );
    await runHealthAlertDigest();
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    expect(sendDigestMock.mock.calls[0][0]).toHaveLength(8);
  });

  it("mixed ERROR + CRITICAL: criticals immediate, errors digested", async () => {
    prismaMock.systemAlert.findMany.mockResolvedValueOnce([
      row({ id: "c1", severity: "CRITICAL" }),
      row({ id: "e1", severity: "ERROR" }),
      row({ id: "e2", severity: "ERROR" }),
    ]);
    const r = await runHealthAlertDigest();
    expect(sendCriticalMock).toHaveBeenCalledTimes(1);
    expect(sendDigestMock).toHaveBeenCalledTimes(1);
    expect(sendDigestMock.mock.calls[0][0]).toHaveLength(2); // only the 2 errors
    expect(r.criticalAlerts).toBe(1);
    expect(r.errorAlerts).toBe(2);
  });
});
