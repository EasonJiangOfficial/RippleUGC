/**
 * PATCH /api/campaigns/[id] — the deal-level Facebook cross-post default
 * (Campaign.boostedFacebookCrosspost). The owner may set it from the create
 * wizard (row still NORMAL) and from the deal page. It is the creator's own
 * cost, so a brand-sponsored replica does NOT strip it. Admin view-as is
 * refused with 403 before anything is written.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  guardAdminImpersonation: vi.fn(),
  prisma: { campaign: { findFirst: vi.fn(), update: vi.fn() } },
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: () => mocks.guardAdminImpersonation() }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/drive/custom-times", () => ({ syncDriveCustomTimesForCampaigns: vi.fn() }));
vi.mock("@/lib/campaign-delete", () => ({ dissolveCampaign: vi.fn(), CampaignDeleteBlockedError: class extends Error {} }));

import { PATCH } from "@/app/api/campaigns/[id]/route";

const USER_ID = "creator-1";
const CAMPAIGN_ID = "deal-1";
const params = () => ({ params: Promise.resolve({ id: CAMPAIGN_ID }) });
const patchReq = (body: unknown) => new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`, {
  method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
});

const OWN_DEAL = { id: CAMPAIGN_ID, userId: USER_ID, brandId: null, brand: null, isMaster: false, fulfilment: "NORMAL", tierEvaluationMode: "PER_VIDEO", cpmRate: null, cpmTiers: null };
const BRAND_REPLICA = { ...OWN_DEAL, brandId: "brand-7", brand: { orgType: "BRAND" }, fulfilment: "BOOSTED" };
const ACCOUNTS = [
  { id: "ig", platform: "INSTAGRAM", provider: "PARTNER", platformUserId: "partner:swello:470", providerAccountId: "470", swelloAccountMapping: null },
  { id: "tt", platform: "TIKTOK", provider: "PARTNER", platformUserId: "partner:swello:471", providerAccountId: "471", swelloAccountMapping: null },
  { id: "ig-direct", platform: "INSTAGRAM", provider: "META_DIRECT", platformUserId: "123", providerAccountId: null, swelloAccountMapping: null },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.guardAdminImpersonation.mockResolvedValue(null);
  mocks.prisma.campaign.findFirst.mockResolvedValue(OWN_DEAL);
  mocks.prisma.campaign.update.mockImplementation((args: { data: Record<string, unknown> }) => Promise.resolve({
    ...OWN_DEAL, paymentPerVideo: null, budgetCap: null, boostedFacebookCrosspost: true, connectedAccounts: ACCOUNTS, ...args.data,
  }));
});

describe("PATCH /api/campaigns/[id] — boostedFacebookCrosspost", () => {
  // SPEC CHANGE (owner 2026-10-21, verbatim): "boosted campaigns no longer
  // exist". The deal-level boosted cross-post is no longer accepted: zod strips
  // it, so an old client's save still succeeds and the column is never written.
  it.each([true, false])("strips boostedFacebookCrosspost: %s and never writes it", async (value) => {
    const res = await PATCH(patchReq({ boostedFacebookCrosspost: value, notes: "kept" }), params());
    expect(res.status).toBe(200);
    const data = mocks.prisma.campaign.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).not.toHaveProperty("boostedFacebookCrosspost");
    expect(data).toMatchObject({ notes: "kept" });
  });





  it("refuses an admin in view-as with 403 before any read or write", async () => {
    mocks.guardAdminImpersonation.mockResolvedValue(NextResponse.json({ error: "Read-only while viewing as a user." }, { status: 403 }));
    const res = await PATCH(patchReq({ boostedFacebookCrosspost: false }), params());
    expect(res.status).toBe(403);
    expect(mocks.prisma.campaign.findFirst).not.toHaveBeenCalled();
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("is owner-scoped: another user's deal is a 404 and nothing is written", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(null);
    const res = await PATCH(patchReq({ boostedFacebookCrosspost: false }), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.campaign.findFirst.mock.calls[0][0].where).toEqual({ id: CAMPAIGN_ID, userId: USER_ID });
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });
});
