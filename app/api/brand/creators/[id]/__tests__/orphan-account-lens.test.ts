/**
 * REGRESSION SUITE for the "orphan account" defect (#1155 → this fix).
 *
 * #1155 defined an orphan account as `campaignId IS NULL` and dropped those
 * accounts from the creator-detail metrics lens. Measured read-only against
 * production, that predicate matched 53 LIVE accounts carrying 1,662
 * PlatformPost rows — the normal state of a Post-for-Me connect that was never
 * assigned a campaign, not "past / unattached socials". Five real members went
 * from >0 posts to exactly 0 (worst: 355 → 0), and because the VIDEOS LEDGER
 * kept its own wider predicate, one page rendered "Total Views 0 / Videos 0"
 * directly above a ledger listing all 355 of those videos.
 *
 * These tests are deliberately NOT written against mock return values. Both
 * routes run for real against a fixture universe of accounts + posts, and the
 * `where` each route BUILDS is evaluated by lib/brand/__tests__/
 * account-where-eval.ts to decide what comes back. That is the point: #1155's
 * own tests asserted the literal (wrong) predicate and passed, because nothing
 * ever asked which rows the predicate actually selects. The evaluator also
 * THROWS on any predicate key it does not model, so a future clause cannot be
 * silently ignored here either.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  accountMatches,
  selectAccounts,
  selectPostIds,
  type LensAccount,
  type LensPost,
} from "@/lib/brand/__tests__/account-where-eval";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn(), create: vi.fn() },
    connectedAccount: { findMany: vi.fn(), count: vi.fn() },
    scheduledPost: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
    payment: { findMany: vi.fn(), aggregate: vi.fn() },
    // getPublicProfileUrls() -> prisma.user.findMany (marketplaceSlug).
    portfolio: { findMany: vi.fn() },
    // "Now" facts (lib/org/creator-now.ts) — not under test here.
    progressLogEntry: { findMany: vi.fn() },
    creatorTrendAlert: { findMany: vi.fn() },
  },
  getOrCreateBrandCampaign: vi.fn(),
  createId: vi.fn(() => "abcdefghxyz"),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
const mockPostedInLastDays = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => 0));
// The hero's "n videos in 7d" is the daily target calendar's own counter
// (lib/org/daily-target-calendar.ts, tested there with its own reads).
vi.mock("@/lib/org/daily-target-calendar", () => ({
  loadPostedInLastDays: (...a: unknown[]) => mockPostedInLastDays(...a),
}));
vi.mock("@paralleldrive/cuid2", () => ({ createId: mocks.createId }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));
vi.mock("@/lib/community/roadmap", () => ({
  getMemberRoadmapProgressForLeader: vi.fn(async () => null),
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET as GET_DETAIL } from "@/app/api/brand/creators/[id]/route";
import { GET as GET_VIDEOS } from "@/app/api/brand/creators/[id]/videos/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const OTHER_BRAND_ID = "brand-2";
const CREATOR_ID = "creator-jeremy";

// ───────────────────────────── fixture universe ─────────────────────────────

const LIVE = null;
const GONE = new Date("2026-01-01T00:00:00Z");

/**
 * The five account shapes the lens has to discriminate. `acc-unattached` is the
 * Jeremy Breaux shape: a live Post-for-Me connect with NO campaign, which
 * #1155 classified as an orphan and hid.
 */
