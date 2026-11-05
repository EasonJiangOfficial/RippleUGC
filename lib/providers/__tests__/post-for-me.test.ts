/**
 * Tests for the Post for Me provider client.
 *
 * Covers:
 *   - buildAuthRedirectUrl: request shape + redirect_url_override opt-in
 *   - publish: TikTok privacy mapping, IG platform config, poll loop
 *   - syncPosts: feed pagination, platform-specific metric normalization
 *   - findRecentSocialAccount: lookup query + sort
 *   - disconnectSocialAccount: endpoint shape
 *   - Edge cases: missing API key, missing providerAccountId, axios errors,
 *     PFM 404 ("credentials not found"), poll timeout, poll failure
 *   - Stress: page-cap pagination guard, large feed item batches
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from "vitest";
import type { ConnectedAccount } from "@prisma/client";

/**
 * PFM's feed carries `posted_at` on every real item, and the sync now
 * REFUSES an item without one rather than reading it as "posted now"
 * (ticket d0615eb0). Fixtures below state a recent, in-window timestamp so
 * they keep exercising the branch they are about.
 */
const PFM_POSTED_AT = new Date(
  Date.now() - 2 * 24 * 60 * 60 * 1000,
).toISOString();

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
      // syncPosts now reads the account's existing platformPostIds to
      // power the 30d/already-synced incremental cutoff. Default to no
      // known posts (= first-ever sync) so the cutoff never fires and
      // every test below sees the legacy full-feed walk.
      findMany: async () => [],
      // Ripple-phantom de-dup: per feed item we check for an existing native
      // row, then (if none) try to promote a phantom. No native rows and no
      // phantoms here (findMany → []), so promotion never fires and every
      // item takes the normal upsert path.
      findUnique: async () => null,
      // Promotion claims a phantom via updateMany (DB-level 1:1 lock). Not
      // exercised here (no phantoms), but mocked so the path is safe.
      updateMany: async () => ({ count: 1 }),
    },
    // loadCampaignPaySnapshot (audit P0-1) reads the account's campaign at
    // sync time. No campaign here → null snapshot, falls back to campaign
    // rate downstream (the pre-audit behavior for accounts with no campaign).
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

function makeAccount(overrides: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "acc-001",
    userId: "user-001",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "ig-user-123",
    username: "alice",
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
    providerAccountId: "sa_abc123",
    ...overrides,
  } as ConnectedAccount;
}

