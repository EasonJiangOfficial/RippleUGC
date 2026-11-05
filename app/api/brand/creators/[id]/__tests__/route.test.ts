/**
 * Tests for GET /api/brand/creators/[id].
 * Validates membership gating, the MEMBER-VISIBLE brand lens (ALL synced
 * PlatformPosts on this brand's campaign accounts PLUS the member's
 * personal/no-campaign accounts — not just Ripple-published ScheduledPosts —
 * with another brand's accounts structurally excluded and marked-irrelevant
 * dropped), cross-platform video de-dup, time-series shape (90 days / 12
 * months), platform totals, and topVideos sort order.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn(), create: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    scheduledPost: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
    payment: { findMany: vi.fn(), aggregate: vi.fn() },
    // The route resolves the creator's PUBLIC marketplace portfolio link via
    // getPublicProfileUrls() -> prisma.user.findMany (marketplaceSlug).
    portfolio: { findMany: vi.fn() },
    // Team-member resolution path of requireBrandSession (non-BRAND roles).
    brandTeamMember: { findMany: vi.fn() },
    // "Now" facts (lib/org/creator-now.ts): MEMBER-authored check-ins.
    progressLogEntry: { findMany: vi.fn() },
    // "Now" facts: up to 2 open creator trend alerts.
    creatorTrendAlert: { findMany: vi.fn() },
  },
  roadmap: vi.fn(),
  getServerSession: vi.fn(),
  createId: vi.fn(() => "abcdefghxyz"),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
const mockPostedInLastDays = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => 0));
// The hero's "n videos in 7d" is the daily target calendar's own counter
// (lib/org/daily-target-calendar.ts, tested there with its own reads).
vi.mock("@/lib/org/daily-target-calendar", () => ({
  loadPostedInLastDays: (...a: unknown[]) => mockPostedInLastDays(...a),
}));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@paralleldrive/cuid2", () => ({ createId: mocks.createId }));
vi.mock("@/lib/community/roadmap", () => ({
  getMemberRoadmapProgressForLeader: (...a: unknown[]) => mocks.roadmap(...a),
}));

import { GET } from "@/app/api/brand/creators/[id]/route";
import { NextRequest } from "next/server";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/brand/creators/creator-A");
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

function seedBrand(brandId = "brand-1") {
  mocks.getServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    brandId,
    userId: brandId,
  });
}

/**
 * Seed the platformPost read. The real select (SAME_VIDEO_SELECT) always
 * carries `connectedAccount.userId`; every post here is creator-A's.
 */
function mockPosts(rows: Array<Record<string, unknown>>) {
  mocks.prisma.platformPost.findMany.mockResolvedValue(
    rows.map((r) => ({
      ...r,
      connectedAccount: {
        userId: "creator-A",
        username: null,
        campaignId: null,
        ...(r.connectedAccount as Record<string, unknown> | undefined),
      },
    })),
  );
}

function seedBaseline() {
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  mocks.prisma.user.findMany.mockResolvedValue([]);
  mocks.prisma.portfolio.findMany.mockResolvedValue([]);
  mocks.prisma.progressLogEntry.findMany.mockResolvedValue([]);
  mocks.prisma.creatorTrendAlert.findMany.mockResolvedValue([]);
  mocks.roadmap.mockResolvedValue(null);
  mocks.prisma.payment.findMany.mockResolvedValue([]);
  mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });
}