const ACCOUNTS: LensAccount[] = [
  {
    id: "acc-unattached",
    userId: CREATOR_ID,
    platform: "INSTAGRAM",
    username: "jeremy.ig",
    platformUserId: "ig-1",
    disconnectedAt: LIVE,
    campaignId: null,
    campaign: null,
  },
  {
    id: "acc-brand",
    userId: CREATOR_ID,
    platform: "TIKTOK",
    username: "jeremy.tt",
    platformUserId: "tt-1",
    disconnectedAt: LIVE,
    campaignId: "camp-brand",
    campaign: { id: "camp-brand", name: "Brand One", brandId: BRAND_ID },
  },
  {
    id: "acc-personal",
    userId: CREATOR_ID,
    platform: "YOUTUBE",
    username: "jeremy.yt",
    platformUserId: "yt-1",
    disconnectedAt: LIVE,
    campaignId: "camp-personal",
    campaign: { id: "camp-personal", name: "My Own", brandId: null },
  },
  {
    id: "acc-other-brand",
    userId: CREATOR_ID,
    platform: "FACEBOOK",
    username: "jeremy.fb",
    platformUserId: "fb-1",
    disconnectedAt: LIVE,
    campaignId: "camp-other",
    campaign: { id: "camp-other", name: "Rival", brandId: OTHER_BRAND_ID },
  },
  {
    id: "acc-dead",
    userId: CREATOR_ID,
    platform: "INSTAGRAM",
    username: "jeremy.old",
    platformUserId: "ig-old",
    disconnectedAt: GONE,
    campaignId: null,
    campaign: null,
  },
];

function post(
  id: string,
  connectedAccountId: string,
  viewCount: number,
  over: Partial<LensPost> = {},
): LensPost {
  const acc = ACCOUNTS.find((a) => a.id === connectedAccountId)!;
  return {
    id,
    platformPostId: `plat-${id}`,
    connectedAccountId,
    platform: acc.platform,
    viewCount,
    mediaUrl: null,
    permalinkUrl: null,
    caption: null,
    // ⚠️ RELATIVE TO NOW, never a literal date: the charts are a trailing
    // 90-day window, and a fixed "2026-07-01" aged out on 2026-09-29 and turned
    // this suite red on an untouched main.
    postedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    markedIrrelevantAt: null,
    excludeFromEarnings: false,
    unifiedVideoId: null,
    ...over,
  };
}

/** Clean universe: every post live and relevant. */
const POSTS: LensPost[] = [
  // The 355 that vanished, in miniature.
  post("p-unattached-1", "acc-unattached", 100),
  post("p-unattached-2", "acc-unattached", 200),
  post("p-unattached-3", "acc-unattached", 300),
  post("p-brand-1", "acc-brand", 10),
  post("p-brand-2", "acc-brand", 20),
  post("p-personal-1", "acc-personal", 5),
  // Must NEVER surface on this brand's page (#244).
  post("p-other-1", "acc-other-brand", 9_000),
  post("p-other-2", "acc-other-brand", 9_000),
  // Disconnected account's history neither counts nor displays.
  post("p-dead-1", "acc-dead", 7_000),
];

const UNATTACHED_POST_IDS = ["p-unattached-1", "p-unattached-2", "p-unattached-3"];
const UNATTACHED_VIEWS = 600;

// ───────────────────────── where-evaluating fake prisma ─────────────────────

/** The union of every column either route selects, so one shaper serves both. */
function shapeAccount(a: LensAccount) {
  return {
    id: a.id,
    platform: a.platform,
    username: a.username,
    platformUserId: a.platformUserId ?? null,
    campaignId: a.campaignId,
    campaign: a.campaign
      ? { id: a.campaign.id ?? a.campaignId, name: a.campaign.name ?? "Campaign" }
      : null,
  };
}

const ZERO_RATE_CAMPAIGN = {
  id: "camp-brand",
  paymentPerVideo: 0,
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
  cpmMode: "OFF",
  cpmMinViews: 0,
  tierEvaluationMode: "PER_VIDEO",
  viewAggregationMode: "HIGHEST",
};

