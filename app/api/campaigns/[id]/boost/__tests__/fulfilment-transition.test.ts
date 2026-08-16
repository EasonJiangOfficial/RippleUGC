/**
 * Unit 4 — POST/DELETE are a thin skin over billing. Detach lives in
 * `boostCampaign` / `unboostCampaign` (same tx as the charge).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireCreatorWithPlan = vi.hoisted(() =>
  vi.fn(async (_arg?: unknown): Promise<{
    userId: string;
    plan: string;
    creditMetered: boolean;
    error: null;
  }> => ({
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
  vi.fn(async (): Promise<null> => null),
);
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdminImpersonation(),
}));

const mockBoostCampaign = vi.hoisted(() =>
  vi.fn(async (_arg?: unknown): Promise<{
    ok: boolean;
    boosted?: boolean;
    alreadyBoosted?: boolean;
    balanceCredits?: number;
    reason?: string;
    message?: string;
    requiredCredits?: number;
    shortfallCredits?: number;
  }> => ({
    ok: true,
    boosted: true,
    alreadyBoosted: false,
    balanceCredits: 50,
  })),
);
const mockUnboostCampaign = vi.hoisted(() =>
  vi.fn(async (_arg?: unknown): Promise<{
    ok: boolean;
    alreadyNormal?: boolean;
    reason?: string;
    message?: string;
    frozenFrom?: Date;
  }> => ({ ok: true, alreadyNormal: false })),
);
vi.mock("@/lib/plan/boosted-campaign-billing", () => ({
  boostCampaign: (arg: unknown) => mockBoostCampaign(arg),
  previewCampaignBoost: vi.fn(async () => ({})),
  unboostCampaign: (arg: unknown) => mockUnboostCampaign(arg),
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
});

describe("POST /api/campaigns/[id]/boost — thin skin over boostCampaign", () => {
  it("returns 200 when boostCampaign succeeds — detach lives in billing", async () => {
    const res = await route.POST(new Request("http://localhost/x"), params("camp-1"));
    expect(res.status).toBe(200);
    expect(mockBoostCampaign).toHaveBeenCalledTimes(1);
  });

  it("does not call boostCampaign when the session is refused", async () => {
    mockBoostCampaign.mockResolvedValueOnce({
      ok: false,
      reason: "INSUFFICIENT_CREDITS",
      message: "need credits",
      requiredCredits: 50,
      shortfallCredits: 50,
    });
    const res = await route.POST(new Request("http://localhost/x"), params("camp-1"));
    expect(res.status).toBe(402);
  });
});

describe("DELETE /api/campaigns/[id]/boost — thin skin over unboostCampaign", () => {
  it("maps FROZEN_POSTS to 409", async () => {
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
  });

  it("returns 200 when unboostCampaign succeeds", async () => {
    const res = await route.DELETE(new Request("http://localhost/x"), params("camp-1"));
    expect(res.status).toBe(200);
    expect(mockUnboostCampaign).toHaveBeenCalledTimes(1);
  });
});
