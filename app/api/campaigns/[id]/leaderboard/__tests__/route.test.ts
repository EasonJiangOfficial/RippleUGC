/**
 * Integration + SECURITY tests for GET /api/campaigns/[id]/leaderboard
 * (the CREATOR-FACING per-campaign leaderboard).
 *
 * Uses the REAL aggregation + REAL `isBrandSponsoredCampaign` against a mocked
 * Prisma + mocked session/acting-user, so the full request path — authz,
 * eligibility, campaign scoping, ranking, viewer rank, and MONEY-STRIPPING — is
 * exercised end-to-end rather than stubbed.
 *
 * Coverage:
 *  - AUTHZ: 401 unauthenticated; 403 for a creator NOT on this campaign (IDOR);
 *    200 for a participant (has an account on the campaign), the campaign owner,
 *    and the brand itself.
 *  - ELIGIBILITY: own (no brandId) → not eligible; COMMUNITY org → not eligible;
 *    single-creator brand campaign → not eligible; 404 for a missing campaign.
 *  - SCOPING: every PlatformPost / account read is filtered to THIS campaignId —
 *    never brandId, never another campaign (no cross-campaign / cross-brand leak).
 *  - MONEY: the serialized HTTP response contains NO earnings key for ANY creator
 *    (deep-walk assertion over the real response body).
 *  - RANKING: creators ranked by views desc; the viewer's rank surfaced.
 *  - EDGE CASES: tie in views, a creator with no posts, a detached account.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock session ──────────────────────────────────────────────────────────
const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

// ── Mock acting-user (impersonation-aware resolver) ────────────────────────
// Default: act as the session user (no impersonation). Tests can override.
const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: (...args: unknown[]) => mockResolveActingUserId(...args),
}));

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  campaign: { findUnique: vi.fn() },
  connectedAccount: { findFirst: vi.fn(), findMany: vi.fn() },
  user: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ── Mock image resolver (identity passthrough) ─────────────────────────────
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/campaigns/[id]/leaderboard/route";

const CAMPAIGN = "camp-1";
const BRAND = "brand-1";
const OWNER = "creator-owner";
const VIEWER = "creator-viewer";
const OTHER = "creator-other";

function ctx(id = CAMPAIGN) {
  return { params: Promise.resolve({ id }) };
}

/** A brand-sponsored campaign (brandId set, brand orgType = BRAND). */
const brandCampaign = {
  id: CAMPAIGN,
  userId: OWNER,
  brandId: BRAND,
  brand: { orgType: "BRAND" },
};

/** Authenticated as `id`, acting as self. */
function authAs(id: string) {
  mockRequireSession.mockResolvedValue({ userId: id, error: null });
  mockResolveActingUserId.mockResolvedValue({
    actingUserId: id,
    impersonating: false,
    error: null,
  });
}

/** Two distinct live creators on the campaign (VIEWER + OTHER). */
function twoCreatorsOnCampaign() {
  mockPrisma.connectedAccount.findMany.mockResolvedValue([
    { userId: VIEWER },
    { userId: OTHER },
  ]);
}

interface PostRow {
  id: string;
  platform: string;
  mediaUrl: string | null;
  caption: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: Date | null;
  connectedAccount: { userId: string };
  unifiedVideoLink: { unifiedVideoId: string } | null;
}

function mkPost(
  id: string,
  userId: string,
  views: number,
  extra: Partial<PostRow> = {},
): PostRow {
  return {
    id,
    platform: "INSTAGRAM",
    mediaUrl: null,
    caption: null,
    viewCount: views,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-01-01T00:00:00Z"),
    connectedAccount: { userId },
    unifiedVideoLink: null,
    ...extra,
  };
}

