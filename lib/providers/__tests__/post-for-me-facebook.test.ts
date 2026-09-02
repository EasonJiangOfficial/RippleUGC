/**
 * Facebook-specific tests for the Post for Me provider (Phase 1 — PFM is
 * the ONLY Facebook path; FACEBOOK_DIRECT is explicitly Phase 2).
 *
 * Covers the full PFM Facebook publish path:
 *   - platformSlug maps FACEBOOK → "facebook" (verified against PFM OpenAPI
 *     CreateSocialAccountDto.platform enum, api.postforme.dev/docs,
 *     2026-06-09).
 *   - publish() builds platform_configurations.facebook with the exact
 *     FacebookConfigurationDto field names (caption / placement: "reels") —
 *     verified against the same OpenAPI spec.
 *   - Facebook needs NO per-post options (like Instagram, unlike
 *     TikTok/YouTube) — publish succeeds without options.facebook/tiktok/
 *     youtube and never leaks another platform's config block.
 *   - The top-level request body shape (caption / social_accounts / media /
 *     external_id) matches CreateSocialPostDto.
 *   - normalizeMetrics for FACEBOOK maps FacebookPostMetricsDto keys
 *     (video_views/media_views → viewCount, reactions_total/reactions_like
 *     → likeCount, comments, shares) with savedCount fixed at 0 (FB exposes
 *     no "saved").
 *   - syncPosts persists FB rows with mediaType "REEL" so they pass the
 *     matching pipeline's VIDEO_TYPES hash filter (no double-counted views).
 *   - buildAuthRedirectUrl sends platform: "facebook" to PFM's auth-url
 *     endpoint.
 *   - Provider routing: POST_FOR_ME supports FACEBOOK; there is NO direct
 *     provider for FACEBOOK (resolveDirectProviderFor throws — Phase 2).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosPost = vi.fn();
const mockAxiosGet = vi.fn();
const mockPlatformPostUpsert = vi.fn();
const mockPlatformPostUpdateMany = vi.fn();

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      post: (...args: unknown[]) => mockAxiosPost(...args),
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
      upsert: (...args: unknown[]) => mockPlatformPostUpsert(...args),
      // syncPosts builds the incremental-sync known-ids set + the Ripple
      // phantom list from this query. Default to empty (= first-ever sync,
      // no cutoff fires, no phantoms to promote).
      findMany: async () => [],
      // Phantom-promotion existing-native lookup — null means "no native
      // row yet", so the loop falls through to the plain upsert.
      findUnique: async () => null,
      // Legacy-composite-id self-heal (item 1 — FB id normalization): a
      // rename claim on the pre-existing composite-form row, if any.
      // Default resolves as "no legacy row found" (count: 0).
      updateMany: (...args: unknown[]) => mockPlatformPostUpdateMany(...args),
    },
    // loadCampaignPaySnapshot (audit P0-1) — no campaign in these fixtures.
    connectedAccount: {
      findUnique: async () => ({ campaign: null }),
    },
  },
}));

// publish() fires `meterPostForMePublish()` fire-and-forget (by design — it's
// capacity metering, never awaited on the hot path). Unmocked, that reaches a
// REAL `getPublisher()` ioredis client (lib/redis-pubsub.ts) with no closing
// hook anywhere in this suite — a real, unmocked, never-closed connection
// that outlives every test in this file. In an environment with no reachable
// Redis (CI has none), ioredis's own reconnect-retry logging fires
// indefinitely on that dangling client, long after this test file — and
// often the whole vitest worker — has moved on, producing exactly the
// `EnvironmentTeardownError: ... "onUserConsoleLog" was pending` class of
// unhandled error. Mock it so no real Redis connection is ever attempted.
vi.mock("@/lib/capacity/instrument", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/capacity/instrument")
  >("@/lib/capacity/instrument");
  return { ...actual, meterPostForMePublish: vi.fn() };
});

function makeAccount(
  overrides: Partial<ConnectedAccount> = {},
): ConnectedAccount {
  return {
    id: "acc-fb-1",
    userId: "user-001",
    campaignId: null,
    platform: "FACEBOOK",
    platformUserId: "fb-page-123",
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
    providerAccountId: "sa_fb_abc",
    ...overrides,
  } as ConnectedAccount;
}

/** Drives publish() to completion through one fake-timer poll cycle. */
async function publishFacebook(
  account: ConnectedAccount,
  opts: { caption?: string; videoUrl?: string } = {},
): Promise<string> {
  const { postForMeProvider } = await import("../post-for-me");
  vi.useFakeTimers();
  const promise = postForMeProvider.publish(account, {
    videoUrl: opts.videoUrl ?? "https://x/v.mp4",
    caption: opts.caption ?? "fb caption #reels",
  });
  await vi.advanceTimersByTimeAsync(5_000);
  const result = await promise;
  vi.useRealTimers();
  return result.platformPostId;
}

