/**
 * MARKING THE PARTNER CALL IS WHAT ACTIVATES A PENDING BOOST (owner
 * 2026-08-27).
 *
 * ═══ THE GAP THIS CLOSES ═══════════════════════════════════════════════════
 * These two halves never met. `POST /api/admin/partner-calls` set
 * `Campaign.partnerCallBookedAt` and charged nothing; `boostCampaign` refused
 * every boost until that column was set. A creator who chose Boosted, had the
 * call, and had their handles attached by the partner was left on a deal that
 * was still `fulfilment: NORMAL` — a partner-run rail the owner pays for and
 * never billed.
 *
 * Properties pinned here:
 *   1. Marking `booked: true` routes into `activatePendingBoost`, which is a
 *      thin call into the ONE charge path — never a second copy of it.
 *   2. UN-marking (`booked: false`) never charges anybody.
 *   3. A refused activation is RETURNED to the partner, not swallowed: the tick
 *      landed but the deal is not on the paid rail, and a silent green row
 *      would say the opposite.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const updateMany = vi.hoisted(() => vi.fn());
const campaignCount = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findMany: vi.fn(),
      updateMany: (...a: unknown[]) => updateMany(...a),
      count: (...a: unknown[]) => campaignCount(...a),
    },
  },
}));

const activate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/plan/boosted-campaign-billing", () => ({
  activatePendingBoost: (...a: unknown[]) => activate(...a),
  isBoostedBillingUnavailable: () => false,
}));

import { POST } from "@/app/api/admin/partner-calls/route";

const post = (body: unknown) =>
  POST({ json: async () => body } as unknown as Parameters<typeof POST>[0]);

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_1", error: null });
  updateMany.mockResolvedValue({ count: 1 });
  campaignCount.mockResolvedValue(1);
  activate.mockResolvedValue({ status: "ACTIVATED", chargedCredits: 0, withinInclusion: true });
});

describe("marking the call closes the loop", () => {
  it("booked: true activates the pending boost through the existing charge path", async () => {
    const res = await post({ campaignId: "c1", booked: true });

    expect(res.status).toBe(200);
    expect(activate).toHaveBeenCalledWith({ campaignId: "c1" });
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      booked: true,
      boostActivation: { status: "ACTIVATED" },
    });
  });

  it("⛔ un-marking never charges anybody", async () => {
    const res = await post({ campaignId: "c1", booked: false });

    expect(res.status).toBe(200);
    expect(activate).not.toHaveBeenCalled();
    await expect(res.json()).resolves.toMatchObject({
      boostActivation: { status: "NOT_PENDING" },
    });
  });

  it("a refused activation is reported to the partner, not swallowed", async () => {
    activate.mockResolvedValue({
      status: "FAILED",
      reason: "INSUFFICIENT_CREDITS",
      message: "You need 50 credits to boost this UGC Deal.",
    });

    const res = await post({ campaignId: "c1", booked: true });

    // The MARK still landed — that statement is true and independent of money.
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; boostActivation: { status: string } };
    expect(body.ok).toBe(true);
    expect(body.boostActivation).toMatchObject({
      status: "FAILED",
      reason: "INSUFFICIENT_CREDITS",
    });
  });

  it("a throwing activation degrades to a reported FAILED, never a 500", async () => {
    activate.mockRejectedValue(new Error("boom"));

    const res = await post({ campaignId: "c1", booked: true });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      boostActivation: { status: "FAILED" },
    });
  });
});