function shapePost(p: LensPost) {
  const acc = ACCOUNTS.find((a) => a.id === p.connectedAccountId)!;
  return {
    id: p.id,
    platformPostId: p.platformPostId,
    connectedAccountId: p.connectedAccountId,
    platform: p.platform,
    viewCount: p.viewCount,
    likeCount: 0,
    commentCount: 0,
    mediaUrl: p.mediaUrl,
    permalinkUrl: p.permalinkUrl ?? null,
    caption: p.caption ?? null,
    postedAt: p.postedAt,
    excludeFromEarnings: p.excludeFromEarnings ?? false,
    markedIrrelevantAt: p.markedIrrelevantAt,
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: null,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: null,
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: null,
    manualEarningsOverride: null,
    overrideSource: null,
    overrideOriginalCents: null,
    overrideReason: null,
    unifiedVideoLink: p.unifiedVideoId
      ? { unifiedVideoId: p.unifiedVideoId }
      : null,
    // The real select (SAME_VIDEO_SELECT) also carries userId + campaignId.
    connectedAccount: {
      userId: acc.userId,
      campaignId: acc.campaignId,
      username: acc.username,
      campaign: acc.campaign?.brandId === BRAND_ID ? ZERO_RATE_CAMPAIGN : null,
    },
  };
}

/** Every `where` the routes handed to prisma, in call order, per model. */
let accountWheres: unknown[];
let postWheres: unknown[];
let countWheres: unknown[];

function seed(posts: readonly LensPost[] = POSTS) {
  accountWheres = [];
  postWheres = [];
  countWheres = [];

  mocks.getServerSession.mockResolvedValue({
    user: { id: BRAND_ID, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: "camp-brand",
    brandId: BRAND_ID,
    userId: BRAND_ID,
  });
  mocks.getOrCreateBrandCampaign.mockResolvedValue(ZERO_RATE_CAMPAIGN);
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({
    id: "mem-1",
    brandId: BRAND_ID,
    creatorId: CREATOR_ID,
    joinedAt: new Date("2026-01-01T00:00:00Z"),
    creator: {
      id: CREATOR_ID,
      name: "Jeremy Breaux",
      email: "j@example.test",
      image: null,
    },
  });
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.user.findMany.mockResolvedValue([]);
  mocks.prisma.portfolio.findMany.mockResolvedValue([]);
  mocks.prisma.progressLogEntry.findMany.mockResolvedValue([]);
  mocks.prisma.creatorTrendAlert.findMany.mockResolvedValue([]);
  mocks.prisma.payment.findMany.mockResolvedValue([]);
  mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: 0 } });

  mocks.prisma.connectedAccount.findMany.mockImplementation(
    async (args: { where: unknown }) => {
      accountWheres.push(args.where);
      return selectAccounts(ACCOUNTS, args.where).map(shapeAccount);
    },
  );
  mocks.prisma.connectedAccount.count.mockImplementation(
    async (args: { where: unknown }) => {
      countWheres.push(args.where);
      return selectAccounts(ACCOUNTS, args.where).length;
    },
  );
  mocks.prisma.platformPost.findMany.mockImplementation(
    async (args: { where: unknown }) => {
      postWheres.push(args.where);
      const ids = new Set(selectPostIds(ACCOUNTS, posts, args.where));
      return posts.filter((p) => ids.has(p.id)).map(shapePost);
    },
  );
}

function detailReq() {
  return new NextRequest(`http://localhost/api/brand/creators/${CREATOR_ID}`);
}
function videosReq() {
  return new NextRequest(
    `http://localhost/api/brand/creators/${CREATOR_ID}/videos`,
  );
}
function params() {
  return { params: Promise.resolve({ id: CREATOR_ID }) };
}

/**
 * Post wheres that go through the ACCOUNT LENS (`connectedAccount` relation
 * filter). Excludes buildProfileUrlMap's unrelated `connectedAccountId` lookup,
 * which is keyed on ids the lens already returned.
 */
function lensPostWheres(): Record<string, unknown>[] {
  return postWheres.filter(
    (w) => (w as Record<string, unknown>).connectedAccount !== undefined,
  ) as Record<string, unknown>[];
}