describe("POST_FOR_ME provider — Facebook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.env = { ...ORIGINAL_ENV };
    process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
    process.env.NEXTAUTH_URL = "https://app.example.com";
    delete process.env.POST_FOR_ME_API_BASE;
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  describe("supportsPlatform", () => {
    it("supports FACEBOOK", async () => {
      const { postForMeProvider } = await import("../post-for-me");
      expect(postForMeProvider.supportsPlatform("FACEBOOK")).toBe(true);
    });

    it("still supports the original three platforms", async () => {
      const { postForMeProvider } = await import("../post-for-me");
      expect(postForMeProvider.supportsPlatform("INSTAGRAM")).toBe(true);
      expect(postForMeProvider.supportsPlatform("TIKTOK")).toBe(true);
      expect(postForMeProvider.supportsPlatform("YOUTUBE")).toBe(true);
    });
  });

  describe("buildAuthRedirectUrl — platform slug", () => {
    it('sends platform: "facebook" to PFM /v1/social-accounts/auth-url', async () => {
      mockAxiosPost.mockResolvedValueOnce({
        data: {
          url: "https://app.postforme.dev/auth/xyz",
          platform: "facebook",
        },
      });
      const { postForMeProvider } = await import("../post-for-me");

      const url = await postForMeProvider.buildAuthRedirectUrl({
        userId: "user-001",
        platform: "FACEBOOK",
        campaignId: null,
        returnUrl: "/accounts",
      });

      expect(url).toBe("https://app.postforme.dev/auth/xyz");
      const [endpoint, body] = mockAxiosPost.mock.calls[0];
      expect(endpoint).toBe(
        "https://api.postforme.dev/v1/social-accounts/auth-url",
      );
      const b = body as {
        platform: string;
        external_id: string;
        permissions: string[];
      };
      // EXACT slug — must match PFM's CreateSocialAccountDto.platform enum.
      expect(b.platform).toBe("facebook");
      expect(b.external_id).toBe("user-001");
      // feeds permission required for metrics sync.
      expect(b.permissions).toEqual(["posts", "feeds"]);
    });

    // Only Instagram's PFM provider-data object has a required field
    // (connection_type — see lib/providers/pfm-instagram-connection.ts).
    // Facebook's provider data exposes only an optional
    // `permission_overrides`, which we have no reason to override, so no
    // platform_data should ever be sent for FACEBOOK.
    it("sends NO platform_data key at all", async () => {
      mockAxiosPost.mockResolvedValueOnce({
        data: { url: "https://app.postforme.dev/auth/xyz" },
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.buildAuthRedirectUrl({
        userId: "user-001",
        platform: "FACEBOOK",
        campaignId: null,
        returnUrl: "/accounts",
      });

      const body = mockAxiosPost.mock.calls[0][1] as Record<string, unknown>;
      expect(body).not.toHaveProperty("platform_data");
    });
  });

  describe("publish — platform_configurations.facebook shape", () => {
    it("builds the facebook config with exact PFM field names (caption + placement: reels)", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_fb_1" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              post_id: "sp_fb_1",
              success: true,
              platform_data: { id: "fb_vid_1" },
            },
          ],
        },
      });

      const id = await publishFacebook(makeAccount(), {
        caption: "my reel caption",
      });

      expect(id).toBe("fb_vid_1");
      const body = mockAxiosPost.mock.calls[0][1] as {
        platform_configurations: { facebook: Record<string, unknown> };
      };
      // EXACT field names — must match FacebookConfigurationDto
      // (placement enum: "reels" | "stories" | "timeline").
      expect(body.platform_configurations.facebook).toEqual({
        caption: "my reel caption",
        placement: "reels",
      });
    });

    it("requires NO per-post options (unlike TikTok/YouTube) and leaks no other platform config", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_fb_2" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              post_id: "sp_fb_2",
              success: true,
              platform_data: { id: "fb_2" },
            },
          ],
        },
      });

      // No options.facebook / options.tiktok / options.youtube — must not throw.
      await publishFacebook(makeAccount());

      const body = mockAxiosPost.mock.calls[0][1] as {
        platform_configurations: Record<string, unknown>;
      };
      expect(Object.keys(body.platform_configurations)).toEqual(["facebook"]);
      expect(body.platform_configurations).not.toHaveProperty("instagram");
      expect(body.platform_configurations).not.toHaveProperty("tiktok");
      expect(body.platform_configurations).not.toHaveProperty("youtube");
    });
  });

  describe("publish — top-level request body (CreateSocialPostDto)", () => {
    it("sends caption, social_accounts, media[].url and external_id", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_body" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              post_id: "sp_body",
              success: true,
              platform_data: { id: "fb_body" },
            },
          ],
        },
      });

      await publishFacebook(makeAccount({ providerAccountId: "sa_fb_xyz" }), {
        caption: "the caption",
        videoUrl: "https://cdn/clip.mp4",
      });

      const [endpoint, body] = mockAxiosPost.mock.calls[0];
      expect(endpoint).toBe("https://api.postforme.dev/v1/social-posts");
      const b = body as {
        caption: string;
        social_accounts: string[];
        media: { url: string }[];
        external_id: string;
      };
      expect(b.caption).toBe("the caption");
      expect(b.social_accounts).toEqual(["sa_fb_xyz"]);
      expect(b.media).toEqual([{ url: "https://cdn/clip.mp4" }]);
      expect(b.external_id).toBe("account-acc-fb-1");
    });

    it("uses the caller idempotency key as a stable external_id", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_stable" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              post_id: "sp_stable",
              success: true,
              platform_data: { id: "fb_stable" },
            },
          ],
        },
      });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const promise = postForMeProvider.publish(makeAccount(), {
        videoUrl: "https://cdn/clip.mp4",
        caption: "c",
        idempotencyKey: "pt_fb_123",
      });
      await vi.advanceTimersByTimeAsync(5_000);
      await promise;
      vi.useRealTimers();

      const body = mockAxiosPost.mock.calls[0][1] as { external_id: string };
      expect(body.external_id).toBe("post-target-pt_fb_123");
    });
  });

  describe("publish — failure handling", () => {
    it("throws when the account has no providerAccountId", async () => {
      const { postForMeProvider } = await import("../post-for-me");
      await expect(
        postForMeProvider.publish(makeAccount({ providerAccountId: null }), {
          videoUrl: "https://x/v.mp4",
          caption: "c",
        }),
      ).rejects.toThrow(/has no providerAccountId/);
    });

    it("throws when PFM marks the Facebook result as failed (success:false)", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_fb_fail" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              post_id: "sp_fb_fail",
              success: false,
              error: "Facebook rejected the upload: rate limit (30 Reels/24h)",
            },
          ],
        },
      });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();
      const promise = postForMeProvider.publish(makeAccount(), {
        videoUrl: "https://x/v.mp4",
        caption: "c",
      });
      const rejection = expect(promise).rejects.toThrow(/rate limit/);
      await vi.advanceTimersByTimeAsync(5_000);
      await rejection;
      vi.useRealTimers();
    });

    it("throws when PFM returns no post id", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: {} });
      const { postForMeProvider } = await import("../post-for-me");
      await expect(
        postForMeProvider.publish(makeAccount(), {
          videoUrl: "https://x/v.mp4",
          caption: "c",
        }),
      ).rejects.toThrow(/no post ID/);
    });
  });

  describe("syncPosts — Facebook metric normalization + mediaType", () => {
    it("normalizes FacebookPostMetricsDto (video_views/reactions_total/comments/shares, no saved) and stores mediaType REEL", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "facebook",
              platform_post_id: "fb_sync_1",
              posted_at: "2026-06-01T10:00:00Z",
              caption: "my fb reel",
              media: [
                {
                  url: "https://cdn/v.mp4",
                  thumbnail_url: "https://cdn/t.jpg",
                },
              ],
              metrics: {
                video_views: 12345,
                media_views: 99,
                reactions_total: 678,
                reactions_like: 600,
                comments: 42,
                shares: 7,
                reach: 50000, // extra DTO keys must be ignored
              },
            },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      const result = await postForMeProvider.syncPosts(makeAccount());

      expect(result).toEqual({ synced: 1, errors: 0 });
      const upsert = mockPlatformPostUpsert.mock.calls[0][0] as {
        create: {
          viewCount: number;
          likeCount: number;
          commentCount: number;
          shareCount: number;
          savedCount: number;
          mediaType: string;
          platform: string;
        };
      };
      expect(upsert.create).toMatchObject({
        platform: "FACEBOOK",
        viewCount: 12345, // video_views preferred over media_views
        likeCount: 678, // reactions_total preferred over reactions_like
        commentCount: 42,
        shareCount: 7,
        savedCount: 0, // FacebookPostMetricsDto has no `saved`
        // REEL → passes the hash filter (VIDEO_TYPES) so FB posts group
        // into UnifiedVideos instead of double-counting.
        mediaType: "REEL",
      });
    });

    it("falls back to media_views / reactions_like when the primary keys are absent", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "facebook",
              platform_post_id: "fb_fallback",
              posted_at: "2026-06-01T10:00:00Z",
              media: [],
              metrics: {
                media_views: 555,
                reactions_like: 44,
              },
            },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount());

      const upsert = mockPlatformPostUpsert.mock.calls[0][0] as {
        create: { viewCount: number; likeCount: number };
      };
      expect(upsert.create.viewCount).toBe(555);
      expect(upsert.create.likeCount).toBe(44);
    });

    it("defaults missing Facebook metrics to 0", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "facebook",
              platform_post_id: "fb_sparse",
              posted_at: "2026-06-01T10:00:00Z",
              media: [],
              metrics: {},
            },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount());

      const upsert = mockPlatformPostUpsert.mock.calls[0][0] as {
        create: {
          viewCount: number;
          likeCount: number;
          commentCount: number;
          shareCount: number;
          savedCount: number;
        };
      };
      expect(upsert.create).toMatchObject({
        viewCount: 0,
        likeCount: 0,
        commentCount: 0,
        shareCount: 0,
        savedCount: 0,
      });
    });

    it("does NOT pick up IG-style `views`/`likes` keys for a Facebook account", async () => {
      // Defensive: a malformed feed with IG-shaped metrics on an FB row must
      // not silently map — Facebook uses the FacebookPostMetricsDto keys only.
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "facebook",
              platform_post_id: "fb_wrongshape",
              posted_at: "2026-06-01T10:00:00Z",
              media: [],
              metrics: { views: 500, likes: 50, saved: 3 },
            },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount());

      const upsert = mockPlatformPostUpsert.mock.calls[0][0] as {
        create: { viewCount: number; likeCount: number; savedCount: number };
      };
      expect(upsert.create.viewCount).toBe(0);
      expect(upsert.create.likeCount).toBe(0);
      expect(upsert.create.savedCount).toBe(0);
    });
  });

  describe("syncPosts — Facebook PlatformPost id normalization (item 1)", () => {
    it("normalizes a composite <pageId>_<postId> feed id to the bare canonical id on write", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "facebook",
              // fb-page-123 (the mock account's platformUserId) + native id.
              platform_post_id: "fb-page-123_fb_native_1",
              posted_at: "2026-06-01T10:00:00Z",
              caption: "composite-id post",
              media: [],
              metrics: {},
            },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
      mockPlatformPostUpdateMany.mockResolvedValue({ count: 0 });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      const result = await postForMeProvider.syncPosts(makeAccount());

      expect(result).toEqual({ synced: 1, errors: 0 });
      const upsert = mockPlatformPostUpsert.mock.calls[0][0] as {
        where: {
          connectedAccountId_platformPostId: { platformPostId: string };
        };
        create: { platformPostId: string };
      };
      // Canonical (bare) id everywhere — never the composite feed value.
      expect(upsert.create.platformPostId).toBe("fb_native_1");
      expect(
        upsert.where.connectedAccountId_platformPostId.platformPostId,
      ).toBe("fb_native_1");
    });

    it("leaves an already-bare feed id unchanged on write", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "facebook",
              platform_post_id: "fb_bare_native",
              posted_at: "2026-06-01T10:00:00Z",
              caption: "bare-id post",
              media: [],
              metrics: {},
            },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
      mockPlatformPostUpdateMany.mockResolvedValue({ count: 0 });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount());

      const upsert = mockPlatformPostUpsert.mock.calls[0][0] as {
        create: { platformPostId: string };
      };
      expect(upsert.create.platformPostId).toBe("fb_bare_native");
    });

    it("finds and heals a pre-existing legacy composite-form row instead of duplicating it", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "facebook",
              platform_post_id: "fb-page-123_fb_legacy_row",
              posted_at: "2026-06-01T10:00:00Z",
              caption: "legacy row healed",
              media: [],
              metrics: {},
            },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
      // A row already exists under the legacy composite id (written before
      // normalization landed) — the claim renames it to the canonical id.
      mockPlatformPostUpdateMany.mockResolvedValue({ count: 1 });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      const result = await postForMeProvider.syncPosts(makeAccount());

      expect(result).toEqual({ synced: 1, errors: 0 });
      // The rename claim targeted the LEGACY composite id and renamed it to
      // the canonical bare id — this is what makes a pre-existing row
      // "found" by the matcher rather than duplicated.
      expect(mockPlatformPostUpdateMany).toHaveBeenCalledWith({
        where: {
          connectedAccountId: "acc-fb-1",
          platformPostId: "fb-page-123_fb_legacy_row",
        },
        data: { platformPostId: "fb_legacy_row" },
      });
      // The subsequent upsert (which UPDATEs the now-renamed row rather than
      // creating a second one) targets the canonical id too.
      const upsert = mockPlatformPostUpsert.mock.calls[0][0] as {
        where: {
          connectedAccountId_platformPostId: { platformPostId: string };
        };
      };
      expect(
        upsert.where.connectedAccountId_platformPostId.platformPostId,
      ).toBe("fb_legacy_row");
    });
  });
});