describe("GET /api/brand/creators/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  });

  it("returns 403 when caller is not a BRAND (no team seat)", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });
    mocks.prisma.user.findUnique.mockResolvedValue({ role: "CREATOR" });

    const res = await GET(req(), params("creator-A"));
    expect(res.status).toBe(403);
  });

  it("a team MANAGER can GET, scoped to the BRAND's id (not their own userId)", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "coach-1", role: "CREATOR" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { brandId: "brand-1", role: "MANAGER", brand: { orgType: "BRAND" } },
    ]);
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      id: "camp-1",
      brandId: "brand-1",
      userId: "brand-1",
    });
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date("2024-01-01"),
      creator: { id: "creator-A", name: "Alice", email: "a@x.com", image: null },
    });
    seedBaseline();

    const res = await GET(req(), params("creator-A"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creator.id).toBe("creator-A");

    // Membership + payments key on the BRAND org id, never the coach's id.
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          brandId_creatorId: { brandId: "brand-1", creatorId: "creator-A" },
        },
      }),
    );
    const paymentWhere = mocks.prisma.payment.findMany.mock.calls[0][0].where;
    expect(paymentWhere.brandId).toBe("brand-1");
  });

  it("returns 404 when creator is not a BrandMembership member", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await GET(req(), params("creator-A"));
    expect(res.status).toBe(404);
  });

  it("returns creator detail when member", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date("2024-01-01"),
      creator: {
        id: "creator-A",
        name: "Alice",
        email: "a@x.com",
        image: null,
      },
    });
    seedBaseline();

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.creator.id).toBe("creator-A");
    expect(body.creator.name).toBe("Alice");
  });

  it("viewsOverTime has 91 entries (inclusive 90 days ago through today)", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    seedBaseline();

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();
    // The route iterates from ninetyDaysAgo through now inclusive, yielding 91 points.
    expect(body.viewsOverTime.length).toBeGreaterThanOrEqual(90);
    expect(body.viewsOverTime.length).toBeLessThanOrEqual(92);
    for (const entry of body.viewsOverTime) {
      expect(entry).toHaveProperty("date");
      expect(entry).toHaveProperty("views");
    }
  });

  it("earningsPerMonth has 12-13 entries spanning last 12 months", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    seedBaseline();

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();
    // Loop walks month-by-month from twelveMonthsAgo to now inclusive → 12 or 13 depending on date
    expect(body.earningsPerMonth.length).toBeGreaterThanOrEqual(12);
    expect(body.earningsPerMonth.length).toBeLessThanOrEqual(13);
    for (const entry of body.earningsPerMonth) {
      expect(entry.month).toMatch(/^\d{4}-\d{2}$/);
      expect(typeof entry.earnings).toBe("number");
    }
  });

  it("topVideos sorted by views descending", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    const now = new Date();
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
    mockPosts([
      {
        id: "pp1",
        platform: "INSTAGRAM",
        viewCount: 100,
        mediaUrl: "m1",
        postedAt: now,
      },
      {
        id: "pp2",
        platform: "TIKTOK",
        viewCount: 5000,
        mediaUrl: "m2",
        postedAt: now,
      },
      {
        id: "pp3",
        platform: "INSTAGRAM",
        viewCount: 500,
        mediaUrl: "m3",
        postedAt: now,
      },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);
    mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    expect(body.topVideos.map((v: { views: number }) => v.views)).toEqual([
      5000, 500, 100,
    ]);
  });

  it("topVideos.thumbnail is wrapped through the self-healing /api/thumbnail route, never the raw mediaUrl (B4 residual-class fix)", async () => {
    // Regression: this route used to serve topVideos[].thumbnail as the RAW
    // stored mediaUrl — a signed IG/TikTok CDN URL that expires within hours,
    // with NO heal path at all (the community twin of this route already
    // wrapped with selfHealingThumbUrl; this one did not). Every other
    // Top-Videos surface in the app (community creator-detail, both
    // dashboards) serves thumbnails through /api/thumbnail so they self-heal
    // on view — this pins the brand creator-detail grid to the same
    // contract.
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
    mockPosts([
      {
        id: "pp-with-thumb",
        platform: "INSTAGRAM",
        viewCount: 100,
        mediaUrl: "https://scontent.cdninstagram.com/expiring-signed-url.jpg",
        postedAt: new Date(),
      },
      {
        id: "pp-no-thumb",
        platform: "TIKTOK",
        viewCount: 50,
        mediaUrl: null,
        postedAt: new Date(),
      },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);
    mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    const withThumb = body.topVideos.find(
      (v: { postId: string }) => v.postId === "pp-with-thumb",
    );
    const withoutThumb = body.topVideos.find(
      (v: { postId: string }) => v.postId === "pp-no-thumb",
    );
    // Wrapped self-heal endpoint, NOT the raw CDN URL.
    expect(withThumb.thumbnail).toBe(
      "/api/thumbnail?id=pp-with-thumb&type=PLATFORM_POST",
    );
    expect(withThumb.thumbnail).not.toMatch(/cdninstagram/);
    // No stored mediaUrl → null (renders the placeholder), never the string "null".
    expect(withoutThumb.thumbnail).toBeNull();
  });

  it("counts ALL synced PlatformPosts — a post NOT published through Ripple appears", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    seedBaseline();
    // Two feed-synced posts with NO Ripple linkage; one is older than 90
    // days — the old route windowed PlatformPosts to 90 days and fell back
    // to Ripple-only ScheduledPosts, so this creator showed 0 videos.
    mockPosts([
      {
        id: "pp-recent",
        platform: "TIKTOK",
        viewCount: 7000,
        mediaUrl: "m1",
        postedAt: new Date(),
        unifiedVideoLink: null,
      },
      {
        id: "pp-old",
        platform: "INSTAGRAM",
        viewCount: 3000,
        mediaUrl: "m2",
        postedAt: new Date("2024-01-15T00:00:00Z"),
        unifiedVideoLink: null,
      },
    ]);

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    expect(res.status).toBe(200);
    // Hero stats come from the PlatformPost lens, not Ripple publishes.
    expect(body.creator.videoCount).toBe(2);
    expect(body.creator.totalViews).toBe(10000);
    // Top Videos is ALL-TIME — the 2024 post still lists.
    expect(body.topVideos.map((v: { postId: string }) => v.postId)).toEqual([
      "pp-recent",
      "pp-old",
    ]);
    // The Ripple-publish table is no longer consulted at all.
    expect(mocks.prisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });

  it("pins the MEMBER-VISIBLE brand lens: campaign + personal accounts, other brands structurally excluded, irrelevant dropped", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    seedBaseline();

    await GET(req(), params("creator-A"));

    // Member DISPLAY lens: THIS brand's campaign accounts PLUS the member's
    // UNATTACHED accounts (campaignId null — a live connect that was simply
    // never assigned a campaign, NOT an orphan) PLUS their personal-campaign
    // (brandId null) accounts. Another brand's campaign accounts can never
    // match — structural exclusion (#244). Marked-irrelevant posts drop out;
    // disconnected accounts stop counting.
    const visibleWhere = {
      userId: "creator-A",
      disconnectedAt: null,
      OR: [
        { campaign: { brandId: "brand-1" } },
        { campaignId: null },
        { campaign: { brandId: null } },
      ],
    };
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          connectedAccount: visibleWhere,
          markedIrrelevantAt: null,
        },
      }),
    );
    // The header's connected-accounts block uses the same visibility rule —
    // another brand's account must not even reveal its existence.
    expect(mocks.prisma.connectedAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: visibleWhere }),
    );
  });

  it("counts posts on the member's PERSONAL accounts so the charts populate (member visibility)", async () => {
    // The owner-reported bug: a member whose connected accounts sit on their
    // PERSONAL campaign (not the brand's) showed videos in the ledger but
    // EMPTY hero numbers and charts — the old stats scope was campaign-only.
    // The route now reads ONE member-visible query; these rows stand in for
    // personal-account posts (no ScheduledPost/PostTarget linkage at all).
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    seedBaseline();
    const now = new Date();
    mockPosts([
      {
        id: "pp-personal",
        platform: "TIKTOK",
        viewCount: 4000,
        mediaUrl: null,
        postedAt: now,
        unifiedVideoLink: null,
      },
    ]);

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.creator.videoCount).toBe(1);
    expect(body.creator.totalViews).toBe(4000);
    expect(body.viewsPerPlatform.tiktok).toBe(4000);
    // The views-over-time chart gets the post too (posted today).
    const overTimeSum = body.viewsOverTime.reduce(
      (acc: number, e: { views: number }) => acc + e.views,
      0,
    );
    expect(overTimeSum).toBe(4000);
    expect(body.topVideos).toHaveLength(1);
  });

  it("de-dupes a cross-platform group to ONE video at its best copy's views", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    seedBaseline();
    const now = new Date();
    mockPosts([
      {
        id: "pp-ig",
        platform: "INSTAGRAM",
        viewCount: 2000,
        mediaUrl: null,
        postedAt: now,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      },
      {
        id: "pp-tt",
        platform: "TIKTOK",
        viewCount: 8000,
        mediaUrl: null,
        postedAt: now,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      },
      {
        id: "pp-solo",
        platform: "TIKTOK",
        viewCount: 500,
        mediaUrl: null,
        postedAt: now,
        unifiedVideoLink: null,
      },
    ]);

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    // The IG+TT group counts ONCE; the standalone post counts once.
    expect(body.creator.videoCount).toBe(2);
    // Each video counts once at its best copy: 8000 (TT) + 500, never 2000 + 8000 + 500.
    expect(body.creator.totalViews).toBe(8500);
  });

  it.each([false, true])("hero counts a twin-connected post once, keeping the twin's UnifiedVideo edge (reverse=%s)", async (reverse) => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    seedBaseline();
    const now = new Date();
    // One TikTok post synced on two live rows (same platformPostId); only the
    // LOWER-viewed copy carries the UnifiedVideo link that joins the IG copy.
    const rows = [
      { id: "tt-linked", platformPostId: "tt-1", platform: "TIKTOK", viewCount: 300, mediaUrl: null, postedAt: now, unifiedVideoLink: { unifiedVideoId: "uv-1" } },
      { id: "tt-twin", platformPostId: "tt-1", platform: "TIKTOK", viewCount: 350, mediaUrl: null, postedAt: now, unifiedVideoLink: null },
      { id: "ig", platformPostId: "ig-1", platform: "INSTAGRAM", viewCount: 100, mediaUrl: null, postedAt: now, unifiedVideoLink: { unifiedVideoId: "uv-1" } },
    ];
    if (reverse) rows.reverse();
    mockPosts(rows);

    const body = await (await GET(req(), params("creator-A"))).json();
    expect(body.creator.videoCount).toBe(1);
    expect(body.creator.totalViews).toBe(350);
  });

  it("includes YOUTUBE in creator.platforms when a YouTube account is connected", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    seedBaseline();
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      { id: "ca-yt", platform: "YOUTUBE", username: "alice_yt" },
      { id: "ca-ig", platform: "INSTAGRAM", username: "alice_ig" },
    ]);

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.creator.platforms).toContain("YOUTUBE");
    expect(body.creator.platforms).toEqual(["INSTAGRAM", "YOUTUBE"]);
    expect(body.creator.connectedAccountCount).toBe(2);
  });

  it("viewsPerPlatform counts YouTube and Facebook views instead of dropping them", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    const now = new Date();
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
    mockPosts([
      { id: "1", platform: "YOUTUBE", viewCount: 300, mediaUrl: null, postedAt: now },
      { id: "2", platform: "FACEBOOK", viewCount: 40, mediaUrl: null, postedAt: now },
      { id: "3", platform: "INSTAGRAM", viewCount: 100, mediaUrl: null, postedAt: now },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);
    mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    expect(body.viewsPerPlatform.youtube).toBe(300);
    expect(body.viewsPerPlatform.facebook).toBe(40);
    expect(body.viewsPerPlatform.instagram).toBe(100);
    expect(body.viewsPerPlatform.tiktok).toBe(0);
    // All four platform buckets reconcile with the time-series total — the
    // old accumulator lost the YouTube/Facebook share here.
    const platformSum =
      body.viewsPerPlatform.instagram +
      body.viewsPerPlatform.tiktok +
      body.viewsPerPlatform.youtube +
      body.viewsPerPlatform.facebook;
    const overTimeSum = body.viewsOverTime.reduce(
      (acc: number, e: { views: number }) => acc + e.views,
      0,
    );
    expect(platformSum).toBe(440);
    expect(overTimeSum).toBe(440);
  });

  it("viewsPerPlatform totals match sum of viewsOverTime total", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: new Date(),
      creator: { id: "creator-A", name: "A", email: "a@x", image: null },
    });
    const now = new Date();
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
    mockPosts([
      { id: "1", platform: "INSTAGRAM", viewCount: 100, mediaUrl: null, postedAt: now },
      { id: "2", platform: "TIKTOK", viewCount: 200, mediaUrl: null, postedAt: now },
      { id: "3", platform: "INSTAGRAM", viewCount: 50, mediaUrl: null, postedAt: now },
    ]);
    mocks.prisma.payment.findMany.mockResolvedValue([]);
    mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });

    const res = await GET(req(), params("creator-A"));
    const body = await res.json();

    const platformSum =
      body.viewsPerPlatform.instagram + body.viewsPerPlatform.tiktok;
    const overTimeSum = body.viewsOverTime.reduce(
      (acc: number, e: { views: number }) => acc + e.views,
      0,
    );
    expect(platformSum).toBe(350);
    expect(overTimeSum).toBe(350);
    expect(platformSum).toBe(overTimeSum);
  });
});

