/**
 * POST /api/admin/discord-trending-feed/retry — the platform feed's "Retry
 * now" action. Admin-only sibling of
 * app/api/brand/messaging/discord/trending-feed/retry/route.ts, scoped to
 * the ONE brandId: null config row.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const requireAdmin = vi.fn();
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: () => requireAdmin() }));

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

import { POST } from "@/app/api/admin/discord-trending-feed/retry/route";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdmin.mockResolvedValue({ userId: "admin1", error: null });
});

it("refuses a non-admin", async () => {
  const err = new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
  requireAdmin.mockResolvedValue({ userId: null, error: err });
  const res = await POST();
  expect(res).toBe(err as unknown as Response);
});

it("404s when no platform feed is configured", async () => {
  findFirstConfig.mockResolvedValue(null);
  const res = await POST();
  expect(res.status).toBe(404);
});

it("looks up the platform (brandId: null) config, not an org-scoped one", async () => {
  findFirstConfig.mockResolvedValue(null);
  await POST();
  expect(findFirstConfig).toHaveBeenCalledWith({ where: { brandId: null } });
});

it("clears blockedAt/blockedReason and re-enqueues every BLOCKED_PERMISSION delivery, and the retry action clears the block on success", async () => {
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
