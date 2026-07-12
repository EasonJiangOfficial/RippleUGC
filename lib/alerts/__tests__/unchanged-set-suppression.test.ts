/**
 * Tests for lib/alerts/unchanged-set-suppression.ts.
 *
 * Decisive properties:
 *   - Same set twice in a row → the SECOND check suppresses (no re-alert).
 *   - The set CHANGES (member added or removed) → never suppressed, even
 *     within the heartbeat window.
 *   - Even an unchanged set re-alerts once the heartbeat window elapses.
 *   - A RESOLVED incident is never suppressed (an operator closed it; the
 *     next real recurrence must be visible, not silently swallowed).
 *   - Any DB read failure fails OPEN (never suppresses).
 *   - hashIdSet is order-independent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    systemAlert: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  shouldSuppressUnchangedSetAlert,
  hashIdSet,
  DEFAULT_HEARTBEAT_MS,
} from "../unchanged-set-suppression";
import { ALERT_CODES, ALERT_SOURCES } from "../registry";

const NOW = new Date("2026-07-11T12:00:00.000Z").getTime();

beforeEach(() => {
  vi.clearAllMocks();
});

describe("hashIdSet", () => {
  it("is order-independent — the same members in any order hash identically", () => {
    expect(hashIdSet(["a", "b", "c"])).toBe(hashIdSet(["c", "a", "b"]));
  });

  it("a different set of members hashes differently", () => {
    expect(hashIdSet(["a", "b"])).not.toBe(hashIdSet(["a", "b", "c"]));
  });

  it("empty set has a stable, deterministic hash", () => {
    expect(hashIdSet([])).toBe(hashIdSet([]));
  });
});

describe("shouldSuppressUnchangedSetAlert", () => {
  const baseOpts = {
    source: ALERT_SOURCES.CRON_SCHEDULED_RECOVERY,
    code: ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    ids: ["s1", "s2", "s3"],
  };

  it("no existing row (first-ever alert) → NOT suppressed", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValue(null);
    const decision = await shouldSuppressUnchangedSetAlert({ ...baseOpts, now: NOW });
    expect(decision.suppress).toBe(false);
    expect(decision.setFingerprint).toBe(hashIdSet(baseOpts.ids));
  });

  it("SAME set, recently seen, still open → suppressed (the decisive noise fix)", async () => {
    const setFingerprint = hashIdSet(baseOpts.ids);
    prismaMock.systemAlert.findUnique.mockResolvedValue({
      context: { setFingerprint },
      lastSeenAt: new Date(NOW - 60_000), // 1 min ago
      resolvedAt: null,
    });
    const decision = await shouldSuppressUnchangedSetAlert({ ...baseOpts, now: NOW });
    expect(decision.suppress).toBe(true);
  });

  it("set CHANGED (a new id appears) → NOT suppressed even though the row is fresh", async () => {
    const oldFingerprint = hashIdSet(["s1", "s2"]); // missing s3 — the set grew
    prismaMock.systemAlert.findUnique.mockResolvedValue({
      context: { setFingerprint: oldFingerprint },
      lastSeenAt: new Date(NOW - 60_000),
      resolvedAt: null,
    });
    const decision = await shouldSuppressUnchangedSetAlert({ ...baseOpts, now: NOW });
    expect(decision.suppress).toBe(false);
  });

  it("set CHANGED (a member cleared) → NOT suppressed", async () => {
    const oldFingerprint = hashIdSet(["s1", "s2", "s3", "s4"]); // s4 cleared
    prismaMock.systemAlert.findUnique.mockResolvedValue({
      context: { setFingerprint: oldFingerprint },
      lastSeenAt: new Date(NOW - 60_000),
      resolvedAt: null,
    });
    const decision = await shouldSuppressUnchangedSetAlert({ ...baseOpts, now: NOW });
    expect(decision.suppress).toBe(false);
  });

  it("unchanged set but the heartbeat window has elapsed (24h default) → NOT suppressed (re-alerts as a heartbeat)", async () => {
    const setFingerprint = hashIdSet(baseOpts.ids);
    prismaMock.systemAlert.findUnique.mockResolvedValue({
      context: { setFingerprint },
      lastSeenAt: new Date(NOW - DEFAULT_HEARTBEAT_MS - 1),
      resolvedAt: null,
    });
    const decision = await shouldSuppressUnchangedSetAlert({ ...baseOpts, now: NOW });
    expect(decision.suppress).toBe(false);
  });

  it("unchanged set exactly AT the heartbeat boundary minus 1ms → still suppressed", async () => {
    const setFingerprint = hashIdSet(baseOpts.ids);
    prismaMock.systemAlert.findUnique.mockResolvedValue({
      context: { setFingerprint },
      lastSeenAt: new Date(NOW - DEFAULT_HEARTBEAT_MS + 1),
      resolvedAt: null,
    });
    const decision = await shouldSuppressUnchangedSetAlert({ ...baseOpts, now: NOW });
    expect(decision.suppress).toBe(true);
  });

  it("a custom heartbeatMs override is honored", async () => {
    const setFingerprint = hashIdSet(baseOpts.ids);
    prismaMock.systemAlert.findUnique.mockResolvedValue({
      context: { setFingerprint },
      lastSeenAt: new Date(NOW - 2 * 60 * 60 * 1000), // 2h ago
      resolvedAt: null,
    });
    // 1h heartbeat → 2h-old row is past the window → NOT suppressed.
    const decision = await shouldSuppressUnchangedSetAlert({
      ...baseOpts,
      now: NOW,
      heartbeatMs: 60 * 60 * 1000,
    });
    expect(decision.suppress).toBe(false);
  });

  it("the incident was RESOLVED (an operator closed it) → NOT suppressed even with a matching set fingerprint", async () => {
    const setFingerprint = hashIdSet(baseOpts.ids);
    prismaMock.systemAlert.findUnique.mockResolvedValue({
      context: { setFingerprint },
      lastSeenAt: new Date(NOW - 60_000),
      resolvedAt: new Date(NOW - 30_000), // resolved
    });
    const decision = await shouldSuppressUnchangedSetAlert({ ...baseOpts, now: NOW });
    expect(decision.suppress).toBe(false);
  });

  it("context is missing/malformed (no setFingerprint field) → NOT suppressed (defensive)", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValue({
      context: { somethingElse: true },
      lastSeenAt: new Date(NOW - 60_000),
      resolvedAt: null,
    });
    const decision = await shouldSuppressUnchangedSetAlert({ ...baseOpts, now: NOW });
    expect(decision.suppress).toBe(false);
  });

  it("context is null → NOT suppressed (defensive)", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValue({
      context: null,
      lastSeenAt: new Date(NOW - 60_000),
      resolvedAt: null,
    });
    const decision = await shouldSuppressUnchangedSetAlert({ ...baseOpts, now: NOW });
    expect(decision.suppress).toBe(false);
  });

  it("a DB read failure FAILS OPEN — never suppresses on error", async () => {
    prismaMock.systemAlert.findUnique.mockRejectedValue(new Error("timeout"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const decision = await shouldSuppressUnchangedSetAlert({ ...baseOpts, now: NOW });
      expect(decision.suppress).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("empty ids set (nothing abandoned) still computes a stable fingerprint and is not suppressed on first sight", async () => {
    prismaMock.systemAlert.findUnique.mockResolvedValue(null);
    const decision = await shouldSuppressUnchangedSetAlert({
      ...baseOpts,
      ids: [],
      now: NOW,
    });
    expect(decision.suppress).toBe(false);
    expect(decision.setFingerprint).toBe(hashIdSet([]));
  });
});
