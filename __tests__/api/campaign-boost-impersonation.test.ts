/**
 * Regression: an admin "logged in as" a creator must never be able to spend
 * that creator's credits by turning boosting on for a campaign.
 *
 * app/api/campaigns/[id]/boost was one of five money-moving routes missing
 * `guardAdminImpersonation()` — see lib/admin/impersonation.ts for the guard
 * contract (returns a 403 NextResponse while a LIVE act-as session exists,
 * or null when the caller is acting as themself).
 *
 * Only POST (turning boosting ON) spends credits — DELETE stops future
 * charges and refunds nothing, so it is out of scope for this guard.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextResponse } from "next/server";

// ─── Mock creator session: default real creator, no impersonation ─────────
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

// ─── Mock the admin impersonation guard — this is what we're testing ───────
const mockGuardAdminImpersonation = vi.hoisted(() =>
  vi.fn<() => Promise<NextResponse | null>>(async () => null),
);
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mockGuardAdminImpersonation(),
}));

// ─── Mock the boost business logic — track whether credits actually spent ──
const mockBoostCampaign = vi.hoisted(() =>
  vi.fn(async (_arg: unknown) => ({
    ok: true,
    boosted: true,
    balanceCredits: 50,
  })),
);
vi.mock("@/lib/plan/boosted-campaign-billing", () => ({
  boostCampaign: (arg: unknown) => mockBoostCampaign(arg),
  previewCampaignBoost: vi.fn(async () => ({})),
  unboostCampaign: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    scheduledPost: {
      findMany: vi.fn(async () => []),
    },
  },
}));

const route = await import("@/app/api/campaigns/[id]/boost/route");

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
    balanceCredits: 50,
  });
});

describe("POST /api/campaigns/[id]/boost — admin impersonation", () => {
  it("blocks an admin impersonating a creator from spending that creator's credits to boost", async () => {
    mockGuardAdminImpersonation.mockResolvedValueOnce(
      new (await import("next/server")).NextResponse(
        JSON.stringify({ error: "blocked while impersonating" }),
        { status: 403 },
      ),
    );

    const res = await route.POST(new Request("http://localhost/x"), params("camp-1"));

    expect(res.status).toBe(403);
    expect(mockBoostCampaign).not.toHaveBeenCalled();
  });

  it("allows a normal (non-impersonated) creator session to boost", async () => {
    const res = await route.POST(new Request("http://localhost/x"), params("camp-1"));

    expect(res.status).toBe(200);
    expect(mockBoostCampaign).toHaveBeenCalledTimes(1);
    expect(mockBoostCampaign).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "creator-1", campaignId: "camp-1" }),
    );
  });
});
