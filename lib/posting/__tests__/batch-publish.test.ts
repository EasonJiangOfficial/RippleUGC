import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectedAccount, Platform } from "@prisma/client";
import type { DemuxedBatchResult } from "@/lib/providers/pfm-batch";

const mocks = vi.hoisted(() => ({
  publishBatchPostForMe: vi.fn(),
  findExistingPfmPostByExternalId: vi.fn(
    async (_externalId: string): Promise<string | null> => null,
  ),
  refreshAccountToken: vi.fn(),
  verifyTargetCampaignIntact: vi.fn(),
  trackPublishedPost: vi.fn(),
  scheduleCapRetryIfEligible: vi.fn(),
  scheduleTransientRetryIfEligible: vi.fn(),
  notifyTransientRetryExhausted: vi.fn(),
  store: {
    targets: [] as any[],
    accounts: [] as any[],
  },
}));

vi.mock("@/lib/providers/post-for-me", () => ({
  publishBatchPostForMe: (...args: unknown[]) =>
    mocks.publishBatchPostForMe(...args),
  findExistingPfmPostByExternalId: (externalId: string) =>
    mocks.findExistingPfmPostByExternalId(externalId),
  isTikTokRateCapError: (message: string) =>
    /reached_active_user_cap|active[_ ]user[_ ]cap/i.test(message),
}));

vi.mock("@/lib/token-refresh", () => ({
  refreshAccountToken: (...args: unknown[]) =>
    mocks.refreshAccountToken(...args),
}));

vi.mock("@/lib/publish-guard", () => ({
  verifyTargetCampaignIntact: (...args: unknown[]) =>
    mocks.verifyTargetCampaignIntact(...args),
}));

vi.mock("@/lib/sync/track-published-post", () => ({
  trackPublishedPost: (...args: unknown[]) =>
    mocks.trackPublishedPost(...args),
}));

vi.mock("@/lib/posts/cap-retry", () => ({
  scheduleCapRetryIfEligible: (...args: unknown[]) =>
    mocks.scheduleCapRetryIfEligible(...args),
}));

// Keep the REAL isTransientPublishError so the 5xx-vs-4xx classification these
// tests assert is the production one; stub only the scheduler (DB write).
vi.mock("@/lib/posts/transient-retry", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/posts/transient-retry")
  >("@/lib/posts/transient-retry");
  return {
    ...actual,
    scheduleTransientRetryIfEligible: (...args: unknown[]) =>
      mocks.scheduleTransientRetryIfEligible(...args),
    notifyTransientRetryExhausted: (...args: unknown[]) =>
      mocks.notifyTransientRetryExhausted(...args),
  };
});