describe("GET /api/brand/creators/[id] · now facts + needsReauth (parity)", () => {
  const DAY = 86_400_000;
  const ago = (d: number) => new Date(Date.now() - d * DAY);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  });

  // Moved to the 2026-10-25 ruling (review leftover b): videosLast7d is the
  // daily target calendar's own counter (loadPostedInLastDays), never a second
  // count over this route's post list; its de-dupe is tested with it.
  it("emits the same now-facts shape as the community route, MEMBER-only check-in, the calendar's 7d videos", async () => {
    seedBrand();
    mockPostedInLastDays.mockResolvedValueOnce(1);
    mocks.prisma.brandMembership.findUnique.mockResolvedValue({
      brandId: "brand-1",
      creatorId: "creator-A",
      joinedAt: ago(9.5),
      creator: { id: "creator-A", name: "Alice", email: "a@x.com", image: null },
      status: { id: "st-1", label: "Active", color: "#00aa00" },
      trackerLight: "GREEN",
      trackerStartDate: null,
      trackerMilestone: null,
      trackerNotes: null,
      trackerPhase: null,
    });
    seedBaseline();
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([
      { id: "a1", platform: "INSTAGRAM", username: "alice", platformUserId: null, needsReauthAt: new Date() },
      { id: "a2", platform: "TIKTOK", username: "alicetok", platformUserId: null, needsReauthAt: null },
    ]);
    mockPosts([
      { id: "p1", platformPostId: "ig-1", platform: "INSTAGRAM", mediaType: "REEL", viewCount: 1, mediaUrl: null, postedAt: ago(1), unifiedVideoLink: { unifiedVideoId: "uv-1" } },
      { id: "p2", platformPostId: "tt-1", platform: "TIKTOK", mediaType: "VIDEO", viewCount: 1, mediaUrl: null, postedAt: ago(1), unifiedVideoLink: { unifiedVideoId: "uv-1" } },
      { id: "p3", platformPostId: "tt-2", platform: "TIKTOK", mediaType: "VIDEO", viewCount: 1, mediaUrl: null, postedAt: ago(30), unifiedVideoLink: null },
      // A carousel in the window is not a video (the calendar's rule).
      { id: "p4", platformPostId: "ig-2", platform: "INSTAGRAM", mediaType: "CAROUSEL_ALBUM", viewCount: 1, mediaUrl: null, postedAt: ago(1), unifiedVideoLink: null },
    ]);
    mocks.prisma.progressLogEntry.findMany.mockResolvedValue([
      { creatorId: "creator-A", authorRole: "MEMBER", entryDate: new Date("2026-10-22T00:00:00.000Z"), body: "x" },
    ]);
    mocks.roadmap.mockResolvedValue({ done: 1, total: 4, overdue: 0, steps: [] });
    mocks.prisma.creatorTrendAlert.findMany.mockResolvedValue([
      { id: "al-1", title: "Views dropped 40%" },
      { id: "al-2", title: "No posts in 5 days" },
    ]);

    const res = await GET(req(), params("creator-A"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.now).toEqual({
      status: { id: "st-1", label: "Active", color: "#00aa00" },
      tracker: { light: "GREEN", startDate: null, milestone: null, notes: null, phase: null },
      // 2026-10-23 ruling: Day N = the roster's days figure (join day = 0).
      dayN: 9,
      roadmap: { done: 1, total: 4, overdue: 0 },
      lastCheckIn: "2026-10-22T00:00:00.000Z",
      videosLast7d: 1,
      openAlerts: [
        { id: "al-1", title: "Views dropped 40%" },
        { id: "al-2", title: "No posts in 5 days" },
      ],
    });
    // Keyed on the session BRAND id (not a team member's userId), gated on Alerts.
    expect(mocks.prisma.creatorTrendAlert.findMany.mock.calls[0][0].where).toMatchObject({
      brandId: "brand-1",
      creatorId: "creator-A",
      dismissedAt: null,
      brand: { alertsEnabled: true },
    });
    expect(mocks.prisma.progressLogEntry.findMany.mock.calls[0][0].where).toEqual({
      brandId: "brand-1",
      creatorId: { in: ["creator-A"] },
      authorRole: "MEMBER",
    });
    const byUser = Object.fromEntries(
      body.creator.accounts.map((a: { username: string; needsReauth: boolean }) => [a.username, a.needsReauth]),
    );
    expect(byUser).toEqual({ alice: true, alicetok: false });
    // The calendar's counter, keyed on the session BRAND id and lens.
    expect(mockPostedInLastDays).toHaveBeenCalledWith(
      { orgId: "brand-1", orgKind: "BRAND" },
      "creator-A",
      expect.any(Date),
    );
  });

  it("keeps the 404 IDOR guard: a non-member never triggers a now-facts read", async () => {
    seedBrand();
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(req(), params("creator-A"));
    expect(res.status).toBe(404);
    expect(mocks.prisma.progressLogEntry.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.creatorTrendAlert.findMany).not.toHaveBeenCalled();
    expect(mocks.roadmap).not.toHaveBeenCalled();
    expect(mockPostedInLastDays).not.toHaveBeenCalled();
  });
});
