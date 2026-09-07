/**
 * REGRESSION (QA boosted-rail-01) — an admin "logged in as" a creator must not
 * be able to boost that creator's campaigns through the free-slot picker.
 *
 * The SIBLING door already refused it: `POST /api/campaigns/[id]/boost` calls
 * `guardAdminImpersonation()` (that file, ~:161) and is pinned by
 * `__tests__/api/campaign-boost-impersonation.test.ts`. This route reaches the
 * SAME `boostCampaign` — the same one-way flip of `Campaign.fulfilment`, the
 * same included slot the owner then pays the partner for, and the creator
 * cannot undo it (un-boost is admin-only, owner 2026-08-26). Two doors onto
 * one charging path that answer the act-as question differently make the wall
 * decoration: an admin refused at the deal page just opened the picker, which
 * is exactly what the hunt reproduced (403 on the deal page, 200 + BOOSTED
 * here, under the identical cookie).
 *
 * ⚠️ ORDER IS THE ASSERTION, not just the status. A 403 that arrives after
 * `boostCampaign` ran would leave the campaign boosted and the credits spent,
 * so every case below also asserts the helper was never called.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireCreatorWithPlan = vi.hoisted(() =>
  vi.fn(async () => ({
    userId: "creator-1",
    plan: "MAX",
    trialFunded: false,
    creditMetered: true,
    error: null as unknown,
  })),
);
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => mockRequireCreatorWithPlan(),
}));

const mockGuardAdminImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<NextResponse | null>>(async () => null),
);
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdminImpersonation(),
}));

const mockBoostCampaign = vi.hoisted(() =>
  vi.fn(async (_arg: unknown) => ({ ok: true, campaignId: "c1" })),
);
vi.mock("@/lib/plan/boosted-campaign-billing", () => ({
  boostCampaign: (arg: unknown) => mockBoostCampaign(arg),
  isBoostedBillingUnavailable: () => false,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
    },
  },
}));

const route = await import("@/app/api/campaigns/boosted-picker/route");

const post = (boostIds: string[]) =>
  route.POST(
    new NextRequest("http://localhost/api/campaigns/boosted-picker", {
      method: "POST",
      body: JSON.stringify({ boostIds }),
      headers: { "content-type": "application/json" },
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockGuardAdminImpersonation.mockResolvedValue(null);
});

describe("POST /api/campaigns/boosted-picker — admin act-as wall", () => {
  it("refuses with the guard's 403 and never reaches boostCampaign", async () => {
    mockGuardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await post(["c1"]);

    expect(res.status).toBe(403);
    expect(mockGuardAdminImpersonation).toHaveBeenCalled();
    expect(mockBoostCampaign).not.toHaveBeenCalled();
  });

  it("still boosts for a creator acting as themself (the guard returns null)", async () => {
    const res = await post(["c1"]);

    expect(res.status).toBe(200);
    expect(mockGuardAdminImpersonation).toHaveBeenCalled();
    expect(mockBoostCampaign).toHaveBeenCalledTimes(1);
  });

  it("asks the session question FIRST — an anonymous caller gets 401, not the act-as 403", async () => {
    // The guard sits AFTER `requireCreatorWithPlan` on purpose: "is somebody
    // being acted upon" is only an interesting question once there is a
    // creator. Pinned so a later reorder cannot turn every signed-out request
    // into a confusing impersonation message.
    mockRequireCreatorWithPlan.mockResolvedValueOnce({
      userId: "",
      plan: "MAX",
      trialFunded: false,
      creditMetered: true,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    mockGuardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await post(["c1"]);

    expect(res.status).toBe(401);
    expect(mockGuardAdminImpersonation).not.toHaveBeenCalled();
    expect(mockBoostCampaign).not.toHaveBeenCalled();
  });
});
