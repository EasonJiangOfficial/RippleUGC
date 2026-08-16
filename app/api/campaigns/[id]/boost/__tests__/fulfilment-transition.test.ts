/**
 * Unit 4 — POST still detaches OAuth on the route. DELETE is a thin skin
 * over `unboostCampaign` (freeze + token-less detach live in billing).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireCreatorWithPlan = vi.hoisted(() =>
  vi.fn(async () => ({
    userId: "creator-1",
    plan: "MAX",
    creditMetered: true,
    error: null,
  })),
);
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => mockRequireCreatorWithPlan(),
}));

const mockGuardAdminImpersonation = vi.hoisted(() =>
  vi.fn(async () => null),
);
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdminImpersonation(),
}));

const mockBoostCampaign = vi.hoisted(() =>
  vi.fn(async () => ({
    ok: true,
    boosted: true,
    alreadyBoosted: false,
    balanceCredits: 50,
  })),
);
const mockUnboostCampaign = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true, alreadyNormal: false })),
);
vi.mock("@/lib/plan/boosted-campaign-billing", () => ({
  boostCampaign: (arg: unknown) => mockBoostCampaign(arg),
  previewCampaignBoost: vi.fn(async () => ({})),
  unboostCampaign: (arg: unknown) => mockUnboostCampaign(arg),
}));

const mockFindManyAccounts = vi.hoisted(() => vi.fn(async () => []));
const mockUpdateManyAccounts = vi.hoisted(() => vi.fn(async () => ({ count: 0 })));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findMany: (args: unknown) => mockFindManyAccounts(args),
      updateMany: (args: unknown) => mockUpdateManyAccounts(args),
    },
  },
}));

const route = await import("../route");

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCreatorWithPlan.mockResolvedValue({
    userId: "creator-1",
    plan: "MAX",
    creditMetered: true,
    error: null,
  });
  mockGuardAdminImpersonation.mockResolvedValue(null);
  mockBoostCampaign.mockResolvedValue({
    ok: true,
    boosted: true,
    alreadyBoosted: false,
    balanceCredits: 50,
  });
  mockUnboostCampaign.mockResolvedValue({ ok: true, alreadyNormal: false });
  mockFindManyAccounts.mockResolvedValue([]);
  mockUpdateManyAccounts.mockResolvedValue({ count: 0 });
});

describe("POST /api/campaigns/[id]/boost — NORMAL → BOOSTED detaches OAuth", () => {
  it("detaches token-bearing accounts and leaves token-less rows", async () => {
    mockFindManyAccounts.mockResolvedValueOnce([
      { id: "oauth-ig", accessToken: "enc-token" },
      { id: "partner-tt", accessToken: "" },
    ]);
    mockUpdateManyAccounts.mockResolvedValueOnce({ count: 1 });

    const res = await route.POST(new Request("http://localhost/x"), params("camp-1"));
    expect(res.status).toBe(200);
    expect(mockBoostCampaign).toHaveBeenCalledTimes(1);
    expect(mockUpdateManyAccounts).toHaveBeenCalledWith({
      where: { id: { in: ["oauth-ig"] } },
      data: { campaignId: null },
    });
  });

  it("does not detach when boost is refused", async () => {
    mockBoostCampaign.mockResolvedValueOnce({
      ok: false,
      reason: "INSUFFICIENT_CREDITS",
      message: "need credits",
      requiredCredits: 50,
      balanceCredits: 0,
      shortfallCredits: 50,
    });
    const res = await route.POST(new Request("http://localhost/x"), params("camp-1"));
    expect(res.status).toBe(402);
    expect(mockFindManyAccounts).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/campaigns/[id]/boost — thin skin over unboostCampaign", () => {
  it("maps FROZEN_POSTS to 409 and does not detach on the route", async () => {
    mockUnboostCampaign.mockResolvedValueOnce({
      ok: false,
      reason: "FROZEN_POSTS",
      message: "frozen",
      frozenFrom: new Date("2026-08-15T12:00:00.000Z"),
    });

    const res = await route.DELETE(new Request("http://localhost/x"), params("camp-1"));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.reason).toBe("FROZEN_POSTS");
    expect(body.frozenFrom).toBe("2026-08-15T12:00:00.000Z");
    expect(mockFindManyAccounts).not.toHaveBeenCalled();
    expect(mockUpdateManyAccounts).not.toHaveBeenCalled();
  });

  it("returns 200 when unboostCampaign succeeds — detach lives in billing", async () => {
    const res = await route.DELETE(new Request("http://localhost/x"), params("camp-1"));
    expect(res.status).toBe(200);
    expect(mockUnboostCampaign).toHaveBeenCalledTimes(1);
    expect(mockUpdateManyAccounts).not.toHaveBeenCalled();
  });
});
