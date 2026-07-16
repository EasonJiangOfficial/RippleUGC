/**
 * GET /api/finances — impersonation cross-tenant scope (LANE P1 hotfix).
 *
 * Threat model: leader L runs org A. Member M ALSO belongs to brand B. L uses
 * read-only "View as M". The `where: { userId: M }` campaign query returns ALL
 * of M's campaigns (both brands), so WITHOUT the session-scope filter the
 * finances route sums brand-B's per-video pay, overrides and totals into a
 * payload L can read. The filter scopes the campaign set to those L's own org
 * owns/manages BEFORE building accountIds — so brand-B's accounts, posts and
 * money never enter the calculation.
 *
 * This suite mocks resolveActingUserId to force impersonation (the real resolver
 * is exercised by acting-user.test.ts) and asserts on the SERIALIZED money, not
 * just status codes. A non-impersonated run proves the sum is byte-identical.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  postTarget: { findMany: vi.fn() },
  creatorPaymentOverride: { findMany: vi.fn() },
  brandTeamMember: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/finances/route";

const LEADER = "leader-L";
const MEMBER = "member-M";
const BRAND_A = "brand-A";
const BRAND_B = "brand-B";

function getReq(): NextRequest {
  return new NextRequest("http://localhost/api/finances");
}

function makeCampaign(opts: {
  id: string;
  name: string;
  brandId: string | null;
  accountId: string;
  paymentPerVideo: number;
}) {
  return {
    id: opts.id,
    name: opts.name,
    masterCampaignId: null,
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
  mockPrisma.brandTeamMember.findMany.mockResolvedValue([]);
  // Default: leader L viewing-as member M.
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: LEADER,
    impersonating: true,
    error: null,
  });
  // M owns campaigns in brand-A (L manages) and brand-B (L does NOT).
  mockPrisma.campaign.findMany.mockResolvedValue([
    makeCampaign({ id: "campA", name: "Brand A", brandId: BRAND_A, accountId: "acct-A", paymentPerVideo: 10 }),
    makeCampaign({ id: "campB", name: "Brand B", brandId: BRAND_B, accountId: "acct-B", paymentPerVideo: 999 }),
  ]);
  // Posts for BOTH accounts — brand-B's must be excluded from the sum.
  mockPrisma.platformPost.findMany.mockResolvedValue([
    makePost({ id: "pp-A", connectedAccountId: "acct-A", platformPostId: "ig-A", paymentPerVideoSnapshot: 10 }),
    makePost({ id: "pp-B", connectedAccountId: "acct-B", platformPostId: "ig-B", paymentPerVideoSnapshot: 999 }),
  ]);
});

describe("GET /api/finances — impersonation tenant scope", () => {
  it("sums ONLY the session-org's brand — brand-B pay/config never enters the payload", async () => {
    mockPrisma.brandTeamMember.findMany.mockResolvedValue([{ brandId: BRAND_A }]);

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
    // The post read was scoped to brand-A's account before it ever ran — so
    // brand-B's posts were never even fetched.
    const postArgs = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(postArgs.where.connectedAccountId.in).toEqual(["acct-A"]);
    // Guard keyed on the SESSION user (L), not the acting member M.
    expect(mockPrisma.brandTeamMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: LEADER }),
      }),
    );
  });

  it("returns zeroed finances when the leader controls NONE of the member's brands", async () => {
    mockPrisma.brandTeamMember.findMany.mockResolvedValue([]); // controls neither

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
    // Off-impersonation the tenant guard never runs.
    expect(mockPrisma.brandTeamMember.findMany).not.toHaveBeenCalled();
  });
});
