/**
 * Instagram Trial Reel tests for the Post for Me provider.
 *
 * Covers the PFM Instagram publish path with the new trial-reel option:
 *   - publish() puts `trial_reel_type` ("manual" | "performance") inside
 *     `platform_configurations.instagram` — exact field name + enum verified
 *     against the PFM OpenAPI spec (InstagramConfigurationDto,
 *     https://api.postforme.dev/docs/json, 2026-06-09).
 *   - `share_to_feed` is OMITTED when a trial type is set (a trial reel is
 *     withheld from the follower feed until it graduates) and kept `true`
 *     otherwise — the pre-feature body, byte-identical (regression guard).
 *   - The flag is Instagram-only: TikTok/YouTube configs never grow a trial
 *     key even when options.instagram is (incorrectly) supplied.
 *   - The top-level CreateSocialPostDto body (caption / social_accounts /
 *     media / external_id) is unchanged by the trial flag.
 *   - A publish-time IG rejection (ineligible account) surfaces as a thrown
 *     error — never a silent downgrade to a normal reel.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ConnectedAccount } from "@prisma/client";
import type { IgTrialReelType } from "../types";

const ORIGINAL_ENV = process.env;
const mockAxiosPost = vi.fn();
const mockAxiosGet = vi.fn();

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
    platformPost: {
      upsert: async () => ({}),
      findMany: async () => [],
    },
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
    id: "acc-ig-1",
    userId: "user-001",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "ig-user-123",
    username: "myigaccount",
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
    providerAccountId: "sa_ig_abc",
    ...overrides,
  } as ConnectedAccount;
}

/** Drives publish() to completion through one fake-timer poll cycle. */
async function publishInstagram(
  account: ConnectedAccount,
  instagram?: { trialReelType?: IgTrialReelType },
  opts: { caption?: string; videoUrl?: string } = {},
): Promise<string> {
  const { postForMeProvider } = await import("../post-for-me");
  vi.useFakeTimers();
  const promise = postForMeProvider.publish(account, {
    videoUrl: opts.videoUrl ?? "https://x/v.mp4",
    caption: opts.caption ?? "caption text",
    ...(instagram ? { instagram } : {}),
  });
  await vi.advanceTimersByTimeAsync(5_000);
  const result = await promise;
  vi.useRealTimers();
  return result.platformPostId;
}

/** One successful PFM create + poll round-trip. */
function mockSuccessfulPublish(postId: string, platformId: string): void {
  mockAxiosPost.mockResolvedValueOnce({ data: { id: postId } });
  mockAxiosGet.mockResolvedValueOnce({
    data: {
      data: [
        { post_id: postId, success: true, platform_data: { id: platformId } },
      ],
    },
  });
}

function igConfigFromLastPost(): Record<string, unknown> {
  const body = mockAxiosPost.mock.calls[0][1] as {
    platform_configurations: { instagram: Record<string, unknown> };
  };
  return body.platform_configurations.instagram;
}

