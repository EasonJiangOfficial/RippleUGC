/**
 * Bounded fan-out + 1:1 decision notify + rate-limit fail-closed (plan §5,
 * F6/F7). Real 2-connection concurrency is DEFERRED (CONCERN §11) — these prove
 * the query shape, poster exclusion, cap, chunk isolation, dedupe key, and that
 * every limiter call is failClosed.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  memberFindMany: vi.fn(),
  createMany: vi.fn(),
  createInApp: vi.fn(),
  checkRateLimit: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...a: unknown[]) => h.userFindUnique(...a) },
    brandMembership: { findMany: (...a: unknown[]) => h.memberFindMany(...a) },
    notification: { createMany: (...a: unknown[]) => h.createMany(...a) },
  },
}));
vi.mock("@/lib/notification-service", () => ({
  createInAppNotification: (...a: unknown[]) => h.createInApp(...a),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => h.checkRateLimit(...a),
}));

import {
  fanOutOpportunityOpen,
  notifyApplicationDecision,
  MAX_FANOUT,
} from "../notifications";
import { enforceRateLimits, decisionChecks } from "../rate-limits";

const ORG_ON = { alertsEnabled: true, opportunitiesEnabled: true, brandName: "Club" };

describe("fanOutOpportunityOpen", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.userFindUnique.mockResolvedValue(ORG_ON);
    h.createMany.mockResolvedValue({ count: 0 });
  });

  it("skips entirely unless BOTH alertsEnabled AND opportunitiesEnabled", async () => {
    h.userFindUnique.mockResolvedValue({ alertsEnabled: false, opportunitiesEnabled: true, brandName: "X" });
    const r = await fanOutOpportunityOpen({ communityId: "c", posterId: "p", opportunityId: "o", opportunityTitle: "t" });
    expect(r.dispatched).toBe(false);
    expect(h.memberFindMany).not.toHaveBeenCalled();
  });

  it("queries recipients capped + ordered IN THE DB, poster excluded", async () => {
    h.memberFindMany.mockResolvedValue([{ creatorId: "m1" }, { creatorId: "m2" }]);
    h.createMany.mockResolvedValue({ count: 2 });
    const r = await fanOutOpportunityOpen({ communityId: "c", posterId: "poster", opportunityId: "o", opportunityTitle: "New gig" });
    expect(h.memberFindMany).toHaveBeenCalledWith({
      where: { brandId: "c", creatorId: { not: "poster" } },
      select: { creatorId: true },
      orderBy: { creatorId: "asc" },
      take: MAX_FANOUT + 1,
    });
    const data = h.createMany.mock.calls[0][0].data;
    expect(data[0]).toMatchObject({
      userId: "m1",
      type: "COMMUNITY_OPPORTUNITY_OPEN",
      dedupeKey: "opp-open:o:m1",
    });
    expect(h.createMany.mock.calls[0][0].skipDuplicates).toBe(true);
    expect(r.delivered).toBe(2);
    expect(r.dispatched).toBe(true);
  });

  it("truncates a roster beyond MAX_FANOUT", async () => {
    const rows = Array.from({ length: MAX_FANOUT + 1 }, (_, i) => ({ creatorId: `m${i}` }));
    h.memberFindMany.mockResolvedValue(rows);
    h.createMany.mockResolvedValue({ count: 1000 });
    const r = await fanOutOpportunityOpen({ communityId: "c", posterId: "p", opportunityId: "o", opportunityTitle: "t" });
    expect(r.truncated).toBe(true);
    expect(r.recipients).toBe(MAX_FANOUT);
  });

  it("a failing chunk is isolated — others written, never throws", async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({ creatorId: `m${i}` }));
    h.memberFindMany.mockResolvedValue(rows);
    h.createMany
      .mockResolvedValueOnce({ count: 1000 })
      .mockRejectedValueOnce(new Error("db blip"))
      .mockResolvedValueOnce({ count: 500 });
    const r = await fanOutOpportunityOpen({ communityId: "c", posterId: "p", opportunityId: "o", opportunityTitle: "t" });
    expect(r.delivered).toBe(1500); // 1000 + 500, middle chunk lost
    expect(h.createMany).toHaveBeenCalledTimes(3);
  });
});

describe("notifyApplicationDecision", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.createInApp.mockResolvedValue({ ok: true });
  });

  it("ACCEPTED→DECLINED→ACCEPTED yields THREE distinct dedupe keys (not suppressed)", async () => {
    for (const [status, version] of [["ACCEPTED", 1], ["DECLINED", 2], ["ACCEPTED", 3]] as const) {
      await notifyApplicationDecision({
        applicantId: "m1", communityId: "c", opportunityTitle: "t",
        status, appId: "app-9", decisionVersion: version,
      });
    }
    const keys = h.createInApp.mock.calls.map((c) => c[0].dedupeKey);
    expect(keys).toEqual([
      "app-decided:app-9:1",
      "app-decided:app-9:2",
      "app-decided:app-9:3",
    ]);
    expect(new Set(keys).size).toBe(3);
  });

  it("skips a tombstoned (null) applicant", async () => {
    await notifyApplicationDecision({
      applicantId: null, communityId: "c", opportunityTitle: "t",
      status: "DECLINED", appId: "a", decisionVersion: 1,
    });
    expect(h.createInApp).not.toHaveBeenCalled();
  });
});

describe("enforceRateLimits", () => {
  beforeEach(() => vi.clearAllMocks());

  it("passes failClosed:true on EVERY check (deny on Redis error)", async () => {
    h.checkRateLimit.mockResolvedValue({ allowed: true, remaining: 1, retryAfterSec: 0 });
    await enforceRateLimits(decisionChecks("u", "c", "app-1"));
    for (const call of h.checkRateLimit.mock.calls) {
      expect(call[1]).toMatchObject({ failClosed: true });
    }
  });

  it("a denied check returns its code (per-app reversal → too_many_reversals)", async () => {
    h.checkRateLimit.mockImplementation(async (key: string) =>
      key.startsWith("app-reversal:")
        ? { allowed: false, remaining: 0, retryAfterSec: 60 }
        : { allowed: true, remaining: 1, retryAfterSec: 0 },
    );
    const r = await enforceRateLimits(decisionChecks("u", "c", "app-1"));
    expect(r.allowed).toBe(false);
    expect(r.code).toBe("too_many_reversals");
  });
});