describe("POST_FOR_ME provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.env = { ...ORIGINAL_ENV };
    process.env.POST_FOR_ME_API_KEY = "pfm_test_key";
    process.env.NEXTAUTH_URL = "https://app.example.com";
    delete process.env.POST_FOR_ME_USE_REDIRECT_OVERRIDE;
    delete process.env.POST_FOR_ME_API_BASE;
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  describe("buildAuthRedirectUrl", () => {
    it("posts to /v1/social-accounts/auth-url with platform + external_id + permissions", async () => {
      mockAxiosPost.mockResolvedValueOnce({
        data: { url: "https://app.postforme.dev/oauth/instagram?token=xyz", platform: "instagram" },
      });
      const { postForMeProvider } = await import("../post-for-me");

      const url = await postForMeProvider.buildAuthRedirectUrl({
        userId: "user-001",
        platform: "INSTAGRAM",
        campaignId: null,
        returnUrl: "/accounts",
      });

      expect(url).toBe("https://app.postforme.dev/oauth/instagram?token=xyz");
      const [endpoint, body, opts] = mockAxiosPost.mock.calls[0];
      expect(endpoint).toBe("https://api.postforme.dev/v1/social-accounts/auth-url");
      expect(body).toMatchObject({
        platform: "instagram",
        external_id: "user-001",
        permissions: ["posts", "feeds"],
      });
      expect((opts as { headers: Record<string, string> }).headers.Authorization).toBe(
        "Bearer pfm_test_key",
      );
    });

    it("does NOT send redirect_url_override by default (avoids PFM 400 in Quickstart mode)", async () => {
      mockAxiosPost.mockResolvedValueOnce({
        data: { url: "https://app.postforme.dev/oauth/x" },
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.buildAuthRedirectUrl({
        userId: "u",
        platform: "INSTAGRAM",
        campaignId: null,
        returnUrl: "/accounts",
      });

      const body = mockAxiosPost.mock.calls[0][1] as Record<string, unknown>;
      expect(body).not.toHaveProperty("redirect_url_override");
    });

    it("sends redirect_url_override when POST_FOR_ME_USE_REDIRECT_OVERRIDE=true", async () => {
      process.env.POST_FOR_ME_USE_REDIRECT_OVERRIDE = "true";
      mockAxiosPost.mockResolvedValueOnce({
        data: { url: "https://app.postforme.dev/oauth/x" },
      });
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.buildAuthRedirectUrl({
        userId: "u",
        platform: "TIKTOK",
        campaignId: "camp-1",
        returnUrl: "/campaigns/camp-1",
      });

      const body = mockAxiosPost.mock.calls[0][1] as Record<string, string>;
      expect(body.redirect_url_override).toContain(
        "https://app.example.com/api/oauth/post-for-me/callback",
      );
      expect(body.redirect_url_override).toContain("platform=TIKTOK");
      expect(body.redirect_url_override).toContain("uid=u");
      expect(body.redirect_url_override).toContain("campaignId=camp-1");
    });

    it("surfaces PFM 404 ('credentials not found') error body in thrown message", async () => {
      const axErr: Error & {
        isAxiosError: true;
        response: { status: number; data: { statusCode: number; message: string } };
        config: { url: string };
        toJSON: () => unknown;
        name: string;
      } = Object.assign(new Error("Request failed with status code 404"), {
        isAxiosError: true as const,
        response: {
          status: 404,
          data: { statusCode: 404, message: "Social provider app credentials not found" },
        },
        config: { url: "https://api.postforme.dev/v1/social-accounts/auth-url" },
        toJSON: () => ({}),
        name: "AxiosError",
      });
      mockAxiosPost.mockRejectedValueOnce(axErr);
      const { postForMeProvider } = await import("../post-for-me");

      await expect(
        postForMeProvider.buildAuthRedirectUrl({
          userId: "u",
          platform: "INSTAGRAM",
          campaignId: null,
          returnUrl: "/accounts",
        }),
      ).rejects.toThrow(/404.*credentials not found/);
    });

    it("throws clean error when POST_FOR_ME_API_KEY is missing", async () => {
      delete process.env.POST_FOR_ME_API_KEY;
      const { postForMeProvider } = await import("../post-for-me");
      await expect(
        postForMeProvider.buildAuthRedirectUrl({
          userId: "u",
          platform: "INSTAGRAM",
          campaignId: null,
          returnUrl: "/accounts",
        }),
      ).rejects.toThrow(/POST_FOR_ME_API_KEY is missing/);
    });

    it("throws when PFM returns no url field", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: {} });
      const { postForMeProvider } = await import("../post-for-me");
      await expect(
        postForMeProvider.buildAuthRedirectUrl({
          userId: "u",
          platform: "INSTAGRAM",
          campaignId: null,
          returnUrl: "/accounts",
        }),
      ).rejects.toThrow(/no auth URL/);
    });

    it("supports YOUTUBE platform (PFM YouTube enabled)", async () => {
      mockAxiosPost.mockResolvedValueOnce({
        data: { url: "https://app.postforme.dev/connect/yt" },
      });
      const { postForMeProvider } = await import("../post-for-me");
      const url = await postForMeProvider.buildAuthRedirectUrl({
        userId: "u",
        platform: "YOUTUBE",
        campaignId: null,
        returnUrl: "/accounts",
      });
      expect(url).toBe("https://app.postforme.dev/connect/yt");
    });

    // platform_data.instagram.connection_type pins which of PFM's two
    // Instagram OAuth methods is used (InstagramProviderData in PFM's
    // OpenAPI spec — the ONE required field across every platform's
    // provider-data object). Left unset, users get bounced between "Login
    // with Instagram" and "Login with Facebook" mid-OAuth — the production
    // bug this covers.
    describe("platform_data (Instagram connection_type pin)", () => {
      beforeEach(() => {
        delete process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE;
      });

      it("INSTAGRAM sends platform_data.instagram.connection_type = 'instagram' by default", async () => {
        mockAxiosPost.mockResolvedValueOnce({
          data: { url: "https://app.postforme.dev/oauth/ig" },
        });
        const { postForMeProvider } = await import("../post-for-me");

        await postForMeProvider.buildAuthRedirectUrl({
          userId: "u",
          platform: "INSTAGRAM",
          campaignId: null,
          returnUrl: "/accounts",
        });

        const body = mockAxiosPost.mock.calls[0][1] as {
          platform_data?: { instagram?: { connection_type?: string } };
        };
        expect(body.platform_data).toEqual({
          instagram: { connection_type: "instagram" },
        });
      });

      it("INSTAGRAM sends connection_type = 'facebook' when POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE=facebook", async () => {
        process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE = "facebook";
        mockAxiosPost.mockResolvedValueOnce({
          data: { url: "https://app.postforme.dev/oauth/ig" },
        });
        const { postForMeProvider } = await import("../post-for-me");

        await postForMeProvider.buildAuthRedirectUrl({
          userId: "u",
          platform: "INSTAGRAM",
          campaignId: null,
          returnUrl: "/accounts",
        });

        const body = mockAxiosPost.mock.calls[0][1] as {
          platform_data?: { instagram?: { connection_type?: string } };
        };
        expect(body.platform_data).toEqual({
          instagram: { connection_type: "facebook" },
        });
      });

      it("INSTAGRAM falls back to connection_type = 'instagram' for a garbage env value", async () => {
        process.env.POST_FOR_ME_INSTAGRAM_CONNECTION_TYPE = "nonsense";
        mockAxiosPost.mockResolvedValueOnce({
          data: { url: "https://app.postforme.dev/oauth/ig" },
        });
        const { postForMeProvider } = await import("../post-for-me");

        await postForMeProvider.buildAuthRedirectUrl({
          userId: "u",
          platform: "INSTAGRAM",
          campaignId: null,
          returnUrl: "/accounts",
        });

        const body = mockAxiosPost.mock.calls[0][1] as {
          platform_data?: { instagram?: { connection_type?: string } };
        };
        expect(body.platform_data).toEqual({
          instagram: { connection_type: "instagram" },
        });
      });

      it("TIKTOK sends NO platform_data key at all", async () => {
        mockAxiosPost.mockResolvedValueOnce({
          data: { url: "https://app.postforme.dev/oauth/tt" },
        });
        const { postForMeProvider } = await import("../post-for-me");

        await postForMeProvider.buildAuthRedirectUrl({
          userId: "u",
          platform: "TIKTOK",
          campaignId: null,
          returnUrl: "/accounts",
        });

        const body = mockAxiosPost.mock.calls[0][1] as Record<string, unknown>;
        expect(body).not.toHaveProperty("platform_data");
      });

      it("YOUTUBE sends NO platform_data key at all", async () => {
        mockAxiosPost.mockResolvedValueOnce({
          data: { url: "https://app.postforme.dev/oauth/yt" },
        });
        const { postForMeProvider } = await import("../post-for-me");

        await postForMeProvider.buildAuthRedirectUrl({
          userId: "u",
          platform: "YOUTUBE",
          campaignId: null,
          returnUrl: "/accounts",
        });

        const body = mockAxiosPost.mock.calls[0][1] as Record<string, unknown>;
        expect(body).not.toHaveProperty("platform_data");
      });
    });
  });

  describe("publish — TikTok privacy mapping", () => {
    it("SELF_ONLY → private", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_pub_1" } });
      // Poll succeeds immediately.
      mockAxiosGet.mockResolvedValueOnce({
        data: { data: [{ post_id: "sp_pub_1", success: true, platform_data: { id: "tt_post_xyz" } }] },
      });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const account = makeAccount({ platform: "TIKTOK" });
      const promise = postForMeProvider.publish(account, {
        videoUrl: "https://example.com/v.mp4",
        caption: "test",
        tiktok: {
          privacyLevel: "SELF_ONLY",
          allowComment: true,
          allowDuet: true,
          allowStitch: true,
          isBrandOrganic: false,
          isBrandedContent: false,
        },
      });

      await vi.advanceTimersByTimeAsync(5_000);
      const result = await promise;
      vi.useRealTimers();

      const body = mockAxiosPost.mock.calls[0][1] as {
        platform_configurations: { tiktok: { privacy_status: string } };
      };
      expect(body.platform_configurations.tiktok.privacy_status).toBe("private");
      expect(result.platformPostId).toBe("tt_post_xyz");
    });

    it.each([
      ["PUBLIC_TO_EVERYONE", "public"],
      ["MUTUAL_FOLLOW_FRIENDS", "public"],
      ["FOLLOWER_OF_CREATOR", "public"],
    ] as const)("%s → %s", async (input, expected) => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_p" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: { data: [{ post_id: "sp_p", success: true, platform_data: { id: "tt_post" } }] },
      });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const promise = postForMeProvider.publish(makeAccount({ platform: "TIKTOK" }), {
        videoUrl: "https://x/v.mp4",
        caption: "c",
        tiktok: {
          privacyLevel: input,
          allowComment: false,
          allowDuet: false,
          allowStitch: false,
          isBrandOrganic: false,
          isBrandedContent: false,
        },
      });
      await vi.advanceTimersByTimeAsync(5_000);
      await promise;
      vi.useRealTimers();

      const body = mockAxiosPost.mock.calls[0][1] as {
        platform_configurations: { tiktok: { privacy_status: string } };
      };
      expect(body.platform_configurations.tiktok.privacy_status).toBe(expected);
    });

    it("TikTok publish without options.tiktok throws", async () => {
      const { postForMeProvider } = await import("../post-for-me");
      await expect(
        postForMeProvider.publish(makeAccount({ platform: "TIKTOK" }), {
          videoUrl: "x",
          caption: "y",
        }),
      ).rejects.toThrow(/requires options.tiktok/);
    });

    it("Instagram publish sends placement=reels", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_ig" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: { data: [{ post_id: "sp_ig", success: true, platform_data: { id: "ig_media_1" } }] },
      });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const promise = postForMeProvider.publish(makeAccount({ platform: "INSTAGRAM" }), {
        videoUrl: "https://x/v.mp4",
        caption: "hello",
      });
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await promise;
      vi.useRealTimers();

      const body = mockAxiosPost.mock.calls[0][1] as {
        platform_configurations: { instagram: { placement: string; share_to_feed: boolean } };
      };
      expect(body.platform_configurations.instagram).toEqual({
        caption: "hello",
        placement: "reels",
        share_to_feed: true,
      });
      expect(result.platformPostId).toBe("ig_media_1");
    });

    it("publish on account with no providerAccountId throws clearly", async () => {
      const { postForMeProvider } = await import("../post-for-me");
      await expect(
        postForMeProvider.publish(
          makeAccount({ providerAccountId: null }),
          { videoUrl: "x", caption: "y" },
        ),
      ).rejects.toThrow(/has no providerAccountId/);
    });
  });

  describe("publish — deterministic external_id (idempotency/traceability)", () => {
    // PFM does NOT dedupe on external_id (verified against PFM docs
    // "Linking Data with External IDs", 2026-06-01 — it is correlation
    // metadata only). The status-check-before-repost in the retry-target
    // route is the real duplicate guard. external_id must still be STABLE
    // per PostTarget so a retry of the same target reuses the same id for
    // traceability, never a per-attempt random value (the old
    // `account-${id}-${Date.now()}` minted a new id on every retry).
    async function publishOnce(idempotencyKey?: string): Promise<string> {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_x" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [{ post_id: "sp_x", success: true, platform_data: { id: "ig_x" } }],
        },
      });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();
      const promise = postForMeProvider.publish(
        makeAccount({ platform: "INSTAGRAM" }),
        { videoUrl: "https://x/v.mp4", caption: "c", idempotencyKey },
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await promise;
      vi.useRealTimers();
      const body = mockAxiosPost.mock.calls.at(-1)?.[1] as { external_id: string };
      return body.external_id;
    }

    it("derives external_id from the PostTarget idempotency key (post-target-<id>)", async () => {
      expect(await publishOnce("pt_777")).toBe("post-target-pt_777");
    });

    it("is STABLE across retries of the same target — same key → identical external_id", async () => {
      const first = await publishOnce("pt_stable");
      const second = await publishOnce("pt_stable");
      expect(first).toBe(second);
      expect(first).toBe("post-target-pt_stable");
    });

    it("falls back to account-<id> when no idempotency key is supplied", async () => {
      expect(await publishOnce(undefined)).toBe("account-acc-001");
    });
  });

  describe("publish — poll loop", () => {
    it("uses post_id (NOT social_post_id) as the filter param", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_99" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: { data: [{ post_id: "sp_99", success: true, platform_data: { id: "x" } }] },
      });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const promise = postForMeProvider.publish(makeAccount({ platform: "INSTAGRAM" }), {
        videoUrl: "x",
        caption: "c",
      });
      await vi.advanceTimersByTimeAsync(5_000);
      await promise;
      vi.useRealTimers();

      const [, opts] = mockAxiosGet.mock.calls[0];
      expect((opts as { params: Record<string, string> }).params).toEqual({
        post_id: "sp_99",
      });
    });

    it("throws if PFM marks the result as failed (success: false)", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_fail" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: { data: [{ post_id: "sp_fail", success: false, error: "TikTok rejected the video" }] },
      });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const promise = postForMeProvider.publish(makeAccount({ platform: "INSTAGRAM" }), {
        videoUrl: "x",
        caption: "c",
      });
      // Register the rejection expectation BEFORE advancing timers so Vitest
      // sees the catch handler attached — otherwise the rejection fires as
      // unhandled before .rejects.toThrow attaches.
      const rejection = expect(promise).rejects.toThrow(/TikTok rejected the video/);
      await vi.advanceTimersByTimeAsync(5_000);
      await rejection;
      vi.useRealTimers();
    });

    it("times out after ~5 minutes of pending results", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_slow" } });
      mockAxiosGet.mockResolvedValue({ data: { data: [] } });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const promise = postForMeProvider.publish(makeAccount({ platform: "INSTAGRAM" }), {
        videoUrl: "x",
        caption: "c",
      });
      const rejection = expect(promise).rejects.toThrow(/did not complete within timeout/);
      // 60 polls × 5s = 300s
      await vi.advanceTimersByTimeAsync(305_000);
      await rejection;
      vi.useRealTimers();
    });
  });

  describe("syncPosts — feed normalization", () => {
    it("normalizes IG metrics shape (likes/comments/views/saved/shares)", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "instagram",
              platform_post_id: "ig_1",
              posted_at: recentIso(),
              caption: "hi",
              media: [{ url: "https://cdn/img.jpg", thumbnail_url: "https://cdn/thumb.jpg" }],
              metrics: {
                likes: 100,
                comments: 5,
                views: 1000,
                shares: 3,
                saved: 12,
                reach: 800,
              },
            },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      const result = await postForMeProvider.syncPosts(
        makeAccount({ platform: "INSTAGRAM" }),
      );

      expect(result).toEqual({ synced: 1, errors: 0 });
      const upsertCall = mockPlatformPostUpsert.mock.calls[0][0] as {
        create: {
          viewCount: number;
          likeCount: number;
          commentCount: number;
          shareCount: number;
          savedCount: number;
          mediaUrl: string;
          viewsSyncedAt: unknown;
        };
        update: { viewCount: number; viewsSyncedAt: unknown };
      };
      expect(upsertCall.create).toMatchObject({
        viewCount: 1000,
        likeCount: 100,
        commentCount: 5,
        shareCount: 3,
        savedCount: 12,
        // prefers thumbnail over media url
        mediaUrl: "https://cdn/thumb.jpg",
      });
      // viewsSyncedAt freshness stamp (test 12, PFM path): viewCount came from
      // this feed fetch's metrics on BOTH the create and the update branch,
      // and this fixture is INSIDE its counting window, so both stamp. A
      // frozen post stamps neither — see pfm-view-freeze.test.ts.
      expect(upsertCall.create.viewsSyncedAt).toBeInstanceOf(Date);
      expect(upsertCall.update.viewsSyncedAt).toBeInstanceOf(Date);
    });

    it("normalizes TikTok consumer metrics shape (*_count + no saved)", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "tiktok",
              platform_post_id: "tt_1",
              posted_at: recentIso(),
              media: [{ url: "https://cdn/v.mp4" }],
              metrics: {
                like_count: 50,
                comment_count: 2,
                share_count: 1,
                view_count: 5000,
              },
            },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount({ platform: "TIKTOK" }));

      const upsertCall = mockPlatformPostUpsert.mock.calls[0][0] as {
        create: { viewCount: number; likeCount: number; savedCount: number };
      };
      expect(upsertCall.create).toMatchObject({
        viewCount: 5000,
        likeCount: 50,
        savedCount: 0, // not exposed for TikTok consumer
      });
    });

    it("handles TikTok Business metrics fallback (video_views + favorites)", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              platform: "tiktok",
              platform_post_id: "tt_biz",
              posted_at: recentIso(),
              media: [],
              metrics: {
                likes: 80,
                comments: 4,
                shares: 2,
                favorites: 30,
                video_views: 12345,
              },
            },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      await postForMeProvider.syncPosts(makeAccount({ platform: "TIKTOK" }));

      const upsertCall = mockPlatformPostUpsert.mock.calls[0][0] as {
        create: { viewCount: number; likeCount: number; savedCount: number };
      };
      expect(upsertCall.create).toMatchObject({
        viewCount: 12345,
        likeCount: 80,
        savedCount: 30,
      });
    });

    it("skips items with no platform_post_id and counts as error", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            { platform: "instagram", platform_post_id: null, posted_at: PFM_POSTED_AT, metrics: {} },
            { platform: "instagram", platform_post_id: "ig_ok", posted_at: PFM_POSTED_AT, metrics: { likes: 1 } },
          ],
          meta: { cursor: null, has_more: false },
        },
      });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      const result = await postForMeProvider.syncPosts(
        makeAccount({ platform: "INSTAGRAM" }),
      );
      expect(result).toEqual({ synced: 1, errors: 1 });
    });

    it("returns {synced:0, errors:0, skipped} when account has no providerAccountId", async () => {
      const { postForMeProvider } = await import("../post-for-me");
      const result = await postForMeProvider.syncPosts(
        makeAccount({ providerAccountId: null }),
      );
      // `skipped`: PFM was never contacted, so sync health records nothing.
      expect(result).toEqual({ synced: 0, errors: 0, skipped: true });
      expect(mockAxiosGet).not.toHaveBeenCalled();
    });
  });

  describe("syncPosts — pagination + stress", () => {
    it("follows meta.cursor through pages until has_more=false", async () => {
      mockAxiosGet
        .mockResolvedValueOnce({
          data: {
            data: [
              { platform: "instagram", platform_post_id: "p1", posted_at: PFM_POSTED_AT, metrics: {}, media: [] },
            ],
            meta: { cursor: "cur-2", has_more: true },
          },
        })
        .mockResolvedValueOnce({
          data: {
            data: [
              { platform: "instagram", platform_post_id: "p2", posted_at: PFM_POSTED_AT, metrics: {}, media: [] },
            ],
            meta: { cursor: "cur-3", has_more: true },
          },
        })
        .mockResolvedValueOnce({
          data: {
            data: [
              { platform: "instagram", platform_post_id: "p3", posted_at: PFM_POSTED_AT, metrics: {}, media: [] },
            ],
            meta: { cursor: null, has_more: false },
          },
        });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      const result = await postForMeProvider.syncPosts(
        makeAccount({ platform: "INSTAGRAM" }),
        { includeFeedCoverage: true },
      );

      expect(result.synced).toBe(3);
      expect(result.feedCoverage).toEqual({
        complete: true,
        observedAt: expect.any(String),
        platformPostIds: ["p1", "p2", "p3"],
        refreshedPlatformPostIds: ["p1", "p2", "p3"],
      });
      expect(mockAxiosGet).toHaveBeenCalledTimes(3);
      // cursor passed on requests 2 + 3
      const call2Params = (mockAxiosGet.mock.calls[1][1] as { params: Record<string, string> }).params;
      const call3Params = (mockAxiosGet.mock.calls[2][1] as { params: Record<string, string> }).params;
      expect(call2Params.cursor).toBe("cur-2");
      expect(call3Params.cursor).toBe("cur-3");
    });

    it("stops at the page cap to avoid runaway requests (stress)", async () => {
      // Every page reports has_more=true with a non-null cursor — infinite.
      // Cap must be high enough to cover real long-tail accounts (heavy
      // Liftoff-style campaigns) but still finite so a buggy PFM response
      // can't pin a serverless function. Currently MAX_PAGES=40 × 50 = 2000.
      const EXPECTED_MAX_PAGES = 40;
      mockAxiosGet.mockResolvedValue({
        data: {
          data: [{ platform: "instagram", platform_post_id: "loop", posted_at: PFM_POSTED_AT, metrics: {}, media: [] }],
          meta: { cursor: "next", has_more: true },
        },
      });
      mockPlatformPostUpsert.mockResolvedValue({});
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { postForMeProvider } = await import("../post-for-me");

      const result = await postForMeProvider.syncPosts(
        makeAccount({ platform: "INSTAGRAM" }),
        { includeFeedCoverage: true },
      );

      // N pages × 1 item — should stop at the cap, not loop forever.
      expect(mockAxiosGet).toHaveBeenCalledTimes(EXPECTED_MAX_PAGES);
      expect(result.synced).toBe(EXPECTED_MAX_PAGES);
      expect(result.feedCoverage?.complete).toBe(false);
      // Truncation MUST surface in logs so it's diagnosable — silent
      // truncation is what produced the original "Sync but new vids missing"
      // bug. Don't let this regress.
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringMatching(/feed truncated at MAX_PAGES/),
      );
      warnSpy.mockRestore();
    });

    it("does not claim complete coverage when has_more lacks a continuation cursor", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [{ platform: "instagram", platform_post_id: "partial", posted_at: PFM_POSTED_AT, metrics: {}, media: [] }],
          meta: { cursor: null, has_more: true },
        },
      });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      const result = await postForMeProvider.syncPosts(
        makeAccount({ platform: "INSTAGRAM" }),
        { includeFeedCoverage: true },
      );

      expect(result.feedCoverage).toEqual({
        complete: false,
        observedAt: expect.any(String),
        platformPostIds: ["partial"],
        refreshedPlatformPostIds: ["partial"],
      });
    });

    it("handles a single page with 50 items efficiently (batch upsert)", async () => {
      const items = Array.from({ length: 50 }, (_, i) => ({
        platform: "instagram",
        platform_post_id: `bulk_${i}`,
        posted_at: recentIso(),
        caption: `post ${i}`,
        media: [],
        metrics: { likes: i, comments: 0, views: i * 10, shares: 0, saved: 0 },
      }));
      mockAxiosGet.mockResolvedValueOnce({
        data: { data: items, meta: { cursor: null, has_more: false } },
      });
      mockPlatformPostUpsert.mockResolvedValue({});
      const { postForMeProvider } = await import("../post-for-me");

      const start = Date.now();
      const result = await postForMeProvider.syncPosts(
        makeAccount({ platform: "INSTAGRAM" }),
      );
      const elapsedMs = Date.now() - start;

      expect(result).toEqual({ synced: 50, errors: 0 });
      expect(mockPlatformPostUpsert).toHaveBeenCalledTimes(50);
      // Sanity: 50 sequential mocked upserts should finish well under 1s.
      expect(elapsedMs).toBeLessThan(2000);
    });
  });

  describe("findRecentSocialAccount", () => {
    it("queries with external_id + platform slug + status=connected", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              id: "sa_z",
              platform: "instagram",
              username: "alice",
              user_id: "ig_999",
              status: "connected",
            },
          ],
        },
      });
      const { findRecentSocialAccount } = await import("../post-for-me");
      const r = await findRecentSocialAccount("user-001", "INSTAGRAM");
      expect(r?.id).toBe("sa_z");
      const params = (mockAxiosGet.mock.calls[0][1] as { params: Record<string, string> })
        .params;
      expect(params).toEqual({
        external_id: "user-001",
        platform: "instagram",
        status: "connected",
      });
    });

    it("returns the lexicographically-latest account id when multiple are returned", async () => {
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            { id: "sa_aaa", status: "connected", user_id: "1" },
            { id: "sa_zzz", status: "connected", user_id: "2" },
            { id: "sa_mmm", status: "connected", user_id: "3" },
          ],
        },
      });
      const { findRecentSocialAccount } = await import("../post-for-me");
      const r = await findRecentSocialAccount("u", "TIKTOK");
      expect(r?.id).toBe("sa_zzz");
    });

    it("returns null when PFM returns no accounts", async () => {
      mockAxiosGet.mockResolvedValueOnce({ data: { data: [] } });
      const { findRecentSocialAccount } = await import("../post-for-me");
      const r = await findRecentSocialAccount("u", "INSTAGRAM");
      expect(r).toBeNull();
    });
  });

  describe("disconnectSocialAccount", () => {
    it("posts to /v1/social-accounts/{id}/disconnect", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sa_x", status: "disconnected" } });
      const { disconnectSocialAccount } = await import("../post-for-me");
      await disconnectSocialAccount("sa_x");
      expect(mockAxiosPost.mock.calls[0][0]).toBe(
        "https://api.postforme.dev/v1/social-accounts/sa_x/disconnect",
      );
    });

    it("URL-encodes the account ID", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: {} });
      const { disconnectSocialAccount } = await import("../post-for-me");
      await disconnectSocialAccount("sa with space");
      expect(mockAxiosPost.mock.calls[0][0]).toBe(
        "https://api.postforme.dev/v1/social-accounts/sa%20with%20space/disconnect",
      );
    });
  });
});