describe("POST_FOR_ME provider — Instagram Trial Reels", () => {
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

  describe("trial_reel_type lands in platform_configurations.instagram", () => {
    it.each(["manual", "performance"] as const)(
      "sends trial_reel_type=%s and OMITS share_to_feed (exact body)",
      async (trialType) => {
        mockSuccessfulPublish("sp_ig_trial", "ig_media_trial");

        const id = await publishInstagram(makeAccount(), {
          trialReelType: trialType,
        });

        expect(id).toBe("ig_media_trial");
        // EXACT shape — toEqual also proves share_to_feed is ABSENT.
        expect(igConfigFromLastPost()).toEqual({
          caption: "caption text",
          placement: "reels",
          trial_reel_type: trialType,
        });
      },
    );

    it("never sends share_to_feed alongside a trial type (mutually exclusive)", async () => {
      mockSuccessfulPublish("sp_ig_excl", "ig_excl");

      await publishInstagram(makeAccount(), { trialReelType: "manual" });

      const config = igConfigFromLastPost();
      expect(config).toHaveProperty("trial_reel_type", "manual");
      expect(config).not.toHaveProperty("share_to_feed");
    });

    it("keeps placement=reels when a trial type is set (trial reels are Reels-only)", async () => {
      mockSuccessfulPublish("sp_ig_place", "ig_place");

      await publishInstagram(makeAccount(), { trialReelType: "performance" });

      expect(igConfigFromLastPost().placement).toBe("reels");
    });
  });

  describe("no trial flag → pre-feature body, unchanged (regression guard)", () => {
    it("publishes a normal reel when options.instagram is absent", async () => {
      mockSuccessfulPublish("sp_ig_norm", "ig_norm");

      await publishInstagram(makeAccount());

      // EXACT pre-feature shape: share_to_feed true, NO trial_reel_type key.
      expect(igConfigFromLastPost()).toEqual({
        caption: "caption text",
        placement: "reels",
        share_to_feed: true,
      });
    });

    it("publishes a normal reel when options.instagram exists but trialReelType is unset", async () => {
      mockSuccessfulPublish("sp_ig_empty", "ig_empty");

      await publishInstagram(makeAccount(), {});

      expect(igConfigFromLastPost()).toEqual({
        caption: "caption text",
        placement: "reels",
        share_to_feed: true,
      });
    });

    it("treats an explicit undefined trialReelType as a normal reel", async () => {
      mockSuccessfulPublish("sp_ig_undef", "ig_undef");

      await publishInstagram(makeAccount(), { trialReelType: undefined });

      const config = igConfigFromLastPost();
      expect(config).not.toHaveProperty("trial_reel_type");
      expect(config.share_to_feed).toBe(true);
    });
  });

  describe("the flag is Instagram-only — no leakage into other platforms", () => {
    it("a TIKTOK publish ignores options.instagram entirely", async () => {
      mockSuccessfulPublish("sp_tt", "tt_vid");
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const promise = postForMeProvider.publish(
        makeAccount({ platform: "TIKTOK", providerAccountId: "sa_tt" }),
        {
          videoUrl: "https://x/v.mp4",
          caption: "c",
          // Adversarial: an instagram options object on a TikTok publish.
          instagram: { trialReelType: "performance" },
          tiktok: {
            privacyLevel: "PUBLIC_TO_EVERYONE",
            allowComment: true,
            allowDuet: false,
            allowStitch: false,
            isBrandOrganic: false,
            isBrandedContent: false,
          },
        },
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await promise;
      vi.useRealTimers();

      const body = mockAxiosPost.mock.calls[0][1] as {
        platform_configurations: Record<string, Record<string, unknown>>;
      };
      // No instagram config at all, and no trial key anywhere in tiktok's.
      expect(body.platform_configurations).not.toHaveProperty("instagram");
      expect(body.platform_configurations.tiktok).not.toHaveProperty(
        "trial_reel_type",
      );
    });

    it("a YOUTUBE publish ignores options.instagram entirely", async () => {
      mockSuccessfulPublish("sp_yt", "yt_vid");
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const promise = postForMeProvider.publish(
        makeAccount({ platform: "YOUTUBE", providerAccountId: "sa_yt" }),
        {
          videoUrl: "https://x/v.mp4",
          caption: "c",
          instagram: { trialReelType: "manual" },
          youtube: {
            title: "T",
            privacyStatus: "public",
            categoryId: "22",
            madeForKids: false,
          },
        },
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await promise;
      vi.useRealTimers();

      const body = mockAxiosPost.mock.calls[0][1] as {
        platform_configurations: Record<string, Record<string, unknown>>;
      };
      expect(body.platform_configurations).not.toHaveProperty("instagram");
      expect(body.platform_configurations.youtube).not.toHaveProperty(
        "trial_reel_type",
      );
    });
  });

  describe("top-level request body is unchanged by the trial flag", () => {
    it("sends caption, social_accounts, media[].url and external_id as before", async () => {
      mockSuccessfulPublish("sp_top", "ig_top");

      await publishInstagram(
        makeAccount({ providerAccountId: "sa_ig_xyz" }),
        { trialReelType: "manual" },
        { caption: "the caption", videoUrl: "https://cdn/clip.mp4" },
      );

      const [endpoint, body] = mockAxiosPost.mock.calls[0];
      expect(endpoint).toBe("https://api.postforme.dev/v1/social-posts");
      const b = body as {
        caption: string;
        social_accounts: string[];
        media: { url: string }[];
        external_id: string;
      };
      expect(b.caption).toBe("the caption");
      expect(b.social_accounts).toEqual(["sa_ig_xyz"]);
      expect(b.media).toEqual([{ url: "https://cdn/clip.mp4" }]);
      expect(b.external_id).toBe("account-acc-ig-1");
    });

    it("trial publish still honors the idempotency key for external_id", async () => {
      mockSuccessfulPublish("sp_idem", "ig_idem");
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const promise = postForMeProvider.publish(makeAccount(), {
        videoUrl: "https://x/v.mp4",
        caption: "c",
        idempotencyKey: "pt_456",
        instagram: { trialReelType: "performance" },
      });
      await vi.advanceTimersByTimeAsync(5_000);
      await promise;
      vi.useRealTimers();

      const body = mockAxiosPost.mock.calls[0][1] as { external_id: string };
      expect(body.external_id).toBe("post-target-pt_456");
    });
  });

  describe("publish-time rejection (ineligible account)", () => {
    it("surfaces an IG trial-eligibility error as a thrown failure — no silent downgrade", async () => {
      mockAxiosPost.mockResolvedValueOnce({ data: { id: "sp_ig_inel" } });
      mockAxiosGet.mockResolvedValueOnce({
        data: {
          data: [
            {
              post_id: "sp_ig_inel",
              success: false,
              error:
                "Instagram rejected the post: account not eligible for trial reels",
            },
          ],
        },
      });
      const { postForMeProvider } = await import("../post-for-me");
      vi.useFakeTimers();

      const promise = postForMeProvider.publish(makeAccount(), {
        videoUrl: "https://x/v.mp4",
        caption: "c",
        instagram: { trialReelType: "manual" },
      });
      const rejection = expect(promise).rejects.toThrow(
        /not eligible for trial reels/,
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await rejection;
      vi.useRealTimers();

      // Exactly one create attempt — the provider never re-posted a
      // downgraded (non-trial) body behind the user's back.
      expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    });
  });
});