/** Wire BOTH platformPost scans (engagement + view-stats dedup) to `posts`. */
function setPosts(posts: PostRow[]) {
  mockPrisma.platformPost.findMany.mockImplementation(
    (args: { select?: Record<string, unknown> }) => {
      if (args?.select?.likeCount) return Promise.resolve(posts);
      // dedup scan: project to the view-stats shape.
      return Promise.resolve(
        posts.map((p) => ({
          viewCount: p.viewCount,
          connectedAccount: { userId: p.connectedAccount.userId },
          unifiedVideoLink: p.unifiedVideoLink,
        })),
      );
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.campaign.findUnique.mockResolvedValue(brandCampaign);
  mockPrisma.connectedAccount.findFirst.mockResolvedValue(null);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
  mockPrisma.user.findMany.mockResolvedValue([]);
  setPosts([]);
});

// ───────────────────────────────────────────────────────────────────────────
// AUTHZ
// ───────────────────────────────────────────────────────────────────────────
describe("campaign leaderboard · authz", () => {
  it("returns 401 when unauthenticated", async () => {
    const unauthorized = new Response(null, { status: 401 });
    mockRequireSession.mockResolvedValue({ userId: null, error: unauthorized });
    const res = await GET(new Request("http://t/"), ctx());
    expect(res).toBe(unauthorized);
    // Never touches the DB on an unauthenticated request.
    expect(mockPrisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the campaign does not exist", async () => {
    authAs(VIEWER);
    mockPrisma.campaign.findUnique.mockResolvedValue(null);
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(404);
  });

  it("returns 403 for a creator who is NOT a participant (IDOR rejected)", async () => {
    // An authenticated creator who owns no account on this campaign, isn't the
    // owner, and isn't the brand — must be denied even though the id is valid.
    authAs("stranger");
    mockPrisma.connectedAccount.findFirst.mockResolvedValue(null);
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/not a participant/i);
    // Rejected BEFORE any leaderboard aggregation runs.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("the participant check is scoped to THIS campaign + the acting user", async () => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
      { id: OTHER, name: "Other", image: null },
    ]);
    await GET(new Request("http://t/"), ctx());
    expect(mockPrisma.connectedAccount.findFirst).toHaveBeenCalledWith({
      where: { campaignId: CAMPAIGN, userId: VIEWER, disconnectedAt: null },
      select: { id: true },
    });
  });

  it("allows a participant (has an account on the campaign) through", async () => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
      { id: OTHER, name: "Other", image: null },
    ]);
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eligible).toBe(true);
  });

  it("allows the campaign owner through without an account on it", async () => {
    authAs(OWNER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue(null);
    twoCreatorsOnCampaign();
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "V", image: null },
      { id: OTHER, name: "O", image: null },
    ]);
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(200);
    // Owner short-circuits — no participant lookup needed.
    expect(mockPrisma.connectedAccount.findFirst).not.toHaveBeenCalled();
  });

  it("allows the brand itself through", async () => {
    authAs(BRAND);
    twoCreatorsOnCampaign();
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "V", image: null },
      { id: OTHER, name: "O", image: null },
    ]);
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(200);
    expect(mockPrisma.connectedAccount.findFirst).not.toHaveBeenCalled();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// ELIGIBILITY
// ───────────────────────────────────────────────────────────────────────────
describe("campaign leaderboard · eligibility", () => {
  it("OWN campaign (no brandId) → not eligible, empty board", async () => {
    authAs(OWNER);
    mockPrisma.campaign.findUnique.mockResolvedValue({
      id: CAMPAIGN,
      userId: OWNER,
      brandId: null,
      brand: null,
    });
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ eligible: false, leaderboard: [] });
    // No aggregation for a non-eligible campaign.
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });

  it("COMMUNITY-org campaign → not eligible (community is not brand-sponsored)", async () => {
    authAs(OWNER);
    mockPrisma.campaign.findUnique.mockResolvedValue({
      id: CAMPAIGN,
      userId: OWNER,
      brandId: "community-1",
      brand: { orgType: "COMMUNITY" },
    });
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eligible).toBe(false);
  });

  it("brand campaign with a SINGLE creator → not eligible (no one to compare to)", async () => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    mockPrisma.connectedAccount.findMany.mockResolvedValue([{ userId: VIEWER }]);
    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eligible).toBe(false);
    expect(body.leaderboard).toEqual([]);
    // We never aggregate posts for a sub-threshold campaign.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// SCOPING — never another campaign, never the brand's other campaigns
