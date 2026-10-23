/**
 * GET /api/campaigns/[id]/videos AND /videos/[videoId] — impersonation
 * cross-tenant scope (VIEW-AS wave B / B2).
 *
 * Threat model: leader L runs org A (scopeOrgId). Member M ALSO belongs to brand
 * B. L "views as" M. Both routes' findFirst is `where: { id, userId: M }`, so M's
 * brand-B synced videos / per-platform metrics would load. The canonical guard
 * admits iff owning org === scopeOrgId; 404 otherwise. Replica matrix on the list.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
    unifiedVideo: { findFirst: vi.fn() },
    publicCreatorVideo: { findFirst: vi.fn() },
    // getSiteSettings' only query. The route resolves the campaign's real
    // counting window into `effectiveViewFreezeDays` (ticket dab2c1e3).
    siteSettings: {
      findUnique: async () => ({ id: "default", viewFreezeDays: 14 }),
    },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/matching/sort", () => ({
  sortVideosByMostRecentMatch: (v: unknown[]) => v,
}));

import { GET as GET_LIST } from "@/app/api/campaigns/[id]/videos/route";
import { GET as GET_DETAIL } from "@/app/api/campaigns/[id]/videos/[videoId]/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";
const CAMPAIGN_ID = "camp-1";
const VIDEO_ID = "vid-1";

function listParams() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}
function detailParams() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID, videoId: VIDEO_ID }) };
}
function reqList() {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}/videos`);
}
function reqDetail() {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}/videos/${VIDEO_ID}`);
}

function stubCampaign(brandId: string | null, masterCampaignId: string | null = null) {
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    name: "Camp",
    color: "#fff",
    userId: MEMBER,
    brandId,
    masterCampaignId,
    connectedAccounts: [{ id: "acct-1" }],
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

function selfSession() {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: MEMBER,
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  mocks.prisma.unifiedVideo.findFirst.mockResolvedValue(null);
  mocks.prisma.platformPost.findFirst.mockResolvedValue(null);
  mocks.prisma.publicCreatorVideo.findFirst.mockResolvedValue(null);
});

describe("GET /api/campaigns/[id]/videos — impersonation tenant scope", () => {
  it("404s a leader (org A) viewing M for a brand-B campaign — posts never queried", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_B);

    const res = await GET_LIST(reqList(), listParams());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("branded replica whose brand IS the bound org: 200 + videos", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_A);

    const res = await GET_LIST(reqList(), listParams());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty("videos");
  });

  it("standalone-master replica whose master's owner IS the bound org: 200", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, "master-A");
    mocks.prisma.campaign.findUnique.mockResolvedValue({ brandId: null, userId: ORG_A });

    const res = await GET_LIST(reqList(), listParams());
    expect(res.status).toBe(200);
  });

  it("404s a DANGLING replica whose master no longer exists (fail closed)", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, "ghost");
    mocks.prisma.campaign.findUnique.mockResolvedValue(null);

    const res = await GET_LIST(reqList(), listParams());
    expect(res.status).toBe(404);
  });

  it("self-session is byte-identical: a brand-B campaign still loads", async () => {
    selfSession();
    stubCampaign(ORG_B);

    const res = await GET_LIST(reqList(), listParams());
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });
});

describe("GET /api/campaigns/[id]/videos/[videoId] — impersonation tenant scope", () => {
  it("404s a leader (org A) viewing M for a brand-B campaign — no video lookup runs", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_B);

    const res = await GET_DETAIL(reqDetail(), detailParams());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "UGC Deal not found" });
    expect(mocks.prisma.unifiedVideo.findFirst).not.toHaveBeenCalled();
    expect(mocks.prisma.platformPost.findFirst).not.toHaveBeenCalled();
  });

  it("branded replica whose brand IS the bound org: proceeds to video lookup (404 video not found)", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_A);

    const res = await GET_DETAIL(reqDetail(), detailParams());
    // Campaign authorized → the route runs the video lookups (all null here → 404
    // "Video not found", NOT the campaign 404).
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Video not found" });
    expect(mocks.prisma.unifiedVideo.findFirst).toHaveBeenCalled();
  });

  it("self-session is byte-identical: brand-B campaign authorized, video lookup runs", async () => {
    selfSession();
    stubCampaign(ORG_B);

    const res = await GET_DETAIL(reqDetail(), detailParams());
    expect(mocks.prisma.unifiedVideo.findFirst).toHaveBeenCalled();
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
    expect(res.status).toBe(404); // video not found, campaign fine
  });
});
