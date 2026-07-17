/**
 * GET /api/campaigns/[id]/videos/earnings — impersonation cross-tenant scope
 * (LANE P1 + R2 hardening).
 *
 * Threat model: leader L runs org A. Member M ALSO belongs to brand B. L uses
 * read-only "View as M". The `findFirst({ where: { id, userId: M } })` check
 * SUCCEEDS for M's brand-B campaign (M owns the row), so WITHOUT the guard L
 * reads brand-B's per-video payout breakdown. The guard 403s any campaign whose
 * owning org is NOT the org the "View as" session is bound to (`scopeOrgId`) —
 * before any PlatformPost is fetched (R2-1) — while ADMITTING standalone-master
 * replicas whose master belongs to that org (R2-2).
 *
 * resolveActingUserId is mocked to force impersonation; the real resolver is
 * covered by acting-user.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";
const CAMPAIGN_ID = "camp-1";

function req() {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/videos/earnings`,
  );
}
const params = { params: Promise.resolve({ id: CAMPAIGN_ID }) };

/** The campaign findFirst shape: owner + tenant columns + pay-rate fields. */
function campaignRow(opts: {
  brandId: string | null;
  masterCampaignId?: string | null;
}) {
  return {
    userId: MEMBER,
    brandId: opts.brandId,
    masterCampaignId: opts.masterCampaignId ?? null,
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findUnique.mockResolvedValue(null);
  // Default: leader L viewing-as member M, bound to org A.
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId: ORG_A,
    impersonating: true,
    error: null,
  });
});

describe("GET /api/campaigns/[id]/videos/earnings — impersonation tenant scope", () => {
  it("R2-1: rejects (404) a foreign-brand campaign — no post read, no master lookup", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(campaignRow({ brandId: ORG_B }));

    const res = await GET(req(), params);
    // 404 (not 403) so a foreign campaign is indistinguishable from a missing one
    // — the guard must not be an existence oracle (P1-GATE2 F6).
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Not found");
    // No per-video earnings ever fetched for a foreign-tenant campaign.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    // Brand tenant matched directly → no master resolution needed.
    expect(mockPrisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("R2-2: allows a brand-linked campaign of the bound org (200), no master lookup", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(campaignRow({ brandId: ORG_A }));

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalled();
    expect(mockPrisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("R2-2: allows a standalone-master replica whose master belongs to the bound org (200)", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(
      campaignRow({ brandId: null, masterCampaignId: "masterA" }),
    );
    // masterA is a STANDALONE master (brandId null) owned by ORG_A via userId —
    // the case the brief's literal `master.brandId === scopeOrgId` would reject.
    mockPrisma.campaign.findUnique.mockResolvedValue({ brandId: null, userId: ORG_A });

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.campaign.findUnique).toHaveBeenCalledWith({
      where: { id: "masterA" },
      select: { brandId: true, userId: true },
    });
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalled();
  });

  it("R2-2: rejects (404) a plain personal campaign (brandId null, no master) — no master lookup", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(
      campaignRow({ brandId: null, masterCampaignId: null }),
    );

    const res = await GET(req(), params);
    expect(res.status).toBe(404);
    expect(mockPrisma.campaign.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("R2-2: rejects (404) a replica whose master belongs to a FOREIGN org", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(
      campaignRow({ brandId: null, masterCampaignId: "masterForeign" }),
    );
    mockPrisma.campaign.findUnique.mockResolvedValue({ brandId: null, userId: ORG_B });

    const res = await GET(req(), params);
    expect(res.status).toBe(404);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("NON-impersonation self-access is byte-identical — no guard, no master lookup, 200", async () => {
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    // Even a brand-B campaign is the creator's OWN money off-impersonation.
    mockPrisma.campaign.findFirst.mockResolvedValue(campaignRow({ brandId: ORG_B }));

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.campaign.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalled();
  });
});
