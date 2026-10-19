/**
 * GET /api/campaigns/[id] — partnerManaged on the connectedAccounts
 * projection. Display uses provider === "PARTNER". accessToken stays out of
 * the select (CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS } from "@/lib/connected-account/forbidden-response-fields";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    scheduledPost: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: (...args: unknown[]) => mocks.resolveActingUserId(...args),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));

import { GET } from "@/app/api/campaigns/[id]/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}

function baseCampaign(overrides: Record<string, unknown> = {}) {
  return {
    id: CAMPAIGN_ID,
    userId: USER_ID,
    logo: null,
    masterCampaignId: null,
    brand: null,
    connectedAccounts: [],
    scheduledPosts: [],
    _count: { scheduledPosts: 0, connectedAccounts: 0 },
    paymentPerVideo: null,
    cpmRate: null,
    ...overrides,
  };
}

function partnerAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: "acct-partner",
    platform: "TIKTOK",
    username: "ripple_tt",
    platformUserId: "partner:ripple_tt",
    provider: "PARTNER",
    tokenExpiresAt: null,
    needsReauthAt: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    autoWarmup: false,
    createdAt: new Date("2026-08-01T00:00:00Z"),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: USER_ID,
    error: null,
  });
});

describe("GET /api/campaigns/[id] — partnerManaged projection", () => {
  it.each([
    { change: {}, expected: true },
    { change: { remoteAccountId: 471 }, expected: null },
    { change: { schedulable: false }, expected: null },
    { change: { connectedAccountId: "other" }, expected: null },
    { change: { creatorMapping: { campaignId: "other", creatorUserId: USER_ID, revokedAt: null } }, expected: null },
    { change: { creatorMapping: { campaignId: CAMPAIGN_ID, creatorUserId: "other", revokedAt: null } }, expected: null },
    { change: { creatorMapping: { campaignId: CAMPAIGN_ID, creatorUserId: USER_ID, revokedAt: new Date() } }, expected: null },
  ])("exposes only scoped, active Facebook capability ($expected)", async ({ change, expected }) => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(baseCampaign({ boostedFacebookCrosspost: true, connectedAccounts: [partnerAccount({
      platform: "INSTAGRAM", providerAccountId: "470", platformUserId: "partner:swello:470",
      swelloAccountMapping: { remoteAccountId: 470, connectedAccountId: "acct-partner", platform: "INSTAGRAM", schedulable: true, facebookLinked: true,
        creatorMapping: { campaignId: CAMPAIGN_ID, creatorUserId: USER_ID, revokedAt: null }, ...change },
    })] }));
    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    const body = await res.json();
    expect(body.connectedAccounts[0].boostedFacebookCrosspost).toBe(true);
    expect(body.connectedAccounts[0].swelloFacebookLinked).toBe(expected);
    expect(body.connectedAccounts[0]).not.toHaveProperty("swelloAccountMapping");
  });
  it.each([
    { change: { trialReelEligible: true }, expected: true },
    { change: { trialReelEligible: false }, expected: false },
    { change: { trialReelEligible: null }, expected: false },
    { change: { trialReelEligible: true, schedulable: false }, expected: false },
    { change: { trialReelEligible: true, creatorMapping: { campaignId: "other", creatorUserId: USER_ID, revokedAt: null } }, expected: false },
  ])("exposes swelloTrialReelAvailable only for a scoped, schedulable, eligible mapping %j", async ({ change, expected }) => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(baseCampaign({ connectedAccounts: [partnerAccount({
      platform: "INSTAGRAM", providerAccountId: "470", platformUserId: "partner:swello:470",
      swelloAccountMapping: { remoteAccountId: 470, connectedAccountId: "acct-partner", platform: "INSTAGRAM", schedulable: true, facebookLinked: true,
        creatorMapping: { campaignId: CAMPAIGN_ID, creatorUserId: USER_ID, revokedAt: null }, ...change },
    })] }));
    const body = await (await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params())).json();
    expect(body.connectedAccounts[0].swelloTrialReelAvailable).toBe(expected);
    expect(mocks.prisma.campaign.findFirst.mock.calls[0][0].include.connectedAccounts.select.swelloAccountMapping.select).toMatchObject({ trialReelEligible: true });
  });
  it.each([true, false])("fills the per-account Facebook default from the deal (%s) on the partner Instagram row only", async deal => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(baseCampaign({ boostedFacebookCrosspost: deal, connectedAccounts: [
      partnerAccount({ id: "ig", platform: "INSTAGRAM" }),
      partnerAccount({ id: "tt", platform: "TIKTOK" }),
      partnerAccount({ id: "ig-direct", platform: "INSTAGRAM", provider: "META_DIRECT" }),
    ] }));
    const body = await (await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params())).json();
    expect(body.boostedFacebookCrosspost).toBe(deal);
    expect(body.connectedAccounts.map((a: { id: string; boostedFacebookCrosspost: unknown }) => [a.id, a.boostedFacebookCrosspost])).toEqual([
      ["ig", deal], ["tt", null], ["ig-direct", null],
    ]);
    // The retired per-account column is not read.
    expect(mocks.prisma.campaign.findFirst.mock.calls[0][0].include.connectedAccounts.select).not.toHaveProperty("boostedFacebookCrosspost");
  });
  it.each([{ providerAccountId: null }, { providerAccountId: "471" }, { platformUserId: "partner:legacy" }, { platformUserId: "partner:swello:471" }])("refuses stale local identity %j", async patch => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(baseCampaign({ connectedAccounts: [partnerAccount({
      platform: "INSTAGRAM", providerAccountId: "470", platformUserId: "partner:swello:470", ...patch,
      swelloAccountMapping: { remoteAccountId: 470, connectedAccountId: "acct-partner", platform: "INSTAGRAM", schedulable: true, facebookLinked: true,
        creatorMapping: { campaignId: CAMPAIGN_ID, creatorUserId: USER_ID, revokedAt: null } },
    })] }));
    const res = await GET(new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`), params());
    expect((await res.json()).connectedAccounts[0].swelloFacebookLinked).toBeNull();
  });
  it("marks a PARTNER handle as partnerManaged:true", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        connectedAccounts: [partnerAccount()],
        _count: { scheduledPosts: 0, connectedAccounts: 1 },
      }),
    );

    const res = await GET(
      new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`),
      params(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.connectedAccounts[0].partnerManaged).toBe(true);
    expect(body.connectedAccounts[0].provider).toBe("PARTNER");
    expect(body.connectedAccounts[0].tokenExpired).toBe(false);
    expect(body.connectedAccounts[0]).not.toHaveProperty("accessToken");
  });

  it("marks an OAuth row as partnerManaged:false", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(
      baseCampaign({
        connectedAccounts: [
          partnerAccount({
            provider: "POST_FOR_ME",
            platformUserId: "tt-oauth-1",
          }),
        ],
        _count: { scheduledPosts: 0, connectedAccounts: 1 },
      }),
    );

    const res = await GET(
      new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`),
      params(),
    );
    const body = await res.json();
    expect(body.connectedAccounts[0].partnerManaged).toBe(false);
  });

  it("never queries accessToken on the connectedAccounts select", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(baseCampaign());
    await GET(
      new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`),
      params(),
    );
    const args = mocks.prisma.campaign.findFirst.mock.calls[0][0] as {
      include: { connectedAccounts: { select: Record<string, unknown> } };
    };
    const select = args.include.connectedAccounts.select;
    for (const key of CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS) {
      expect(select[key]).toBeUndefined();
    }
    expect(select.provider).toBe(true);
  });
});
