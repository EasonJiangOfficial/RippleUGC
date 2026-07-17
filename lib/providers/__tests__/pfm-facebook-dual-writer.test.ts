/**
 * Dual-writer safety tests for the PFM feed sync (lib/providers/post-for-me.ts).
 *
 * Facebook metrics are written by TWO independent jobs: this PFM feed sync AND
 * the Apify facebook-metrics-refresh worker. `normalizeMetrics` zero-fills
 * absent FB fields, so a SPARSE FB feed item must never (a) clobber an
 * Apify-written real metric with 0, nor (b) stamp viewsSyncedAt / reset
 * viewsFrozen (which would hide the row from the Apify stale cohort). These
 * tests drive the REAL syncPosts code path (both the ordinary upsert-update and
 * the phantom-promotion claim) and pin the FB no-overwrite behavior — while
 * asserting Instagram/TikTok payloads are left byte-identical (their identical
 * hazard is a separate, ledgered owner decision, intentionally NOT fixed here).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount, Platform } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosGet = vi.fn();
const mockUpsert = vi.fn();
const mockUpdateMany = vi.fn();
const mockFindMany = vi.fn();
const mockFindUnique = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: vi.fn(),
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    platformPost: {
      upsert: (...a: unknown[]) => mockUpsert(...a),
      updateMany: (...a: unknown[]) => mockUpdateMany(...a),
      findMany: (...a: unknown[]) => mockFindMany(...a),
      findUnique: (...a: unknown[]) => mockFindUnique(...a),
    },
    connectedAccount: {
      // loadCampaignPaySnapshot — no campaign in these fixtures.
      findUnique: async () => ({ campaign: null }),
    },
  },
}));

// See post-for-me-facebook.test.ts: prevents a real, never-closed ioredis
// connection from the fire-and-forget capacity meter (teardown-error class).
vi.mock("@/lib/capacity/instrument", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/capacity/instrument")
  >("@/lib/capacity/instrument");
  return { ...actual, meterPostForMePublish: vi.fn() };
});

function makeAccount(platform: Platform, overrides: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "acc-1",
    userId: "user-001",
    campaignId: null,
    platform,
    // null so the FB legacy-composite-id self-heal updateMany never fires —
    // keeps the ONLY updateMany call in the phantom test the promotion claim.
    platformUserId: null,
    username: "mypage",
    accessToken: "encrypted-placeholder",
    refreshToken: null,
    tokenExpiresAt: null,
    displayName: null,
    profilePictureUrl: null,
    followersCount: null,
    followsCount: null,
    mediaCount: null,
    biography: null,
    website: null,
    profileSyncedAt: null,
    fbPageId: null,
    fbPageName: null,
    pageAccessToken: null,
    browserCookies: null,
    cookieLinkedAt: null,
    cookieExpiresAt: null,
    autoWarmup: false,
    proxyUrl: null,
    fingerprintSeed: null,
    disconnectedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    provider: "POST_FOR_ME",
    providerAccountId: "sa_abc",
    ...overrides,
  } as ConnectedAccount;
}

/** One PFM feed item wrapped in the feed envelope the walker expects. */
function feedWith(item: Record<string, unknown>) {
  mockAxiosGet.mockResolvedValueOnce({
    data: { data: [item], meta: { cursor: null, has_more: false } },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  process.env = { ...ORIGINAL_ENV };
  process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
  process.env.NEXTAUTH_URL = "https://app.example.com";
  delete process.env.POST_FOR_ME_API_BASE;
  mockUpsert.mockResolvedValue({});
  mockUpdateMany.mockResolvedValue({ count: 1 });
  mockFindMany.mockResolvedValue([]); // no phantoms by default
  mockFindUnique.mockResolvedValue({ id: "existing-fb-dbid" }); // native row exists
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

describe("(a) FACEBOOK ordinary update path — sparse feed never clobbers", () => {
  it("metrics {} → update omits every counter and does NOT stamp viewsSyncedAt / reset viewsFrozen", async () => {
    feedWith({
      platform: "facebook",
      platform_post_id: "fb_native_1",
      posted_at: "2026-06-01T10:00:00Z",
      caption: "hello",
      media: [],
      metrics: {},
    });
    const { postForMeProvider } = await import("../post-for-me");

    const res = await postForMeProvider.syncPosts(makeAccount("FACEBOOK"), { force: true });

    expect(res).toEqual({ synced: 1, errors: 0 });
    const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(update.viewCount).toBeUndefined();
    expect(update.likeCount).toBeUndefined();
    expect(update.commentCount).toBeUndefined();
    expect(update.shareCount).toBeUndefined();
    expect(update.savedCount).toBeUndefined();
    expect(update.viewsSyncedAt).toBeUndefined();
    expect(update.viewsFrozen).toBeUndefined();
    // Non-metric fields still refresh.
    expect(update.mediaType).toBe("REEL");
  });

  it("metrics null → identical: no counters, no viewsSyncedAt, no viewsFrozen", async () => {
    feedWith({
      platform: "facebook",
      platform_post_id: "fb_native_2",
      posted_at: "2026-06-01T10:00:00Z",
      caption: "hi",
      media: [],
      metrics: null,
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount("FACEBOOK"), { force: true });

    const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(update.viewCount).toBeUndefined();
    expect(update.viewsSyncedAt).toBeUndefined();
    expect(update.viewsFrozen).toBeUndefined();
  });

  it("partial {comments:21} → only commentCount written; views/likes/shares + freshness untouched", async () => {
    feedWith({
      platform: "facebook",
      platform_post_id: "fb_native_3",
      posted_at: "2026-06-01T10:00:00Z",
      caption: "partial",
      media: [],
      metrics: { comments: 21 },
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount("FACEBOOK"), { force: true });

    const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(update.commentCount).toBe(21);
    expect(update.viewCount).toBeUndefined();
    expect(update.likeCount).toBeUndefined();
    expect(update.shareCount).toBeUndefined();
    // No view was written → no watermark move, no un-freeze.
    expect(update.viewsSyncedAt).toBeUndefined();
    expect(update.viewsFrozen).toBeUndefined();
  });

  it("real metrics DO write, and a positive view stamps viewsSyncedAt + un-freezes", async () => {
    feedWith({
      platform: "facebook",
      platform_post_id: "fb_native_4",
      posted_at: "2026-06-01T10:00:00Z",
      caption: "real",
      media: [],
      metrics: { video_views: 900, reactions_total: 12, comments: 3, shares: 2 },
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount("FACEBOOK"), { force: true });

    const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(update.viewCount).toBe(900);
    expect(update.likeCount).toBe(12);
    expect(update.commentCount).toBe(3);
    expect(update.shareCount).toBe(2);
    expect(update.viewsFrozen).toBe(false);
    expect(update.viewsSyncedAt).toBeInstanceOf(Date);
  });
});

describe("(a) FACEBOOK phantom-promotion path — sparse feed never clobbers", () => {
  it("promotes the phantom but the sparse claim omits counters + freshness/un-freeze", async () => {
    // No native row yet → phantom branch. A matching phantom exists.
    mockFindUnique.mockResolvedValue(null);
    mockFindMany.mockResolvedValue([
      {
        id: "phantom-dbid",
        caption: "shared reel caption",
        postedAt: new Date("2026-06-01T10:00:00Z"),
      },
    ]);
    feedWith({
      platform: "facebook",
      platform_post_id: "fb_native_promoted",
      posted_at: "2026-06-01T10:00:00Z",
      caption: "shared reel caption",
      media: [],
      metrics: {}, // sparse
    });
    const { postForMeProvider } = await import("../post-for-me");

    const res = await postForMeProvider.syncPosts(makeAccount("FACEBOOK"), { force: true });

    expect(res).toEqual({ synced: 1, errors: 0 });
    // platformUserId=null suppresses the legacy-heal updateMany, so the ONLY
    // updateMany call is the phantom-promotion claim.
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    const claim = mockUpdateMany.mock.calls[0][0] as {
      where: { id: string };
      data: Record<string, unknown>;
    };
    expect(claim.where.id).toBe("phantom-dbid");
    // Promotion still corrects the id…
    expect(claim.data.platformPostId).toBe("fb_native_promoted");
    // …but the sparse metrics never clobber and never stamp freshness.
    expect(claim.data.viewCount).toBeUndefined();
    expect(claim.data.likeCount).toBeUndefined();
    expect(claim.data.commentCount).toBeUndefined();
    expect(claim.data.shareCount).toBeUndefined();
    expect(claim.data.savedCount).toBeUndefined();
    expect(claim.data.viewsSyncedAt).toBeUndefined();
    expect(claim.data.viewsFrozen).toBeUndefined();
    // The plain upsert is skipped once the phantom claim wins.
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("phantom claim WITH real metrics writes them + stamps freshness/un-freeze", async () => {
    mockFindUnique.mockResolvedValue(null);
    mockFindMany.mockResolvedValue([
      {
        id: "phantom-dbid-2",
        caption: "another caption",
        postedAt: new Date("2026-06-01T10:00:00Z"),
      },
    ]);
    feedWith({
      platform: "facebook",
      platform_post_id: "fb_native_promoted_2",
      posted_at: "2026-06-01T10:00:00Z",
      caption: "another caption",
      media: [],
      metrics: { video_views: 4242, reactions_total: 9 },
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount("FACEBOOK"), { force: true });

    const claim = mockUpdateMany.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(claim.data.viewCount).toBe(4242);
    expect(claim.data.likeCount).toBe(9);
    expect(claim.data.viewsFrozen).toBe(false);
    expect(claim.data.viewsSyncedAt).toBeInstanceOf(Date);
  });
});

describe("(b) Instagram/TikTok/YouTube payloads are byte-identical (regression pin, NOT fixed this round)", () => {
  it("Instagram sparse metrics {} STILL write zeros + viewsFrozen:false + viewsSyncedAt", async () => {
    feedWith({
      platform: "instagram",
      platform_post_id: "ig_1",
      posted_at: "2026-06-01T10:00:00Z",
      caption: "ig",
      media: [{ thumbnail_url: "https://cdn/t.jpg" }],
      metrics: {},
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount("INSTAGRAM"), { force: true });

    const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
    // UNCHANGED behavior: zeros ARE written, watermark IS stamped, un-frozen.
    expect(update).toMatchObject({
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      shareCount: 0,
      savedCount: 0,
      viewsFrozen: false,
    });
    expect(update.viewsSyncedAt).toBeInstanceOf(Date);
  });

  it("Instagram real metrics write the full payload shape (all five counters + freshness)", async () => {
    feedWith({
      platform: "instagram",
      platform_post_id: "ig_2",
      posted_at: "2026-06-01T10:00:00Z",
      caption: "ig2",
      media: [{ thumbnail_url: "https://cdn/t.jpg" }],
      metrics: { views: 100, likes: 5, comments: 2, shares: 1, saved: 3 },
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount("INSTAGRAM"), { force: true });

    const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(update).toMatchObject({
      viewCount: 100,
      likeCount: 5,
      commentCount: 2,
      shareCount: 1,
      savedCount: 3,
      viewsFrozen: false,
    });
    expect(update.viewsSyncedAt).toBeInstanceOf(Date);
  });

  it("TikTok sparse metrics {} STILL write zeros + viewsFrozen:false + viewsSyncedAt", async () => {
    feedWith({
      platform: "tiktok",
      platform_post_id: "tt_1",
      posted_at: "2026-06-01T10:00:00Z",
      caption: "tt",
      media: [{ thumbnail_url: "https://cdn/t.jpg" }],
      metrics: {},
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount("TIKTOK"), { force: true });

    const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(update).toMatchObject({
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      shareCount: 0,
      savedCount: 0,
      viewsFrozen: false,
    });
    expect(update.viewsSyncedAt).toBeInstanceOf(Date);
  });

  it("YouTube sparse metrics {} STILL write zeros + viewsFrozen:false + viewsSyncedAt", async () => {
    feedWith({
      platform: "youtube",
      platform_post_id: "yt_1",
      posted_at: "2026-06-01T10:00:00Z",
      caption: "yt",
      media: [{ thumbnail_url: "https://cdn/t.jpg" }],
      metrics: {},
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount("YOUTUBE"), { force: true });

    const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(update).toMatchObject({
      viewCount: 0,
      likeCount: 0,
      commentCount: 0,
      shareCount: 0,
      savedCount: 0,
      viewsFrozen: false,
    });
    expect(update.viewsSyncedAt).toBeInstanceOf(Date);
  });

  it("YouTube real metrics write the unconditional payload verbatim (views/likes/comments/shares); savedCount is ALWAYS 0 — YouTubePostMetricsDto has no saved concept, even when a stray `saved` field is present on the feed item", async () => {
    feedWith({
      platform: "youtube",
      platform_post_id: "yt_2",
      posted_at: "2026-06-01T10:00:00Z",
      caption: "yt2",
      media: [{ thumbnail_url: "https://cdn/t.jpg" }],
      // `saved: 99` is a stray field YouTube's DTO doesn't define — must be
      // ignored (normalizeMetrics hardcodes savedCount: 0 for YOUTUBE, unlike
      // Instagram which reads `m.saved`).
      metrics: { views: 400, likes: 20, comments: 6, shares: 3, saved: 99 },
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount("YOUTUBE"), { force: true });

    const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
    expect(update).toMatchObject({
      viewCount: 400,
      likeCount: 20,
      commentCount: 6,
      shareCount: 3,
      savedCount: 0,
      viewsFrozen: false,
    });
    expect(update.viewsSyncedAt).toBeInstanceOf(Date);
  });
});