/**
 * The metrics lens' post `where` — the one that feeds the stat strip, all three
 * charts and Top Videos. Identified by its `markedIrrelevantAt` clause, which
 * only the brand metrics read carries.
 */
function metricsPostWhere(): Record<string, unknown> {
  const found = lensPostWheres().filter(
    (w) => w.markedIrrelevantAt !== undefined,
  );
  expect(found).toHaveLength(1);
  return found[0];
}

/**
 * The videos ledger's TWO post wheres — the payable half and the display-only
 * half, whose UNION is the ledger's post set. The route's third read is the
 * unwindowed group-id dedupe query (`unifiedVideoLink`-scoped), not a lens.
 */
function ledgerPostWheres(): Record<string, unknown>[] {
  const found = lensPostWheres().filter(
    (w) =>
      w.markedIrrelevantAt === undefined && w.unifiedVideoLink === undefined,
  );
  expect(found).toHaveLength(2);
  return found;
}

beforeEach(() => {
  vi.clearAllMocks();
  seed();
});

// ───────────────────────────────── TEST 1 ───────────────────────────────────

describe("brand creator detail — a member whose only live account has NO campaign", () => {
  it("still charts their posts (the 355 → 0 blackout must not recur)", async () => {
    // Exactly the production shape: one live account, campaignId null, nothing
    // else. Under #1155 the lens matched no account at all, so the page
    // rendered 0 views / 0 videos / three empty charts / empty Top Videos.
    const onlyUnattached = POSTS.filter(
      (p) => p.connectedAccountId === "acc-unattached",
    );
    mocks.prisma.platformPost.findMany.mockImplementation(
      async (args: { where: unknown }) => {
        postWheres.push(args.where);
        const ids = new Set(selectPostIds(ACCOUNTS, onlyUnattached, args.where));
        return onlyUnattached.filter((p) => ids.has(p.id)).map(shapePost);
      },
    );
    mocks.prisma.connectedAccount.findMany.mockImplementation(
      async (args: { where: unknown }) => {
        accountWheres.push(args.where);
        return selectAccounts(
          ACCOUNTS.filter((a) => a.id === "acc-unattached"),
          args.where,
        ).map(shapeAccount);
      },
    );

    const res = await GET_DETAIL(detailReq(), params());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.creator.totalViews).toBe(UNATTACHED_VIEWS);
    expect(body.creator.videoCount).toBe(3);
    expect(body.creator.connectedAccountCount).toBe(1);
    expect(body.creator.platforms).toEqual(["INSTAGRAM"]);
    expect(body.creator.accounts).toEqual([
      {
        platform: "INSTAGRAM",
        username: "jeremy.ig",
        profileUrl: expect.anything(),
        needsReauth: false,
      },
    ]);
    // The charts have real data, not ChartEmpty.
    expect(body.viewsPerPlatform.instagram).toBe(UNATTACHED_VIEWS);
    expect(body.viewsOverTime.some((d: { views: number }) => d.views > 0)).toBe(true);
    expect(body.postFrequency.some((d: { posts: number }) => d.posts > 0)).toBe(true);
    expect(body.topVideos.length).toBe(3);
  });

  it("the lens the route builds admits the unattached account and rejects the orphans", async () => {
    await GET_DETAIL(detailReq(), params());
    const where = accountWheres[0];
    const admitted = selectAccounts(ACCOUNTS, where).map((a) => a.id);
    // Unattached, this brand's campaign, and the member's own personal
    // campaign — never another brand's, never a disconnected row.
    expect(admitted).toEqual(["acc-unattached", "acc-brand", "acc-personal"]);
    expect(accountMatches(ACCOUNTS[0], where)).toBe(true);
  });
});

// ───────────────────────────────── TEST 2 ───────────────────────────────────