// ───────────────────────────────────────────────────────────────────────────
describe("campaign leaderboard · scoping", () => {
  beforeEach(() => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
      { id: OTHER, name: "Other", image: null },
    ]);
  });

  it("derives creators ONLY from accounts on THIS campaign", async () => {
    await GET(new Request("http://t/"), ctx());
    expect(mockPrisma.connectedAccount.findMany).toHaveBeenCalledWith({
      where: { campaignId: CAMPAIGN, disconnectedAt: null },
      select: { userId: true },
      distinct: ["userId"],
    });
  });

  it("filters EVERY post read to this campaign's accounts (no brand-wide leak)", async () => {
    setPosts([mkPost("p1", VIEWER, 10), mkPost("p2", OTHER, 5)]);
    await GET(new Request("http://t/"), ctx());
    for (const call of mockPrisma.platformPost.findMany.mock.calls) {
      const where = call[0].where as {
        connectedAccount: { campaignId?: string; campaign?: unknown };
      };
      // Scoped to the single campaign id…
      expect(where.connectedAccount.campaignId).toBe(CAMPAIGN);
      // …and NEVER widened to a brand scope.
      expect(where.connectedAccount.campaign).toBeUndefined();
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────
// MONEY — no other-creator (or any-creator) earnings in the HTTP response
// ───────────────────────────────────────────────────────────────────────────
describe("campaign leaderboard · no money leak", () => {
  it("serialized response carries NO earnings key for ANY creator", async () => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
      { id: OTHER, name: "Other", image: null },
    ]);
    setPosts([
      mkPost("v1", VIEWER, 900, { likeCount: 10, commentCount: 5 }),
      mkPost("o1", OTHER, 1500, { likeCount: 20, commentCount: 10 }),
    ]);

    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();

    const keys = new Set<string>();
    const walk = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (v && typeof v === "object") {
        for (const [k, val] of Object.entries(v)) {
          keys.add(k.toLowerCase());
          walk(val);
        }
      }
    };
    walk(body);
    for (const frag of [
      "earning",
      "pay",
      "payout",
      "amount",
      "revenue",
      "bonus",
      "money",
      "paid",
      "price",
      "decimal",
    ]) {
      for (const k of keys) {
        expect(k.includes(frag), `money key "${k}" leaked in response`).toBe(false);
      }
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────
// RANKING + viewer rank
// ───────────────────────────────────────────────────────────────────────────
describe("campaign leaderboard · ranking", () => {
  beforeEach(() => {
    authAs(VIEWER);
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
      { id: OTHER, name: "Other", image: null },
    ]);
  });

  it("ranks creators by views desc and surfaces the viewer's rank", async () => {
    // OTHER has more views than VIEWER → OTHER is #1, VIEWER #2.
    setPosts([mkPost("v1", VIEWER, 300), mkPost("o1", OTHER, 1000)]);
    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();

    expect(body.eligible).toBe(true);
    expect(body.totalCreators).toBe(2);
    expect(body.leaderboard.map((r: { creatorId: string }) => r.creatorId)).toEqual([
      OTHER,
      VIEWER,
    ]);
    expect(body.leaderboard.map((r: { rank: number }) => r.rank)).toEqual([1, 2]);
    expect(body.viewerRank).toBe(2);
    const me = body.leaderboard.find((r: { isViewer: boolean }) => r.isViewer);
    expect(me.creatorId).toBe(VIEWER);
    expect(body.totalViews).toBe(1300);
  });

  it("handles a tie in views deterministically (videoCount then name)", async () => {
    // Both 500 views; OTHER has 2 videos → OTHER ranks first.
    setPosts([
      mkPost("v1", VIEWER, 500),
      mkPost("o1", OTHER, 300, { postedAt: new Date("2026-01-01") }),
      mkPost("o2", OTHER, 200, { postedAt: new Date("2026-01-02") }),
    ]);
    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();
    expect(body.leaderboard.map((r: { creatorId: string }) => r.creatorId)).toEqual([
      OTHER,
      VIEWER,
    ]);
    expect(body.leaderboard[0].videoCount).toBe(2);
    expect(body.leaderboard[1].videoCount).toBe(1);
  });

  it("a creator with NO posts still appears, ranked last with zeroed metrics", async () => {
    setPosts([mkPost("v1", VIEWER, 400)]); // only VIEWER has content
    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();
    const other = body.leaderboard.find(
      (r: { creatorId: string }) => r.creatorId === OTHER,
    );
    expect(other).toBeTruthy();
    expect(other.totalViews).toBe(0);
    expect(other.videoCount).toBe(0);
    expect(other.engagementRate).toBe(0);
    expect(other.rank).toBe(2);
  });

  it("ignores a DETACHED account (only currently-attached creators rank)", async () => {
    // getCampaignCreatorIds returns only live (disconnectedAt:null) accounts; a
    // detached creator never enters the id set, so they never appear. Simulate
    // by returning only VIEWER + OTHER as live (a 3rd, detached creator is absent).
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { userId: VIEWER },
      { userId: OTHER },
    ]);
    setPosts([mkPost("v1", VIEWER, 400), mkPost("o1", OTHER, 100)]);
    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();
    const ids = body.leaderboard.map((r: { creatorId: string }) => r.creatorId);
    expect(ids).toEqual([VIEWER, OTHER]);
    expect(ids).not.toContain("detached-creator");
    expect(body.totalCreators).toBe(2);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// IMPERSONATION — "View as" resolves to the impersonated creator, and the
// canonical tenant guard admits only campaigns owned by the BOUND org.
// ───────────────────────────────────────────────────────────────────────────
describe("campaign leaderboard · impersonation (View as)", () => {
  it("flags the IMPERSONATED creator's row, not the live session user's (campaign IS the bound org)", async () => {
    // Session is the brand, but a valid impersonation cookie makes the acting
    // user VIEWER → VIEWER's row is the one flagged isViewer. The View-as session
    // is bound to this campaign's brand (scopeOrgId === BRAND), so the tenant
    // guard admits it.
    mockRequireSession.mockResolvedValue({ userId: BRAND, error: null });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: VIEWER,
      sessionUserId: BRAND,
      scopeOrgId: BRAND,
      impersonating: true,
      error: null,
    });
    // VIEWER is a participant via account on the campaign.
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
      { id: OTHER, name: "Other", image: null },
    ]);
    setPosts([mkPost("v1", VIEWER, 100), mkPost("o1", OTHER, 999)]);

    const res = await GET(new Request("http://t/"), ctx());
    const body = await res.json();
    const flagged = body.leaderboard.filter((r: { isViewer: boolean }) => r.isViewer);
    expect(flagged).toHaveLength(1);
    expect(flagged[0].creatorId).toBe(VIEWER);
    // The participant lookup used the ACTING (impersonated) id, not the session id.
    expect(mockPrisma.connectedAccount.findFirst).toHaveBeenCalledWith({
      where: { campaignId: CAMPAIGN, userId: VIEWER, disconnectedAt: null },
      select: { id: true },
    });
  });

  it("404s an impersonating leader whose BOUND org does NOT control this campaign, even if the acting member IS a participant", async () => {
    // Leader is bound to org 'other-org' but the campaign belongs to BRAND. The
    // shared member VIEWER is a legitimate participant (so the participant check
    // passes on the ACTING id) — only the tenant guard closes the cross-org read.
    mockRequireSession.mockResolvedValue({ userId: "leader-L", error: null });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: VIEWER,
      sessionUserId: "leader-L",
      scopeOrgId: "other-org",
      impersonating: true,
      error: null,
    });
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });

    const res = await GET(new Request("http://t/"), ctx());
    // 404 (not 403) so a foreign campaign is indistinguishable from a missing one
    // — the impersonation guard must not be an existence oracle (P1-GATE2 F6).
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Campaign not found");
    // Blocked BEFORE the eligibility / board aggregation reads.
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
  });

  it("404s a FOREIGN existing campaign where the impersonated creator is NOT a participant — the participant query never fires (F6 oracle: indistinguishable from a nonexistent id)", async () => {
    // Leader bound to 'other-org' views-as VIEWER. The campaign EXISTS, but its
    // brand (BRAND) is not the bound org, and VIEWER is NOT a participant
    // (findFirst → null). The guard runs BEFORE the participant check, so this is
    // 404 (== a nonexistent id), NOT the 403 a non-participant would otherwise
    // get — closing the existence oracle.
    mockRequireSession.mockResolvedValue({ userId: "leader-L", error: null });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: VIEWER,
      sessionUserId: "leader-L",
      scopeOrgId: "other-org",
      impersonating: true,
      error: null,
    });
    mockPrisma.connectedAccount.findFirst.mockResolvedValue(null); // NOT a participant

    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Campaign not found");
    // The participant query never ran — the guard short-circuits it, so a
    // non-participant foreign campaign is indistinguishable from a missing id.
    expect(mockPrisma.connectedAccount.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
  });

  it("does NOT apply the tenant guard for a normal self-session (byte-identical): the participant's own board renders", async () => {
    authAs(VIEWER); // impersonating:false, no scopeOrgId
    mockPrisma.connectedAccount.findFirst.mockResolvedValue({ id: "acc-1" });
    twoCreatorsOnCampaign();
    mockPrisma.user.findMany.mockResolvedValue([
      { id: VIEWER, name: "Me", image: null },
      { id: OTHER, name: "Other", image: null },
    ]);
    setPosts([mkPost("v1", VIEWER, 100), mkPost("o1", OTHER, 999)]);

    const res = await GET(new Request("http://t/"), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eligible).toBe(true);
    // campaign.findUnique returned brandCampaign; the guard never ran (no master
    // lookup, no second findUnique for tenant resolution).
    expect(mockPrisma.campaign.findUnique).toHaveBeenCalledTimes(1);
  });
});
