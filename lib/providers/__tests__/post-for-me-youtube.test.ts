/**
 * YouTube-specific tests for the Post for Me provider.
 *
 * Covers the full PFM YouTube publish path:
 *   - publish() builds platform_configurations.youtube with the exact
 *     YoutubeConfigurationDto field names (title / privacy_status /
 *     made_for_kids) — verified against PFM OpenAPI (api.postforme.dev/docs).
 *   - Each privacy_status enum value (public / private / unlisted) is passed
 *     through verbatim — unlike TikTok, YouTube is NOT collapsed to 2 values.
 *   - made_for_kids is forwarded verbatim (no defaulting in the provider).
 *   - The top-level request body shape (caption / social_accounts / media /
 *     external_id) matches CreateSocialPostDto.
 *   - normalizeMetrics for YOUTUBE uses views/likes/comments/shares with
 *     savedCount fixed at 0 (YouTubePostMetricsDto has no `saved`).
 *   - supportsPlatform / platformSlug behavior for YOUTUBE.
 *   - publish() throws when options.youtube is missing.
 *   - PFM publish failure (success:false) surfaces as a thrown error.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";

const ORIGINAL_ENV = process.env;
const mockAxiosPost = vi.fn();
const mockAxiosGet = vi.fn();
const mockPlatformPostUpsert = vi.fn();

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
      // Phantom-promotion existing-native lookup (stale mock fix: syncPosts
      // calls findUnique per feed item; without it every item errored and
      // the three sync tests failed). null = no native row → plain upsert.
      findUnique: async () => null,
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
    id: "acc-yt-1",
    userId: "user-001",
    campaignId: null,
    platform: "YOUTUBE",
    platformUserId: "yt-channel-123",
    username: "mychannel",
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
    providerAccountId: "sa_yt_abc",
    ...overrides,
  } as ConnectedAccount;
}

/** Drives publish() to completion through one fake-timer poll cycle. */
async function publishYouTube(
  account: ConnectedAccount,
  youtube: {
    title: string;
    privacyStatus: "public" | "unlisted" | "private";
    categoryId: string;
    madeForKids: boolean;
  },
  opts: { caption?: string; videoUrl?: string } = {},
): Promise<string> {
  const { postForMeProvider } = await import("../post-for-me");
  vi.useFakeTimers();
  const promise = postForMeProvider.publish(account, {
    videoUrl: opts.videoUrl ?? "https://x/v.mp4",
    caption: opts.caption ?? "description text",
    youtube,
  });
  await vi.advanceTimersByTimeAsync(5_000);
  const result = await promise;
  vi.useRealTimers();
  return result.platformPostId;
}

