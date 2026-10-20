/**
 * GET /api/finances — impersonation cross-tenant scope (LANE P1 + R2 hardening).
 *
 * Threat model: leader L runs org A. Member M ALSO belongs to brand B. L uses
 * read-only "View as M". The `where: { userId: M }` campaign query returns ALL
 * of M's campaigns (both brands), so WITHOUT the tenant guard the finances route
 * sums brand-B's per-video pay, overrides and totals into a payload L can read.
 * The guard scopes the campaign set to those OWNED by the org the "View as"
 * session is BOUND to (`scopeOrgId`) BEFORE building accountIds — brand-B's
 * accounts, posts and money never enter the calculation (R2-1) — while still
 * ADMITTING standalone-master replicas whose master belongs to that org (R2-2).
 *
 * resolveActingUserId is mocked to force impersonation (the real resolver is
 * exercised by acting-user.test.ts); assertions are on the SERIALIZED money.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));

const mockPrisma = vi.hoisted(() => ({
  mainCampaigns: vi.fn(),
  masterRows: vi.fn(),
  campaign: {
    // The route's main list AND the session-scope master-owner resolution both
    // hit prisma.campaign.findMany. Branch on the master-resolution shape.
    findMany: (a: { where?: { id?: { in?: string[] } } }) =>
      a?.where?.id?.in ? mockPrisma.masterRows(a) : mockPrisma.mainCampaigns(a),
  },
  platformPost: { findMany: vi.fn() },
  postTarget: { findMany: vi.fn() },
  creatorPaymentOverride: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/finances/route";

const LEADER = "leader-L";
const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";

function getReq(): NextRequest {
  return new NextRequest("http://localhost/api/finances");
}

function makeCampaign(opts: {
  id: string;
  name: string;
  brandId: string | null;
  accountId: string;
  paymentPerVideo: number;
  masterCampaignId?: string | null;
}) {
  return {
    id: opts.id,
    name: opts.name,
    masterCampaignId: opts.masterCampaignId ?? null,
    paymentPerVideo: opts.paymentPerVideo,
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
    brandId: opts.brandId,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    dailyVideos: 1,
    archivedAt: null,
    connectedAccounts: [{ id: opts.accountId }],
  };
}

function makePost(opts: {
  id: string;
  connectedAccountId: string;
  platformPostId: string;
  paymentPerVideoSnapshot: number;
}) {
  return {
    id: opts.id,
    platform: "INSTAGRAM",
    platformPostId: opts.platformPostId,
    caption: "cap",
    mediaUrl: null,
    viewCount: 1000,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-01-15T10:00:00Z"),
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    connectedAccountId: opts.connectedAccountId,
    paymentPerVideoSnapshot: opts.paymentPerVideoSnapshot,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: "PER_VIDEO",
    manualEarningsOverride: null,
    overrideSource: null,
    mediaType: "VIDEO",
    connectedAccount: {
      platform: "INSTAGRAM",
      username: "u",
      disconnectedAt: null,
    },
    unifiedVideoLink: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.postTarget.findMany.mockResolvedValue([]);
  mockPrisma.creatorPaymentOverride.findMany.mockResolvedValue([]);
  mockPrisma.masterRows.mockResolvedValue([]);
  // Default: leader L viewing-as member M, bound to org A.
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: LEADER,
    scopeOrgId: ORG_A,
    impersonating: true,
    error: null,
  });
  // M owns campaigns in brand-A (bound org) and brand-B (foreign).
  mockPrisma.mainCampaigns.mockResolvedValue([
    makeCampaign({ id: "campA", name: "Brand A", brandId: ORG_A, accountId: "acct-A", paymentPerVideo: 10 }),
    makeCampaign({ id: "campB", name: "Brand B", brandId: ORG_B, accountId: "acct-B", paymentPerVideo: 999 }),
  ]);
  // Posts for BOTH accounts — brand-B's must be excluded from the sum.
  mockPrisma.platformPost.findMany.mockResolvedValue([
    makePost({ id: "pp-A", connectedAccountId: "acct-A", platformPostId: "ig-A", paymentPerVideoSnapshot: 10 }),
    makePost({ id: "pp-B", connectedAccountId: "acct-B", platformPostId: "ig-B", paymentPerVideoSnapshot: 999 }),
  ]);
});

describe("GET /api/finances — impersonation tenant scope", () => {
  it("R2-1: sums ONLY the bound org's brand — brand-B pay/config never enters the payload", async () => {
    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();

    // Exact money: only campA's $10 — NOT $1009, NOT $999.
    expect(body.summary.totalEarned).toBe(10);
    expect(body.summary.totalVideos).toBe(1);
    // Campaigns dropdown excludes brand-B entirely.
    expect(body.campaigns).toEqual([{ id: "campA", name: "Brand A" }]);
    // Brand-B's confidential pay appears NOWHERE in the serialized response.
    expect(JSON.stringify(body)).not.toContain("999");
    // The post read was scoped to brand-A's account before it ever ran.
    const postArgs = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(postArgs.where.connectedAccountId.in).toEqual(["acct-A"]);
  });

  it("calendar active-deal lens retains the impersonation org boundary", async () => {
    const res = await GET(new NextRequest("http://localhost/api/finances?activeDeals=1"));
    const body = await res.json();
    expect(body.summary.totalEarned).toBe(10);
    expect(body.campaigns).toEqual([{ id: "campA", name: "Brand A" }]);
    expect(mockPrisma.platformPost.findMany.mock.calls[0][0].where.connectedAccountId.in).toEqual(["acct-A"]);
  });

  it("R2-2: admits a standalone-master replica of the bound org; denies personal + foreign-master replicas", async () => {
    mockPrisma.masterRows.mockResolvedValue([
      { id: "masterA", brandId: null, userId: ORG_A },
      { id: "masterForeign", brandId: null, userId: ORG_B },
    ]);
    mockPrisma.mainCampaigns.mockResolvedValue([
      // Standalone-master replica whose master belongs to ORG_A → admitted.
      makeCampaign({ id: "repA", name: "Program A", brandId: null, masterCampaignId: "masterA", accountId: "acct-repA", paymentPerVideo: 10 }),
      // Personal (no master) → denied.
      makeCampaign({ id: "repPersonal", name: "Solo", brandId: null, masterCampaignId: null, accountId: "acct-solo", paymentPerVideo: 5 }),
      // Foreign-master replica → denied.
      makeCampaign({ id: "repForeign", name: "Foreign Program", brandId: null, masterCampaignId: "masterForeign", accountId: "acct-foreign", paymentPerVideo: 777 }),
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ id: "pp-repA", connectedAccountId: "acct-repA", platformPostId: "ig-repA", paymentPerVideoSnapshot: 10 }),
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    // Only the ORG_A-owned program is in the dropdown + summed.
    expect(body.campaigns).toEqual([{ id: "repA", name: "Program A" }]);
    expect(body.summary.totalEarned).toBe(10);
    expect(JSON.stringify(body)).not.toContain("777");
    expect(JSON.stringify(body)).not.toContain("Foreign Program");
    // Post read scoped to the admitted account only.
    const postArgs = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(postArgs.where.connectedAccountId.in).toEqual(["acct-repA"]);
  });

  it("returns zeroed finances when NONE of the member's campaigns belong to the bound org", async () => {
    mockPrisma.mainCampaigns.mockResolvedValue([
      makeCampaign({ id: "campB", name: "Brand B", brandId: ORG_B, accountId: "acct-B", paymentPerVideo: 999 }),
    ]);

    const res = await GET(getReq());
    const body = await res.json();

    expect(body.summary.totalEarned).toBe(0);
    expect(body.campaigns).toEqual([]);
    // No in-scope accounts → the post query short-circuits (never runs).
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("NON-impersonation self-access is byte-identical — the member sees BOTH brands summed", async () => {
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const res = await GET(getReq());
    const body = await res.json();

    // Both brands counted: $10 + $999 = $1009, two videos, both in the dropdown.
    expect(body.summary.totalEarned).toBe(1009);
    expect(body.summary.totalVideos).toBe(2);
    expect(body.campaigns).toEqual([
      { id: "campA", name: "Brand A" },
      { id: "campB", name: "Brand B" },
    ]);
    // Off-impersonation the tenant guard never runs → no master lookup.
    expect(mockPrisma.masterRows).not.toHaveBeenCalled();
  });
});
