/**
 * Sparse zero-guard tests for the PFM feed sync (lib/providers/post-for-me.ts).
 *
 * Facebook metrics USED to be written by TWO independent jobs: this PFM feed
 * sync AND the Apify facebook-metrics-refresh worker. The Apify integration has
 * since been deleted, so this feed sync is now the ONLY writer — but every
 * assertion below is about `buildPfmMetricsUpdate`, which survives unchanged,
 * so the file keeps its full coverage. `normalizeMetrics` zero-fills
 * absent fields for EVERY platform, so a SPARSE feed item must never clobber a
 * stored positive counter with 0. Owner decision (2026-07-17): "extend it" —
 * the guard that was FB-only now applies to Instagram/TikTok/YouTube too:
 * every counter is omitted (not written) when zero/absent, and viewsSyncedAt
 * stamps only on a positive view write, on ALL platforms. viewsFrozen
 * un-freezing stays gated to that same positive-view condition FOR FACEBOOK
 * ONLY (originally the real Apify dual-writer hazard; the gate is retained as
 * a safe no-op now that writer is gone — see buildPfmMetricsUpdate's
 * docstring); IG/TikTok/YouTube have no second writer of these columns for a
 * POST_FOR_ME-routed row, so their viewsFrozen reset stays the historical
 * UNCONDITIONAL `false` on every update, sparse or not — untouched by this
 * change. These tests drive the REAL syncPosts code path (both the ordinary
 * upsert-update and the phantom-promotion claim).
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
    // getSiteSettings' only query. The sync reads the SITE view-freeze window
    // when its caller supplies none, instead of silently falling through to
    // the hardcoded 14-day default (ticket dab2c1e3).
    siteSettings: {
      findUnique: async () => ({ id: "default", viewFreezeDays: 14 }),
    },
    postViewSnapshot: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "snap-mock" }),
    },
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

/**
 * Fixture timestamps are RELATIVE to now, never hardcoded.
 *
 * lib/providers/post-for-me.ts freezes a post once it is past its campaign's
 * view-counting window (default 14 days). A hardcoded `posted_at` therefore
 * drifts out of that window as wall-clock time passes and silently changes
 * which branch these tests exercise. `RECENT_MS` keeps every fixture two days
 * old — comfortably inside any window — so the assertions below stay about
 * what they are actually testing. Freeze behaviour has its own file:
 * lib/providers/__tests__/pfm-view-freeze.test.ts.
 */