describe("Provider routing — Facebook (Phase 1: PFM only)", () => {
  it("POST_FOR_ME is resolvable and supports FACEBOOK", async () => {
    const { getProvider } = await import("../registry");
    const provider = await getProvider("POST_FOR_ME");
    expect(provider.name).toBe("POST_FOR_ME");
    expect(provider.supportsPlatform("FACEBOOK")).toBe(true);
  });

  it("has NO direct provider for FACEBOOK — resolveDirectProviderFor throws (FACEBOOK_DIRECT is Phase 2)", async () => {
    const { resolveDirectProviderFor } = await import("../registry");
    expect(() => resolveDirectProviderFor("FACEBOOK")).toThrow(
      /No direct provider for platform FACEBOOK/,
    );
  });

  it("routes a non-reviewer FACEBOOK connection to POST_FOR_ME", async () => {
    const { resolveProviderForNewConnection } = await import("../registry");
    expect(
      resolveProviderForNewConnection({
        adminRole: null,
        email: "user@example.com",
        platform: "FACEBOOK",
      }),
    ).toBe("POST_FOR_ME");
    expect(
      resolveProviderForNewConnection({
        adminRole: "ADMIN",
        email: "admin@example.com",
        platform: "FACEBOOK",
      }),
    ).toBe("POST_FOR_ME");
  });
});
