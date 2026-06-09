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

import {
  runHealthAlertDigest,
  bucket10min,
  digestWindowKey,
  DIGEST_LOOKBACK_MS,
} from "../digest";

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

describe("digestWindowKey — keyed on the alert event, not now", () => {
  it("uses the NEWEST lastSeenAt bucket in the batch", () => {
    const key = digestWindowKey([
      { lastSeenAt: new Date("2026-06-08T14:31:00Z") },
      { lastSeenAt: new Date("2026-06-08T14:39:30Z") }, // newest → 1430
    ]);
    expect(key).toBe("2026-06-08-1430");
  });

  it("is independent of `now` — the same alert yields the same key across ticks", () => {
    // A single alert seen at 14:39:30, reselected by an overlapping lookback on
    // two different ticks, must produce ONE key (the alert's own bucket).
    const alert = [{ lastSeenAt: new Date("2026-06-08T14:39:30Z") }];
    expect(digestWindowKey(alert)).toBe("2026-06-08-1430");
    // 14:50 tick still reselects it (within 11-min lookback) — same key.
    expect(digestWindowKey(alert)).toBe("2026-06-08-1430");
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

  it("boundary alert across two overlapping ticks → ONE messageKey (no double-send)", async () => {
    // An ERROR seen at 14:39:30, near the 1430/1440 boundary. The 11-min
    // lookback means BOTH the 14:40 tick and the 14:50 tick reselect it.
    const boundary = row({ id: "e-boundary", lastSeenAt: new Date("2026-06-08T14:39:30Z") });
    prismaMock.systemAlert.findMany
      .mockResolvedValueOnce([boundary]) // 14:40 tick
      .mockResolvedValueOnce([boundary]); // 14:50 tick (overlap reselects it)

    await runHealthAlertDigest(new Date("2026-06-08T14:40:00Z"));
    await runHealthAlertDigest(new Date("2026-06-08T14:50:00Z"));

    expect(sendDigestMock).toHaveBeenCalledTimes(2);
    const firstKey = sendDigestMock.mock.calls[0][1];
    const secondKey = sendDigestMock.mock.calls[1][1];
    // Same messageKey both ticks → EmailOutbox dedupe collapses to one email.
    // (Were the key derived from `now`, these would be 1440 vs 1450 → 2 emails.)
    expect(firstKey).toBe("2026-06-08-1430");
    expect(secondKey).toBe("2026-06-08-1430");
    expect(firstKey).toBe(secondKey);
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