vi.mock("@/lib/prisma", () => {
  const matchesWhere = (target: any, where: any): boolean => {
    if (!where) return true;
    if (where.id !== undefined) {
      if (typeof where.id === "string" && target.id !== where.id) return false;
      if (where.id.in && !where.id.in.includes(target.id)) return false;
    }
    if (where.status !== undefined) {
      if (typeof where.status === "string" && target.status !== where.status) {
        return false;
      }
      if (where.status.in && !where.status.in.includes(target.status)) {
        return false;
      }
    }
    return true;
  };

  const prisma = {
    postTarget: {
      update: async ({ where, data }: any) => {
        const target = mocks.store.targets.find((t) => t.id === where.id);
        if (!target) throw new Error(`target ${where.id} not found`);
        Object.assign(target, data);
        return target;
      },
      updateMany: async ({ where, data }: any) => {
        const matched = mocks.store.targets.filter((target) =>
          matchesWhere(target, where),
        );
        for (const target of matched) Object.assign(target, data);
        return { count: matched.length };
      },
    },
    connectedAccount: {
      update: async ({ where, data }: any) => {
        const account = mocks.store.accounts.find((a) => a.id === where.id);
        if (account) Object.assign(account, data);
        return account;
      },
      findUnique: async ({ where }: any) => {
        const account = mocks.store.accounts.find((a) => a.id === where.id);
        return account ? { accessToken: account.accessToken } : null;
      },
      // Backs lib/posts/needs-reauth.ts (stampNeedsReauthIfHardFailure /
      // clearNeedsReauth), which applyBatchResult calls on every per-target
      // success/failure. Mirrors postTarget.updateMany's where-matching so
      // the null-guard idempotency (needsReauthAt: null in the WHERE) is
      // exercised the same way it is in production.
      updateMany: async ({ where, data }: any) => {
        const matched = mocks.store.accounts.filter((account) => {
          if (where.id !== undefined && account.id !== where.id) return false;
          if ("needsReauthAt" in where) {
            const cond = where.needsReauthAt;
            if (cond === null && account.needsReauthAt != null) return false;
            if (
              cond &&
              typeof cond === "object" &&
              "not" in cond &&
              cond.not === null &&
              account.needsReauthAt == null
            ) {
              return false;
            }
          }
          return true;
        });
        for (const account of matched) Object.assign(account, data);
        return { count: matched.length };
      },
    },
    $queryRaw: vi.fn(async () => []),
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  return { prisma };
});

import { publishBatchForPost } from "@/lib/posting/batch-publish";

const basePost = {
  id: "post_1",
  userId: "user_1",
  campaignId: null,
  user: { adminRole: null },
};

function makeAccount(overrides: Partial<ConnectedAccount> = {}): ConnectedAccount {
  return {
    id: "acc_ig",
    userId: "user_1",
    campaignId: null,
    platform: "INSTAGRAM",
    platformUserId: "platform_user",
    username: "alice",
    accessToken: "encrypted-token",
    refreshToken: null,
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
    providerAccountId: "sa_ig",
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
    needsReauthAt: null,
    createdAt: new Date("2026-06-25T12:00:00Z"),
    updatedAt: new Date("2026-06-25T12:00:00Z"),
    ...overrides,
  } as ConnectedAccount;
}

function makeTarget(
  account: ConnectedAccount,
  overrides: Record<string, unknown> = {},
  // `any` on purpose: the literal below infers narrow types (igTrialReelType:
  // null, etc.) that every test's mutation/param usage then trips over — this
  // was the file's largest source of pre-existing tsc noise.
): any {
  return {
    id: `pt_${account.id}`,
    scheduledPostId: "post_1",
    connectedAccountId: account.id,
    connectedAccount: account,
    platformPostId: null,
    providerPostId: null,
    status: "SCHEDULED",
    publishedAt: null,
    viewCount: null,
    createdAt: new Date("2026-06-25T12:00:00Z"),
    updatedAt: new Date("2026-06-25T12:00:00Z"),
    autoRetryAt: null,
    autoRetryCount: 0,
    tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    tiktokAllowComment: true,
    tiktokAllowDuet: false,
    tiktokAllowStitch: true,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: true,
    youtubeTitle: "Video title",
    youtubePrivacy: "public",
    youtubeCategoryId: "24",
    youtubeMadeForKids: false,
    igTrialReelType: null,
    ...overrides,
  };
}

function setupTargets(platforms: Platform[]) {
  const accounts = platforms.map((platform) =>
    makeAccount({
      id: `acc_${platform.toLowerCase()}`,
      platform,
      username: platform.toLowerCase(),
      providerAccountId: `sa_${platform.toLowerCase()}`,
    }),
  );
  const targets = accounts.map((account) => makeTarget(account));
  mocks.store.accounts = accounts;
  mocks.store.targets = targets;
  return { accounts, targets };
}

function mockBatchResponse(
  results: Map<string, DemuxedBatchResult>,
  providerPostId = "pfm_batch_1",
) {
  mocks.publishBatchPostForMe.mockImplementationOnce(async (params: any) => {
    await params.onProviderPostCreated?.(providerPostId);
    return { providerPostId, results };
  });
}

function logFn() {
  return vi.fn(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.store.targets = [];
  mocks.store.accounts = [];
  mocks.refreshAccountToken.mockResolvedValue(undefined);
  mocks.verifyTargetCampaignIntact.mockResolvedValue({ intact: true });
  mocks.trackPublishedPost.mockResolvedValue({ platformPostRowId: "pp_1" });
  mocks.scheduleCapRetryIfEligible.mockResolvedValue({
    scheduled: true,
    nextAt: new Date("2026-06-26T12:00:00Z"),
  });
  mocks.scheduleTransientRetryIfEligible.mockResolvedValue({
    scheduled: true,
    nextAt: new Date(Date.now() + 10 * 60 * 1000),
    exhausted: false,
  });
});

describe("publishBatchForPost", () => {
  it("publishes all eligible targets in one PFM batch and tracks each success", async () => {
    const { targets } = setupTargets(["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
    targets[0].igTrialReelType = "manual";
    targets[2].youtubeTitle = "  ";
    const results = new Map<string, DemuxedBatchResult>([
      ["sa_instagram", { success: true, platformPostId: "ig_1" }],
      ["sa_tiktok", { success: true, platformPostId: "tt_1" }],
      ["sa_youtube", { success: true, platformPostId: "yt_1" }],
    ]);
    mockBatchResponse(results, "pfm_batch_success");

    const log = logFn();
    const output = await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "Caption\n\n#tags",
      postDescription: "Caption",
      postHashtags: "#tags",
      campaignDefaultHashtags: null,
      log,
    });

    expect(output).toEqual({ publishedCount: 3 });
    expect(mocks.publishBatchPostForMe).toHaveBeenCalledTimes(1);
    const call = mocks.publishBatchPostForMe.mock.calls[0][0];
    expect(call.externalId).toBe("post-batch-post_1");
    expect(call.caption).toBe("Caption");
    expect(call.platformCaption).toBe("Caption\n\n#tags");
    expect(call.videoUrl).toBe("https://cdn.example.com/video.mp4");
    // Each target now carries the account's PFM CONNECTION SLUG, not the bare
    // Platform enum — TikTok ships as two connection types (`tiktok` and
    // `tiktok_business`) and the batch payload has to name the one this row
    // actually holds. See lib/providers/pfm-tiktok-business.ts. These three
    // accounts have no `providerPlatformSlug`, so each resolves to its
    // platform's original slug, which is the legacy behaviour preserved.
    expect(call.targets).toEqual([
      {
        providerAccountId: "sa_instagram",
        platform: "instagram",
        options: { instagram: { trialReelType: "manual" } },
      },
      {
        providerAccountId: "sa_tiktok",
        platform: "tiktok",
        options: {
          tiktok: {
            privacyLevel: "PUBLIC_TO_EVERYONE",
            allowComment: true,
            allowDuet: false,
            allowStitch: true,
            isBrandOrganic: false,
            isBrandedContent: true,
          },
        },
      },
      {
        providerAccountId: "sa_youtube",
        platform: "youtube",
        options: {
          youtube: {
            title: "Caption #tags",
            privacyStatus: "public",
            madeForKids: false,
          },
        },
      },
    ]);
    expect(targets.map((t) => t.status)).toEqual([
      "PUBLISHED",
      "PUBLISHED",
      "PUBLISHED",
    ]);
    expect(targets.map((t) => t.providerPostId)).toEqual([
      "pfm_batch_success",
      "pfm_batch_success",
      "pfm_batch_success",
    ]);
    expect(targets.map((t) => t.platformPostId)).toEqual(["ig_1", "tt_1", "yt_1"]);
    expect(mocks.trackPublishedPost).toHaveBeenCalledTimes(3);
    expect(mocks.trackPublishedPost).toHaveBeenCalledWith(
      expect.objectContaining({
        postTargetId: targets[0].id,
        platformPostId: "ig_1",
        // ⛳ THE THUMBNAIL, NOT THE .mp4 (fixed 2026-09-06). This asserted the
        // videoUrl, which is what the batch path used to store — while the
        // per-target worker loop, the retry engine and the Sheet writeback all
        // stored the thumbnail. Every surface rendering PlatformPost.mediaUrl
        // as an <img> fell to its grey placeholder for every batched post.
        mediaUrl: "https://cdn.example.com/thumb.jpg",
      }),
    );
  });

  it("handles partial batch results: success is published, failure is failed, pending stays PUBLISHING", async () => {
    const { targets } = setupTargets(["INSTAGRAM", "TIKTOK", "YOUTUBE"]);
    mockBatchResponse(
      new Map<string, DemuxedBatchResult>([
        ["sa_instagram", { success: true, platformPostId: "ig_ok" }],
        ["sa_tiktok", { success: false, error: "TikTok rejected the video" }],
        ["sa_youtube", { success: null }],
      ]),
      "pfm_batch_partial",
    );

    const output = await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log: logFn(),
    });

    expect(output).toEqual({ publishedCount: 1 });
    expect(targets[0]).toMatchObject({
      status: "PUBLISHED",
      platformPostId: "ig_ok",
      providerPostId: "pfm_batch_partial",
    });
    expect(targets[1]).toMatchObject({
      status: "FAILED",
      providerPostId: "pfm_batch_partial",
    });
    expect(targets[2]).toMatchObject({
      status: "PUBLISHING",
      providerPostId: "pfm_batch_partial",
    });
    expect(mocks.trackPublishedPost).toHaveBeenCalledTimes(1);
    expect(mocks.scheduleCapRetryIfEligible).not.toHaveBeenCalled();
  });

  describe("needsReauthAt stamping/clearing (health-sweep #40)", () => {
    it("stamps needsReauthAt on the account whose demuxed result is a hard-credential failure", async () => {
      const { accounts, targets } = setupTargets(["TIKTOK"]);
      mockBatchResponse(
        new Map<string, DemuxedBatchResult>([
          ["sa_tiktok", { success: false, error: "Refresh token is invalid or expired" }],
        ]),
      );

      await publishBatchForPost({
        post: basePost,
        targets,
        videoUrl: "https://cdn.example.com/video.mp4",
        thumbnailUrl: "https://cdn.example.com/thumb.jpg",
        finalCaption: "caption",
        postDescription: "caption",
        postHashtags: null,
        campaignDefaultHashtags: null,
        log: logFn(),
      });

      expect(accounts[0].needsReauthAt).toBeInstanceOf(Date);
    });

    it("does NOT stamp needsReauthAt for a transient (5xx/429-shaped) demuxed failure", async () => {
      const { accounts, targets } = setupTargets(["INSTAGRAM"]);
      mockBatchResponse(
        new Map<string, DemuxedBatchResult>([
          ["sa_instagram", { success: false, error: "HTTP 503 Service Unavailable" }],
        ]),
      );

      await publishBatchForPost({
        post: basePost,
        targets,
        videoUrl: "https://cdn.example.com/video.mp4",
        thumbnailUrl: "https://cdn.example.com/thumb.jpg",
        finalCaption: "caption",
        postDescription: "caption",
        postHashtags: null,
        campaignDefaultHashtags: null,
        log: logFn(),
      });

      expect(accounts[0].needsReauthAt).toBeNull();
    });

    it("does NOT stamp needsReauthAt for a media-processing demuxed failure", async () => {
      const { accounts, targets } = setupTargets(["YOUTUBE"]);
      mockBatchResponse(
        new Map<string, DemuxedBatchResult>([
          ["sa_youtube", { success: false, error: "Video processing failed: unsupported codec" }],
        ]),
      );

      await publishBatchForPost({
        post: basePost,
        targets,
        videoUrl: "https://cdn.example.com/video.mp4",
        thumbnailUrl: "https://cdn.example.com/thumb.jpg",
        finalCaption: "caption",
        postDescription: "caption",
        postHashtags: null,
        campaignDefaultHashtags: null,
        log: logFn(),
      });

      expect(accounts[0].needsReauthAt).toBeNull();
    });

    it("clears a previously-flagged account's needsReauthAt when its batched publish succeeds", async () => {
      const { accounts, targets } = setupTargets(["TIKTOK"]);
      accounts[0].needsReauthAt = new Date("2026-07-01T00:00:00Z");
      mockBatchResponse(
        new Map<string, DemuxedBatchResult>([
          ["sa_tiktok", { success: true, platformPostId: "tt_ok" }],
        ]),
      );

      await publishBatchForPost({
        post: basePost,
        targets,
        videoUrl: "https://cdn.example.com/video.mp4",
        thumbnailUrl: "https://cdn.example.com/thumb.jpg",
        finalCaption: "caption",
        postDescription: "caption",
        postHashtags: null,
        campaignDefaultHashtags: null,
        log: logFn(),
      });

      expect(accounts[0].needsReauthAt).toBeNull();
    });

    it("does NOT re-stamp (overwrite) an already-flagged account's needsReauthAt on a second hard failure", async () => {
      const { accounts, targets } = setupTargets(["TIKTOK"]);
      const original = new Date("2026-07-01T00:00:00Z");
      accounts[0].needsReauthAt = original;
      mockBatchResponse(
        new Map<string, DemuxedBatchResult>([
          ["sa_tiktok", { success: false, error: "Refresh token is invalid or expired" }],
        ]),
      );

      await publishBatchForPost({
        post: basePost,
        targets,
        videoUrl: "https://cdn.example.com/video.mp4",
        thumbnailUrl: "https://cdn.example.com/thumb.jpg",
        finalCaption: "caption",
        postDescription: "caption",
        postHashtags: null,
        campaignDefaultHashtags: null,
        log: logFn(),
      });

      expect(accounts[0].needsReauthAt).toBe(original);
    });
  });

  it("skips a claim-lost target and batches the remaining claimed target", async () => {
    const { targets } = setupTargets(["INSTAGRAM", "TIKTOK"]);
    targets[0].status = "PUBLISHING";
    mockBatchResponse(
      new Map<string, DemuxedBatchResult>([
        ["sa_tiktok", { success: true, platformPostId: "tt_ok" }],
      ]),
    );

    const log = logFn();
    const output = await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log,
    });

    expect(output).toEqual({ publishedCount: 1 });
    expect(mocks.publishBatchPostForMe.mock.calls[0][0].targets).toHaveLength(1);
    expect(mocks.publishBatchPostForMe.mock.calls[0][0].targets[0]).toMatchObject({
      providerAccountId: "sa_tiktok",
    });
    expect(targets[0].status).toBe("PUBLISHING");
    expect(targets[0].providerPostId).toBeNull();
    expect(log).toHaveBeenCalledWith(
      "WARN",
      expect.stringContaining("already in-flight"),
    );
  });

  it("cancels disconnected accounts and excludes them from the batch", async () => {
    const { targets, accounts } = setupTargets(["INSTAGRAM", "TIKTOK"]);
    accounts[0].disconnectedAt = new Date("2026-06-25T13:00:00Z");
    targets[0].connectedAccount = accounts[0];
    mockBatchResponse(
      new Map<string, DemuxedBatchResult>([
        ["sa_tiktok", { success: true, platformPostId: "tt_ok" }],
      ]),
    );

    await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log: logFn(),
    });

    expect(targets[0].status).toBe("CANCELLED");
    expect(mocks.publishBatchPostForMe.mock.calls[0][0].targets).toEqual([
      expect.objectContaining({ providerAccountId: "sa_tiktok" }),
    ]);
  });

  it("fails a TikTok target with missing settings and excludes it from the batch", async () => {
    const { targets } = setupTargets(["TIKTOK", "INSTAGRAM"]);
    targets[0].tiktokPrivacyLevel = null;
    mockBatchResponse(
      new Map<string, DemuxedBatchResult>([
        ["sa_instagram", { success: true, platformPostId: "ig_ok" }],
      ]),
    );

    const log = logFn();
    await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log,
    });

    expect(targets[0].status).toBe("FAILED");
    expect(mocks.publishBatchPostForMe.mock.calls[0][0].targets).toEqual([
      expect.objectContaining({ providerAccountId: "sa_instagram" }),
    ]);
    expect(log).toHaveBeenCalledWith(
      "ERROR",
      expect.stringContaining("missing required privacy_level"),
    );
  });

  it("leaves all batched targets PUBLISHING when the batch throws a transient error after providerPostId capture", async () => {
    const { targets } = setupTargets(["INSTAGRAM", "TIKTOK"]);
    mocks.publishBatchPostForMe.mockImplementationOnce(async (params: any) => {
      await params.onProviderPostCreated?.("pfm_batch_transient");
      throw axiosError(500);
    });

    const output = await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log: logFn(),
    });

    expect(output).toEqual({ publishedCount: 0 });
    expect(targets.map((t) => t.status)).toEqual(["PUBLISHING", "PUBLISHING"]);
    expect(targets.map((t) => t.providerPostId)).toEqual([
      "pfm_batch_transient",
      "pfm_batch_transient",
    ]);
    expect(mocks.trackPublishedPost).not.toHaveBeenCalled();
    // PFM accepted the batch — the reconciliation cron owns these targets;
    // the transient auto-retry must not schedule anything for them.
    expect(mocks.scheduleTransientRetryIfEligible).not.toHaveBeenCalled();
  });

  it("marks all batched targets FAILED when the batch throws before providerPostId capture", async () => {
    const { targets } = setupTargets(["INSTAGRAM", "TIKTOK"]);
    mocks.publishBatchPostForMe.mockRejectedValueOnce(new Error("create failed"));

    const output = await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log: logFn(),
    });

    expect(output).toEqual({ publishedCount: 0 });
    expect(targets.map((t) => t.status)).toEqual(["FAILED", "FAILED"]);
    expect(targets.map((t) => t.providerPostId)).toEqual([null, null]);
    // A non-axios error is not classifiable as transient — no auto-retry.
    expect(mocks.scheduleTransientRetryIfEligible).not.toHaveBeenCalled();
  });

  it("schedules an automatic retry for every claimed target when the create 502s with no orphan (the frontline bad_gateway incident)", async () => {
    const { targets } = setupTargets(["YOUTUBE", "TIKTOK", "INSTAGRAM"]);
    // PFM's gateway rejected the create outright: no providerPostId was ever
    // captured and the orphan-adoption lookup finds nothing on PFM.
    mocks.publishBatchPostForMe.mockRejectedValueOnce(axiosError(502));
    mocks.findExistingPfmPostByExternalId.mockResolvedValueOnce(null);

    const log = logFn();
    const output = await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log,
    });

    expect(output).toEqual({ publishedCount: 0 });
    expect(targets.map((t) => t.status)).toEqual(["FAILED", "FAILED", "FAILED"]);
    // Every claimed target gets a bounded automatic retry scheduled…
    expect(mocks.scheduleTransientRetryIfEligible).toHaveBeenCalledTimes(3);
    for (const t of targets) {
      expect(mocks.scheduleTransientRetryIfEligible).toHaveBeenCalledWith(t.id);
    }
    // …and the Activity Log tells the creator it will self-heal.
    expect(log).toHaveBeenCalledWith(
      "INFO",
      expect.stringMatching(/retry 3 failed target\(s\) automatically in ~\d+ min/),
    );
  });

  it("does NOT schedule an automatic retry when the create fails with a 400 (permanent validation error)", async () => {
    const { targets } = setupTargets(["INSTAGRAM", "TIKTOK"]);
    mocks.publishBatchPostForMe.mockRejectedValueOnce(axiosError(400));

    const log = logFn();
    const output = await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log,
    });

    expect(output).toEqual({ publishedCount: 0 });
    expect(targets.map((t) => t.status)).toEqual(["FAILED", "FAILED"]);
    expect(mocks.scheduleTransientRetryIfEligible).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalledWith(
      "INFO",
      expect.stringContaining("automatically"),
    );
  });

  it("fires the shared give-up handler per target (and no retry promise) when the auto-retry budget is exhausted", async () => {
    const { targets } = setupTargets(["INSTAGRAM", "TIKTOK"]);
    mocks.publishBatchPostForMe.mockRejectedValueOnce(axiosError(503));
    // Both targets have spent their budget: still eligible-in-kind but the
    // scheduler reports exhausted.
    mocks.scheduleTransientRetryIfEligible.mockResolvedValue({
      scheduled: false,
      nextAt: null,
      exhausted: true,
    });

    const log = logFn();
    await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log,
    });

    expect(targets.map((t) => t.status)).toEqual(["FAILED", "FAILED"]);
    // The creator is told once per exhausted target — with the post id, the
    // per-target id, and the platform label the shared handler logs.
    expect(mocks.notifyTransientRetryExhausted).toHaveBeenCalledTimes(2);
    expect(mocks.notifyTransientRetryExhausted).toHaveBeenCalledWith({
      userId: basePost.userId,
      postId: basePost.id,
      targetId: targets[0].id,
      label: "INSTAGRAM @instagram",
    });
    expect(mocks.notifyTransientRetryExhausted).toHaveBeenCalledWith({
      userId: basePost.userId,
      postId: basePost.id,
      targetId: targets[1].id,
      label: "TIKTOK @tiktok",
    });
    // No "we'll retry automatically" promise when nothing was scheduled.
    expect(log).not.toHaveBeenCalledWith(
      "INFO",
      expect.stringContaining("automatically"),
    );
  });

  it("does NOT fire the give-up handler when a target is ineligible-in-kind (not exhausted)", async () => {
    const { targets } = setupTargets(["INSTAGRAM"]);
    mocks.publishBatchPostForMe.mockRejectedValueOnce(axiosError(503));
    // e.g. the target already carries a providerPostId — the scheduler refuses
    // it WITHOUT reporting exhaustion, so no "we gave up" signal must fire.
    mocks.scheduleTransientRetryIfEligible.mockResolvedValue({
      scheduled: false,
      nextAt: null,
      exhausted: false,
    });

    await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log: logFn(),
    });

    expect(targets[0].status).toBe("FAILED");
    expect(mocks.notifyTransientRetryExhausted).not.toHaveBeenCalled();
  });

  it("schedules a TikTok cap retry when the demuxed TikTok result has reached_active_user_cap", async () => {
    const { targets } = setupTargets(["TIKTOK", "INSTAGRAM"]);
    mockBatchResponse(
      new Map<string, DemuxedBatchResult>([
        [
          "sa_tiktok",
          {
            success: false,
            error: "Failed to post to TikTok (reached_active_user_cap)",
          },
        ],
        ["sa_instagram", { success: true, platformPostId: "ig_ok" }],
      ]),
    );

    await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log: logFn(),
    });

    expect(targets[0].status).toBe("FAILED");
    expect(mocks.scheduleCapRetryIfEligible).toHaveBeenCalledWith(targets[0].id);
  });

  it("adopts an orphaned batch post on an ambiguous create failure and leaves targets PUBLISHING", async () => {
    const { targets } = setupTargets(["INSTAGRAM", "TIKTOK"]);
    // A 5xx on the non-idempotent create is NOT retried, but PFM may have made
    // the post (response lost) — so providerPostId was never captured. The
    // catch must adopt the orphan by the BATCH external_id and leave the
    // targets PUBLISHING (the cron settles each) rather than FAILED — marking
    // FAILED here would let a retry double-post the live batched video.
    mocks.publishBatchPostForMe.mockRejectedValueOnce(axiosError(500));
    mocks.findExistingPfmPostByExternalId.mockResolvedValueOnce(
      "pfm_batch_orphan",
    );

    const output = await publishBatchForPost({
      post: basePost,
      targets,
      videoUrl: "https://cdn.example.com/video.mp4",
      thumbnailUrl: "https://cdn.example.com/thumb.jpg",
      finalCaption: "caption",
      postDescription: "caption",
      postHashtags: null,
      campaignDefaultHashtags: null,
      log: logFn(),
    });

    expect(output).toEqual({ publishedCount: 0 });
    expect(mocks.findExistingPfmPostByExternalId).toHaveBeenCalledWith(
      `post-batch-${basePost.id}`,
    );
    expect(targets.map((t) => t.status)).toEqual(["PUBLISHING", "PUBLISHING"]);
    expect(targets.map((t) => t.providerPostId)).toEqual([
      "pfm_batch_orphan",
      "pfm_batch_orphan",
    ]);
    // An adopted orphan means a PFM post may be live — the reconciliation
    // cron owns it; the transient auto-retry must NOT touch these targets.
    expect(mocks.scheduleTransientRetryIfEligible).not.toHaveBeenCalled();
  });
});

function axiosError(status: number) {
  return Object.assign(new Error(`HTTP ${status}`), {
    isAxiosError: true,
    name: "AxiosError",
    response: { status, headers: {}, data: {} },
    toJSON: () => ({}),
  });
}