const RECENT_MS = Date.now() - 2 * 24 * 60 * 60 * 1000;
/** ISO timestamp `offsetSeconds` from the shared recent base. */
function recentIso(offsetSeconds = 0): string {
  return new Date(RECENT_MS + offsetSeconds * 1000).toISOString();
}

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
      posted_at: recentIso(),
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
      posted_at: recentIso(),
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
      posted_at: recentIso(),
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
      posted_at: recentIso(),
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
        postedAt: new Date(RECENT_MS),
      },
    ]);
    feedWith({
      platform: "facebook",
      platform_post_id: "fb_native_promoted",
      posted_at: recentIso(),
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
        postedAt: new Date(RECENT_MS),
      },
    ]);
    feedWith({
      platform: "facebook",
      platform_post_id: "fb_native_promoted_2",
      posted_at: recentIso(),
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

/**
 * (b) Instagram/TikTok/YouTube — sparse zero-guard now extended (owner
 * decision 2026-07-17). PIN CHANGES vs PR #878 (each listed explicitly, per
 * the "never silently rewrite a pin" rail):
 *
 *   1. "sparse metrics {} STILL write zeros" (IG/TT/YT) → OLD expected
 *      viewCount/likeCount/commentCount/shareCount/savedCount all `0` +
 *      viewsSyncedAt a Date. NEW expected: all five counters `undefined`
 *      (omitted) + viewsSyncedAt `undefined`. viewsFrozen stays `false`
 *      either way (unconditional un-freeze is UNCHANGED for non-FB).
 *   2. YouTube "real metrics" pin → OLD expected savedCount: 0 (written,
 *      since normalizeMetrics hardcodes it to 0 for YouTube). NEW expected:
 *      savedCount `undefined` (omitted) — a hardcoded-0 incoming value is
 *      indistinguishable from a genuinely-absent one, so the same zero-guard
 *      that omits it for IG/TikTok now omits it for YouTube too. Views/
 *      likes/comments/shares (all positive) are unaffected — still written.
 */
describe("(b) Instagram/TikTok/YouTube — sparse zero-guard extended (owner decision 2026-07-17)", () => {
  describe("Instagram", () => {
    it("PIN CHANGE — sparse metrics {} → OLD: zeros written + viewsSyncedAt stamped. NEW: all counters + viewsSyncedAt omitted; viewsFrozen still false (unconditional, unchanged)", async () => {
      feedWith({
        platform: "instagram",
        platform_post_id: "ig_1",
        posted_at: recentIso(),
        caption: "ig",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: {},
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("INSTAGRAM"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update.viewCount).toBeUndefined();
      expect(update.likeCount).toBeUndefined();
      expect(update.commentCount).toBeUndefined();
      expect(update.shareCount).toBeUndefined();
      expect(update.savedCount).toBeUndefined();
      expect(update.viewsSyncedAt).toBeUndefined();
      // viewsFrozen: UNCHANGED — non-FB keeps the unconditional un-freeze
      // (no dual-writer hazard to gate against for a PFM-routed IG row).
      expect(update.viewsFrozen).toBe(false);
    });

    it("metrics: null → identical to {} (matches the FB precedent: null and zero-fields both fully omit)", async () => {
      feedWith({
        platform: "instagram",
        platform_post_id: "ig_null",
        posted_at: recentIso(),
        caption: "ig-null",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: null,
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("INSTAGRAM"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update.viewCount).toBeUndefined();
      expect(update.viewsSyncedAt).toBeUndefined();
      expect(update.viewsFrozen).toBe(false);
    });

    it("real metrics still write the full payload (all five counters + freshness) — positive values are never guarded", async () => {
      feedWith({
        platform: "instagram",
        platform_post_id: "ig_2",
        posted_at: recentIso(),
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

    it("DECREASE to a smaller positive view count still writes (this is a zero-guard, not a monotonic clamp)", async () => {
      feedWith({
        platform: "instagram",
        platform_post_id: "ig_decrease",
        posted_at: recentIso(),
        caption: "ig-decrease",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        // A tiny positive number — if the guard were a "never decrease"
        // clamp instead of a zero-guard, this would wrongly be blocked.
        metrics: { views: 3, likes: 1, comments: 0, shares: 0, saved: 0 },
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("INSTAGRAM"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update.viewCount).toBe(3);
      expect(update.likeCount).toBe(1);
      expect(update.viewsSyncedAt).toBeInstanceOf(Date);
      // The genuinely-zero counters are still omitted, not zero-written.
      expect(update.commentCount).toBeUndefined();
      expect(update.shareCount).toBeUndefined();
      expect(update.savedCount).toBeUndefined();
    });

    it("partial {comments: 21} (views absent) → only commentCount written; viewsSyncedAt stays omitted (freshness gates on a POSITIVE VIEW write, not any counter)", async () => {
      feedWith({
        platform: "instagram",
        platform_post_id: "ig_partial",
        posted_at: recentIso(),
        caption: "ig-partial",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: { comments: 21 },
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("INSTAGRAM"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update.commentCount).toBe(21);
      expect(update.viewCount).toBeUndefined();
      expect(update.viewsSyncedAt).toBeUndefined();
      expect(update.viewsFrozen).toBe(false);
    });

    it("TRUE cross-account negative — a same-caption phantom owned only by another account is never promoted/written by this account's sync (mirrors #878's FB pattern)", async () => {
      // acc-A syncs; a phantom with the IDENTICAL caption/time exists but
      // belongs ONLY to acc-B. The ripplePhantoms query is scoped by
      // connectedAccountId, so acc-B's phantom must never even enter acc-A's
      // candidate pool — simulate that real DB filtering behavior instead of
      // an unconditional stub, so a regression that drops the scoping filter
      // would actually fail this test.
      const allPhantoms = [
        {
          id: "phantom-acc-A",
          connectedAccountId: "acc-A",
          caption: "shared reel caption",
          postedAt: new Date(RECENT_MS),
        },
        {
          id: "phantom-acc-B",
          connectedAccountId: "acc-B",
          caption: "shared reel caption",
          postedAt: new Date(RECENT_MS),
        },
      ];
      mockFindMany.mockImplementation(
        async (args: { where: { connectedAccountId: string } }) =>
          allPhantoms
            .filter((p) => p.connectedAccountId === args.where.connectedAccountId)
            .map(({ connectedAccountId: _omit, ...rest }) => rest),
      );
      mockFindUnique.mockResolvedValue(null); // no native row yet → phantom branch
      feedWith({
        platform: "instagram",
        platform_post_id: "ig_native_promoted",
        posted_at: recentIso(),
        caption: "shared reel caption",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: { views: 50 },
      });
      const { postForMeProvider } = await import("../post-for-me");

      const res = await postForMeProvider.syncPosts(
        makeAccount("INSTAGRAM", { id: "acc-A" }),
        { force: true },
      );

      expect(res).toEqual({ synced: 1, errors: 0 });
      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ connectedAccountId: "acc-A" }),
        }),
      );
      expect(mockUpdateMany).toHaveBeenCalledTimes(1);
      const claim = mockUpdateMany.mock.calls[0][0] as { where: { id: string } };
      // Only acc-A's own phantom is ever eligible — acc-B's row is
      // structurally excluded before promotion is even attempted.
      expect(claim.where.id).toBe("phantom-acc-A");
    });
  });

  describe("TikTok", () => {
    it("PIN CHANGE — sparse metrics {} → OLD: zeros written + viewsSyncedAt stamped. NEW: all counters + viewsSyncedAt omitted; viewsFrozen still false (unconditional, unchanged)", async () => {
      feedWith({
        platform: "tiktok",
        platform_post_id: "tt_1",
        posted_at: recentIso(),
        caption: "tt",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: {},
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("TIKTOK"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update.viewCount).toBeUndefined();
      expect(update.likeCount).toBeUndefined();
      expect(update.commentCount).toBeUndefined();
      expect(update.shareCount).toBeUndefined();
      expect(update.savedCount).toBeUndefined();
      expect(update.viewsSyncedAt).toBeUndefined();
      expect(update.viewsFrozen).toBe(false);
    });

    it("null/zero stored + zero incoming matches the FB precedent — a row that never had a positive value still just omits on a zero refresh", async () => {
      feedWith({
        platform: "tiktok",
        platform_post_id: "tt_zero",
        posted_at: recentIso(),
        caption: "tt-zero",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: { view_count: 0, like_count: 0, comment_count: 0, share_count: 0 },
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("TIKTOK"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update.viewCount).toBeUndefined();
      expect(update.viewsSyncedAt).toBeUndefined();
      expect(update.viewsFrozen).toBe(false);
    });

    it("real metrics still write the full payload (consumer *_count shape)", async () => {
      feedWith({
        platform: "tiktok",
        platform_post_id: "tt_2",
        posted_at: recentIso(),
        caption: "tt2",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: { view_count: 5000, like_count: 50, comment_count: 2, share_count: 1 },
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("TIKTOK"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update).toMatchObject({
        viewCount: 5000,
        likeCount: 50,
        commentCount: 2,
        shareCount: 1,
        viewsFrozen: false,
      });
      expect(update.viewsSyncedAt).toBeInstanceOf(Date);
    });

    it("DECREASE to a smaller positive view count still writes", async () => {
      feedWith({
        platform: "tiktok",
        platform_post_id: "tt_decrease",
        posted_at: recentIso(),
        caption: "tt-decrease",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: { view_count: 7, like_count: 0 },
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("TIKTOK"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update.viewCount).toBe(7);
      expect(update.viewsSyncedAt).toBeInstanceOf(Date);
      expect(update.likeCount).toBeUndefined();
    });

    it("partial (only comments positive, views absent) → viewsSyncedAt stays omitted; viewsFrozen still unconditionally false", async () => {
      feedWith({
        platform: "tiktok",
        platform_post_id: "tt_partial",
        posted_at: recentIso(),
        caption: "tt-partial",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: { comment_count: 9 },
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("TIKTOK"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update.commentCount).toBe(9);
      expect(update.viewCount).toBeUndefined();
      expect(update.viewsSyncedAt).toBeUndefined();
      expect(update.viewsFrozen).toBe(false);
    });
  });

  describe("YouTube", () => {
    it("PIN CHANGE — sparse metrics {} → OLD: zeros written + viewsSyncedAt stamped. NEW: all counters + viewsSyncedAt omitted; viewsFrozen still false (unconditional, unchanged)", async () => {
      feedWith({
        platform: "youtube",
        platform_post_id: "yt_1",
        posted_at: recentIso(),
        caption: "yt",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: {},
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("YOUTUBE"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update.viewCount).toBeUndefined();
      expect(update.likeCount).toBeUndefined();
      expect(update.commentCount).toBeUndefined();
      expect(update.shareCount).toBeUndefined();
      expect(update.savedCount).toBeUndefined();
      expect(update.viewsSyncedAt).toBeUndefined();
      expect(update.viewsFrozen).toBe(false);
    });

    it("PIN CHANGE — real metrics: OLD expected savedCount: 0 (written, since YouTube's DTO has no saved concept so normalizeMetrics hardcodes it). NEW expected savedCount: undefined (omitted) — the zero-guard cannot distinguish a hardcoded-0 from an absent field, by design. views/likes/comments/shares (all positive) are unaffected.", async () => {
        feedWith({
          platform: "youtube",
          platform_post_id: "yt_2",
          posted_at: recentIso(),
          caption: "yt2",
          media: [{ thumbnail_url: "https://cdn/t.jpg" }],
          // `saved: 99` is a stray field YouTube's DTO doesn't define — still
          // ignored (normalizeMetrics hardcodes savedCount: 0 for YOUTUBE).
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
          viewsFrozen: false,
        });
        expect(update.savedCount).toBeUndefined();
        expect(update.viewsSyncedAt).toBeInstanceOf(Date);
      },
    );

    it("DECREASE to a smaller positive view count still writes", async () => {
      feedWith({
        platform: "youtube",
        platform_post_id: "yt_decrease",
        posted_at: recentIso(),
        caption: "yt-decrease",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: { views: 12, likes: 0, comments: 0, shares: 0 },
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("YOUTUBE"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update.viewCount).toBe(12);
      expect(update.viewsSyncedAt).toBeInstanceOf(Date);
      expect(update.likeCount).toBeUndefined();
      expect(update.commentCount).toBeUndefined();
      expect(update.shareCount).toBeUndefined();
    });

    it("partial (only shares positive, views absent) → viewsSyncedAt stays omitted; viewsFrozen still unconditionally false", async () => {
      feedWith({
        platform: "youtube",
        platform_post_id: "yt_partial",
        posted_at: recentIso(),
        caption: "yt-partial",
        media: [{ thumbnail_url: "https://cdn/t.jpg" }],
        metrics: { shares: 4 },
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount("YOUTUBE"), { force: true });

      const update = mockUpsert.mock.calls[0][0].update as Record<string, unknown>;
      expect(update.shareCount).toBe(4);
      expect(update.viewCount).toBeUndefined();
      expect(update.viewsSyncedAt).toBeUndefined();
      expect(update.viewsFrozen).toBe(false);
    });
  });
});

/**
 * The CREATE branch of the same upsert. The update branch has been guarded for
 * a while; CREATE stamped `viewsSyncedAt` unconditionally, so a metric-less
 * feed item minted a row reading `viewCount = 0` AND "synced just now".
 *
 * `viewCount` cannot avoid 0 — the column is `Int @default(0)` with no null
 * state. What must NOT happen is the row also claiming freshness: that is what
 * lets a fabricated zero price a payout with no visible symptom, on Facebook
 * above all (this feed sync is its ONLY metrics source since #1381 deleted the
 * Apify job).
 */
describe("(d) CREATE branch — a metric-less item must not claim freshness", () => {
  beforeEach(() => {
    // No native row yet, so the upsert's CREATE branch is the live path.
    mockFindUnique.mockResolvedValue(null);
  });

  it.each([
    ["FACEBOOK", "facebook", "REEL"],
    ["INSTAGRAM", "instagram", "REEL"],
    ["TIKTOK", "tiktok", "VIDEO"],
    ["YOUTUBE", "youtube", "VIDEO"],
  ] as const)(
    "%s: metrics {} → create writes viewCount 0 but leaves viewsSyncedAt UNSET",
    async (platform, slug, mediaType) => {
      feedWith({
        platform: slug,
        platform_post_id: `${slug}_new_1`,
        posted_at: recentIso(),
        caption: "no metrics at all",
        media: [],
        metrics: {},
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount(platform), { force: true });

      const create = mockUpsert.mock.calls[0][0].create as Record<string, unknown>;
      expect(create.mediaType).toBe(mediaType);
      expect(create.viewCount).toBe(0);
      // THE ASSERTION THIS FILE EXISTS FOR: absence stays visible.
      expect(create.viewsSyncedAt).toBeUndefined();
    },
  );

  it("FACEBOOK: likes-only item → still no freshness stamp (views never arrived)", async () => {
    feedWith({
      platform: "facebook",
      platform_post_id: "fb_new_2",
      posted_at: recentIso(),
      caption: "reactions but no views",
      media: [],
      metrics: { reactions_total: 12, comments: 3 },
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount("FACEBOOK"), { force: true });

    const create = mockUpsert.mock.calls[0][0].create as Record<string, unknown>;
    expect(create.likeCount).toBe(12);
    expect(create.commentCount).toBe(3);
    expect(create.viewCount).toBe(0);
    expect(create.viewsSyncedAt).toBeUndefined();
  });

  it("FACEBOOK: a REAL view count still stamps the watermark", async () => {
    feedWith({
      platform: "facebook",
      platform_post_id: "fb_new_3",
      posted_at: recentIso(),
      caption: "real views",
      media: [],
      metrics: { video_views: 4321, reactions_total: 7 },
    });
    const { postForMeProvider } = await import("../post-for-me");

    await postForMeProvider.syncPosts(makeAccount("FACEBOOK"), { force: true });

    const create = mockUpsert.mock.calls[0][0].create as Record<string, unknown>;
    expect(create.viewCount).toBe(4321);
    expect(create.viewsSyncedAt).toBeInstanceOf(Date);
  });
});
