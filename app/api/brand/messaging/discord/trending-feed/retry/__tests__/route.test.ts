/**
 * POST /api/brand/messaging/discord/trending-feed/retry (U9, plan §9.1).
 * "Retry now" clears blockedAt/blockedReason and re-enqueues every
 * BLOCKED_PERMISSION delivery under the org's config.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const requireBrandSession = vi.fn();
vi.mock("@/lib/brand-auth", () => ({ requireBrandSession: () => requireBrandSession() }));

const findFirstConfig = vi.fn();
const updateConfig = vi.fn();
const findManyDelivery = vi.fn();
const updateManyDelivery = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    discordTrendingFeedConfig: {
      findFirst: (...a: unknown[]) => findFirstConfig(...a),
      update: (...a: unknown[]) => updateConfig(...a),
    },
    discordTrendDelivery: {
      findMany: (...a: unknown[]) => findManyDelivery(...a),
      updateMany: (...a: unknown[]) => updateManyDelivery(...a),
    },
  },
}));

const enqueueTrendDelivery = vi.fn();
vi.mock("@/lib/queue", () => ({ enqueueTrendDelivery: (...a: unknown[]) => enqueueTrendDelivery(...a) }));

const assertCommunityAllowed = vi.fn();
vi.mock("@/lib/community/gating", () => ({
  assertCommunityAllowed: (...a: unknown[]) => assertCommunityAllowed(...a),
}));

import { POST } from "@/app/api/brand/messaging/discord/trending-feed/retry/route";

beforeEach(() => {
  vi.clearAllMocks();
  requireBrandSession.mockResolvedValue({ brandId: "brand1", userId: "brand1", teamRole: "OWNER", error: null });
  assertCommunityAllowed.mockResolvedValue(null);
});

it("propagates a non-authority-seat refusal", async () => {
  const err = new Response(JSON.stringify({ error: "nope" }), { status: 403 });
  requireBrandSession.mockResolvedValue({ brandId: null, userId: null, teamRole: null, error: err });
  const res = await POST();
  expect(res).toBe(err as unknown as Response);
});

it("404s when the org has no configured feed", async () => {
  findFirstConfig.mockResolvedValue(null);
  const res = await POST();
  expect(res.status).toBe(404);
});

it("clears blockedAt/blockedReason and re-enqueues every BLOCKED_PERMISSION delivery", async () => {
  findFirstConfig.mockResolvedValue({ id: "cfg1", blockedAt: new Date(), blockedReason: "401" });
  findManyDelivery.mockResolvedValue([{ id: "d1" }, { id: "d2" }]);

  const res = await POST();

  expect(updateConfig).toHaveBeenCalledWith({
    where: { id: "cfg1" },
    data: { blockedAt: null, blockedReason: null, blockedCode: null },
  });
  expect(updateManyDelivery).toHaveBeenCalledWith({
    where: { id: { in: ["d1", "d2"] } },
    data: { status: "RETRYABLE", nextAttemptAt: null },
  });
  expect(enqueueTrendDelivery).toHaveBeenCalledWith("d1");
  expect(enqueueTrendDelivery).toHaveBeenCalledWith("d2");
  const json = await res.json();
  expect(json).toEqual({ success: true, reenqueued: 2 });
});

it("clears the block even with nothing to re-enqueue", async () => {
  findFirstConfig.mockResolvedValue({ id: "cfg1", blockedAt: new Date(), blockedReason: "401" });
  findManyDelivery.mockResolvedValue([]);
  const res = await POST();
  const json = await res.json();
  expect(json).toEqual({ success: true, reenqueued: 0 });
  expect(enqueueTrendDelivery).not.toHaveBeenCalled();
});

it("refuses a COMMUNITY org: it lifts its stop by re-saving its Inspo channel", async () => {
  const refusal = new Response(JSON.stringify({ error: "Not available for communities" }), { status: 403 });
  assertCommunityAllowed.mockResolvedValue(refusal);
  const res = await POST();
  expect(res).toBe(refusal as unknown as Response);
  expect(assertCommunityAllowed).toHaveBeenCalledWith("brand1");
  expect(updateConfig).not.toHaveBeenCalled();
  expect(enqueueTrendDelivery).not.toHaveBeenCalled();
});