describe("brand creator detail — metrics lens and videos ledger select the SAME posts", () => {
  it("the two wheres agree, evaluated against the row universe (not a mock's return)", async () => {
    await GET_DETAIL(detailReq(), params());
    await GET_VIDEOS(videosReq(), params());

    const metricsIds = selectPostIds(ACCOUNTS, POSTS, metricsPostWhere());
    const ledgerWheres = ledgerPostWheres();
    const ledgerIds = [
      ...new Set(
        ledgerWheres.flatMap((w) => selectPostIds(ACCOUNTS, POSTS, w)),
      ),
    ].sort();

    expect(ledgerIds).toEqual(metricsIds);
    // And it is the RIGHT set, not two matching empties.
    expect(metricsIds).toEqual([
      "p-brand-1",
      "p-brand-2",
      "p-personal-1",
      ...UNATTACHED_POST_IDS,
    ].sort());
    // The payable and display-only halves must not double-count a post.
    const halves = ledgerWheres.map((w) => selectPostIds(ACCOUNTS, POSTS, w));
    expect(halves[0].filter((id) => halves[1].includes(id))).toEqual([]);
  });

  it("the rendered numbers agree: no '0 videos' headline above a populated ledger", async () => {
    const detail = await (await GET_DETAIL(detailReq(), params())).json();
    const ledger = await (await GET_VIDEOS(videosReq(), params())).json();

    expect(detail.creator.videoCount).toBe(ledger.videos.length);
    expect(detail.creator.totalViews).toBe(
      ledger.videos.reduce(
        (sum: number, v: { views: number }) => sum + v.views,
        0,
      ),
    );
    // The blackout signature was 0 above a non-empty ledger.
    expect(detail.creator.videoCount).toBeGreaterThan(0);
    expect(ledger.videos.length).toBe(6);
  });

  it("marked-irrelevant is the ONLY sanctioned divergence between the two lenses", async () => {
    const withIrrelevant: LensPost[] = [
      ...POSTS,
      post("p-irrelevant", "acc-unattached", 42, {
        markedIrrelevantAt: new Date("2026-07-02T00:00:00Z"),
      }),
    ];
    seed(withIrrelevant);
    await GET_DETAIL(detailReq(), params());
    await GET_VIDEOS(videosReq(), params());

    const metricsIds = selectPostIds(ACCOUNTS, withIrrelevant, metricsPostWhere());
    const ledgerIds = [
      ...new Set(
        ledgerPostWheres().flatMap((w) =>
          selectPostIds(ACCOUNTS, withIrrelevant, w),
        ),
      ),
    ].sort();

    // The brand may disown a post ("Mark Irrelevant") — the ledger keeps the
    // row so the brand can undo it, the stats drop it. Nothing else differs.
    expect(ledgerIds.filter((id) => !metricsIds.includes(id))).toEqual([
      "p-irrelevant",
    ]);
    expect(metricsIds.filter((id) => !ledgerIds.includes(id))).toEqual([]);
  });

  it("another brand's campaign account leaks into NEITHER lens (#244)", async () => {
    await GET_DETAIL(detailReq(), params());
    await GET_VIDEOS(videosReq(), params());

    for (const where of [...accountWheres, ...countWheres]) {
      const ids = selectAccounts(ACCOUNTS, where).map((a) => a.id);
      expect(ids).not.toContain("acc-other-brand");
      expect(ids).not.toContain("acc-dead");
    }
    for (const where of postWheres) {
      const ids = selectPostIds(ACCOUNTS, POSTS, where);
      expect(ids).not.toContain("p-other-1");
      expect(ids).not.toContain("p-other-2");
      expect(ids).not.toContain("p-dead-1");
    }
  });

  it("visibleAccountCount counts the unattached account (empty-state signal)", async () => {
    await GET_VIDEOS(videosReq(), params());
    const ledger = await (await GET_VIDEOS(videosReq(), params())).json();
    // 3 visible (unattached + brand + personal), 1 payable (brand only).
    expect(ledger.visibleAccountCount).toBe(3);
    expect(ledger.campaignAccountCount).toBe(1);
  });
});
