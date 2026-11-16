/**
 * GET /api/campaigns/[id]/stats — impersonation cross-tenant scope
 * (VIEW-AS wave B / B2).
 *
 * Threat model: leader L runs org A (scopeOrgId). Member M ALSO belongs to brand
 * B. L "views as" M. The findFirst is `where: { id, userId: M }`, so M's brand-B
 * campaign stats (aggregate engagement + connected-account roster) would load.
 * The canonical guard admits iff owning org === scopeOrgId; 404 otherwise.
 * Replica matrix: branded / standalone-master / dangling.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    platformPost: {
      aggregate: vi.fn(),
      count: vi.fn(),
      findMany: vi.fn(),
      groupBy: async (a: never) =>
        (await import("@/__tests__/helpers/synced-post-counts-mock")).syncedPostGroupBy(
          mocks.prisma.connectedAccount.findMany,
        )(a),
    },
    unifiedVideo: { count: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    // The day-bucketed time-series (2026-08-02: replaced a `take: 1000`
    // findMany that silently truncated the chart — see timeseries-window.test.ts).
    $queryRaw: vi.fn(),
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/campaigns/[id]/stats/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";
const CAMPAIGN_ID = "camp-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}
function reqGet() {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}/stats`);
}

function stubCampaign(brandId: string | null, masterCampaignId: string | null = null) {
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    userId: MEMBER,
    brandId,
    masterCampaignId,
  });
}

function viewingAs(scopeOrgId: string) {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId,
    impersonating: true,
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.platformPost.aggregate.mockResolvedValue({
    _sum: { viewCount: 123, likeCount: 10, commentCount: 5, shareCount: 2, savedCount: 1 },
  });
  mocks.prisma.unifiedVideo.count.mockResolvedValue(2);
  mocks.prisma.platformPost.count.mockResolvedValue(3);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  mocks.prisma.$queryRaw.mockResolvedValue([]);
  // A full account row (secrets included) — the stats select must project ONLY
  // the safe columns; the credential sentinel proves it.
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([
    {
      id: "acct-1",
      platform: "TIKTOK",
      username: "creator",
      profilePictureUrl: null,
      followersCount: 100,
      mediaCount: 5,
      _count: { platformPosts: 5 },
      accessToken: "ENC_ACCESS_secret",
      refreshToken: "ENC_REFRESH_secret",
    },
  ]);
});

describe("GET /api/campaigns/[id]/stats — impersonation tenant scope", () => {
  it("404s a leader (org A) viewing M for a brand-B campaign — no stats query runs", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_B);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(mocks.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(mocks.prisma.connectedAccount.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.platformPost.count).not.toHaveBeenCalled();
  });

  it("branded replica whose brand IS the bound org: 200 + stats", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_A);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.postCount).toBe(5); // unifiedVideo 2 + unmatched platformPost 3
  });

  it("standalone-master replica whose master's owner IS the bound org: 200", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, "master-A");
    mocks.prisma.campaign.findUnique.mockResolvedValue({ brandId: null, userId: ORG_A });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
  });

  it("404s a standalone-master replica whose master belongs to a FOREIGN org", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, "master-B");
    mocks.prisma.campaign.findUnique.mockResolvedValue({ brandId: ORG_B, userId: "owner-B" });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
  });

  it("404s a DANGLING replica whose master no longer exists (fail closed)", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, "ghost");
    mocks.prisma.campaign.findUnique.mockResolvedValue(null);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
  });

  it("404s a plain personal campaign (brandId null, no master)", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, null);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("credential sentinel: an ALLOWED response serializes NO account secret", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_A);

    const res = await GET(reqGet(), params());
    const serialized = JSON.stringify(await res.json());
    for (const key of ["accessToken", "refreshToken", "pageAccessToken", "browserCookies", "proxyUrl", "fingerprintSeed"]) {
      expect(serialized).not.toContain(key);
    }
    expect(serialized).not.toContain("ENC_ACCESS_secret");
  });

  it("self-session (not impersonating) is byte-identical: a brand-B campaign still loads", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    stubCampaign(ORG_B);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });
});