describe("POST_FOR_ME provider — YouTube", () => {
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
    it("supports YOUTUBE", async () => {
      const { postForMeProvider } = await import("../post-for-me");
      expect(postForMeProvider.supportsPlatform("YOUTUBE")).toBe(true);
    });

    it("also supports INSTAGRAM and TIKTOK", async () => {
      const { postForMeProvider } = await import("../post-for-me");
      expect(postForMeProvider.supportsPlatform("INSTAGRAM")).toBe(true);
      expect(postForMeProvider.supportsPlatform("TIKTOK")).toBe(true);
    });
  });

  describe("publish — platform_configurations.youtube shape", () => {
    it("builds the youtube config under the `youtube` key with exact PFM field names", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_yt_1" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            { post_id: "sp_yt_1", success: true, platform_data: { id: "yt_vid_1" } },
          ],
        },
      });

      const id = await publishYouTube(makeAccount(), {
        title: "My Short Title",
        privacyStatus: "public",
        categoryId: "22",
        madeForKids: false,
      });

      expect(id).toBe("yt_vid_1");
      const body = mockAxiosPost.mock.calls[0][1] as {
        platform_configurations: {
          youtube: Record<string, unknown>;
        };
      };
      // EXACT field names — must match YoutubeConfigurationDto.
      expect(body.platform_configurations.youtube).toEqual({
        title: "My Short Title",
        privacy_status: "public",
        made_for_kids: false,
      });
    });

    it("does NOT send a category_id field (PFM YoutubeConfigurationDto has none)", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_yt_2" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            { post_id: "sp_yt_2", success: true, platform_data: { id: "yt_2" } },
          ],
        },
      });

      await publishYouTube(makeAccount(), {
        title: "T",
        privacyStatus: "unlisted",
        categoryId: "27",
        madeForKids: true,
      });

      const body = mockAxiosPost.mock.calls[0][1] as {
        platform_configurations: { youtube: Record<string, unknown> };
      };
      expect(body.platform_configurations.youtube).not.toHaveProperty(
        "category_id",
      );
      expect(body.platform_configurations.youtube).not.toHaveProperty(
        "categoryId",
      );
    });

    it.each(["public", "unlisted", "private"] as const)(
      "passes privacy_status=%s through verbatim (no TikTok-style collapse)",
      async (privacy) => {
        mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_p" } });
        mockAxiosGet.mockResolvedValueOnce({
          data: {
            data: [
              { post_id: "sp_p", success: true, platform_data: { id: "yt_p" } },
            ],
          },
        });

        await publishYouTube(makeAccount(), {
          title: "T",
          privacyStatus: privacy,
          categoryId: "22",
          madeForKids: false,
        });

        const body = mockAxiosPost.mock.calls[0][1] as {
          platform_configurations: { youtube: { privacy_status: string } };
        };
        expect(body.platform_configurations.youtube.privacy_status).toBe(
          privacy,
        );
      },
    );

    it.each([true, false])(
      "forwards made_for_kids=%s verbatim (provider never defaults it)",
      async (mfk) => {
        mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_mfk" } });
        mockAxiosGet.mockResolvedValueOnce({
          data: {
            data: [
              { post_id: "sp_mfk", success: true, platform_data: { id: "yt_mfk" } },
            ],
          },
        });

        await publishYouTube(makeAccount(), {
          title: "T",
          privacyStatus: "public",
          categoryId: "22",
          madeForKids: mfk,
        });

        const body = mockAxiosPost.mock.calls[0][1] as {
          platform_configurations: { youtube: { made_for_kids: boolean } };
        };
        expect(body.platform_configurations.youtube.made_for_kids).toBe(mfk);
      },
    );
  });

  describe("publish — top-level request body (CreateSocialPostDto)", () => {
    it("sends caption, social_accounts, media[].url and external_id", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_body" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            { post_id: "sp_body", success: true, platform_data: { id: "yt_body" } },
          ],
        },
      });

      await publishYouTube(
        makeAccount({ providerAccountId: "sa_yt_xyz" }),
        {
          title: "Title",
          privacyStatus: "public",
          categoryId: "22",
          madeForKids: false,
        },
        { caption: "the description", videoUrl: "https://cdn/clip.mp4" },
      );

      const [endpoint, body] = mockAxiosPost.mock.calls[0];
      expect(endpoint).toBe("https://api.postforme.dev/v1/social-posts");
      const b = body as {
        caption: string;
        social_accounts: string[];
        media: { url: string }[];
        external_id: string;
      };
      expect(b.caption).toBe("the description");
      expect(b.social_accounts).toEqual(["sa_yt_xyz"]);
      expect(b.media).toEqual([{ url: "https://cdn/clip.mp4" }]);
      expect(b.external_id).toBe("account-acc-yt-1");
    });


    it("uses a single-space fallback when YouTube has no description", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_yt_cap" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              post_id: "sp_yt_cap",
              success: true,
              platform_data: { id: "yt_cap" },
            },
          ],
        },
      });

      await publishYouTube(makeAccount(), {
        title: "Title #tag",
        privacyStatus: "public",
        categoryId: "22",
        madeForKids: false,
      }, { caption: "   ", videoUrl: "https://cdn/clip.mp4" });

      const body = mockAxiosPost.mock.calls[0][1] as { caption: string };
      expect(body.caption).toBe(" ");
    });

    it("uses the caller idempotency key as a stable external_id", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_body_stable" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              post_id: "sp_body_stable",
              success: true,
              platform_data: { id: "yt_body_stable" },
            },
          ],
        },
      });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const promise = postForMeProvider.publish(makeAccount(), {
        videoUrl: "https://cdn/clip.mp4",
        caption: "the description",
        idempotencyKey: "pt_123",
        youtube: {
          title: "Title",
          privacyStatus: "public",
          categoryId: "22",
          madeForKids: false,
        },
      });
      await vi.advanceTimersByTimeAsync(5_000);
      await promise;
      vi.useRealTimers();

      const body = mockAxiosPost.mock.calls[0][1] as { external_id: string };
      expect(body.external_id).toBe("post-target-pt_123");
    });

    it("returns the YouTube video id from platform_data.id", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_ret" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              post_id: "sp_ret",
              success: true,
              platform_data: { id: "dQw4w9WgXcQ" },
            },
          ],
        },
      });

      const id = await publishYouTube(makeAccount(), {
        title: "T",
        privacyStatus: "public",
        categoryId: "22",
        madeForKids: false,
      });
      expect(id).toBe("dQw4w9WgXcQ");
    });
  });

  describe("publish — failure handling", () => {
    it("throws when options.youtube is missing for a YOUTUBE account", async () => {
      const { postForMeProvider } = await import("../post-for-me");
      await expect(
        postForMeProvider.publish(makeAccount(), {
          videoUrl: "https://x/v.mp4",
          caption: "c",
        }),
      ).rejects.toThrow(/YouTube publish requires options\.youtube/);
    });

    it("throws when the account has no providerAccountId", async () => {
      const { postForMeProvider } = await import("../post-for-me");
      await expect(
        postForMeProvider.publish(makeAccount({ providerAccountId: null }), {
          videoUrl: "https://x/v.mp4",
          caption: "c",
          youtube: {
            title: "T",
            privacyStatus: "public",
            categoryId: "22",
            madeForKids: false,
          },
        }),
      ).rejects.toThrow(/has no providerAccountId/);
    });

    it("throws when PFM marks the YouTube result as failed (success:false)", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_yt_fail" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              post_id: "sp_yt_fail",
              success: false,
              error: "YouTube rejected the upload: quotaExceeded",
            },
          ],
        },
      });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();
      const promise = postForMeProvider.publish(makeAccount(), {
        videoUrl: "https://x/v.mp4",
        caption: "c",
        youtube: {
          title: "T",
          privacyStatus: "public",
          categoryId: "22",
          madeForKids: false,
        },
      });
      const rejection = expect(promise).rejects.toThrow(/quotaExceeded/);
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
          youtube: {
            title: "T",
            privacyStatus: "public",
            categoryId: "22",
            madeForKids: false,
          },
        }),
      ).rejects.toThrow(/no post ID/);
    });
  });

  describe("syncPosts — YouTube metric normalization", () => {
    it("normalizes YouTubePostMetricsDto (views/likes/comments/shares, no saved)", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "youtube",
              platform_post_id: "yt_sync_1",
              posted_at: "2026-05-18T10:00:00Z",
              caption: "my short",
              media: [{ url: "https://cdn/v.mp4", thumbnail_url: "https://cdn/t.jpg" }],
              metrics: {
                views: 99999,
                likes: 4321,
                comments: 210,
                dislikes: 7,
                shares: 88,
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
        };
      };
      expect(upsert.create).toMatchObject({
        viewCount: 99999,
        likeCount: 4321,
        commentCount: 210,
        shareCount: 88,
        savedCount: 0, // YouTubePostMetricsDto has no `saved`
        mediaType: "VIDEO", // YouTube → VIDEO (in the hash filter)
      });
    });

    it("defaults missing YouTube metrics to 0", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "youtube",
              platform_post_id: "yt_sparse",
              posted_at: "2026-05-18T10:00:00Z",
              media: [],
              metrics: { views: 10 }, // likes/comments/shares absent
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
        viewCount: 10,
        likeCount: 0,
        commentCount: 0,
        shareCount: 0,
        savedCount: 0,
      });
    });

    it("does NOT pick up TikTok-style *_count keys for a YouTube account", async () => {
      // Defensive: a malformed feed with TikTok-shaped metrics on a YouTube
      // row must not silently map — YouTube uses bare names only.
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "youtube",
              platform_post_id: "yt_wrongshape",
              posted_at: "2026-05-18T10:00:00Z",
              media: [],
              metrics: { view_count: 500, like_count: 50 },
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
      // YouTube path reads `views`/`likes` only — the *_count keys are ignored.
      expect(upsert.create.viewCount).toBe(0);
      expect(upsert.create.likeCount).toBe(0);
    });
  });
});
