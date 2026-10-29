/**
 * publishing-08 — a BATCHED post stores the .mp4 where every other path stores
 * the thumbnail, so every surface that renders `PlatformPost.mediaUrl` as an
 * <img> shows a placeholder for it.
 *
 * Four of the five PUBLISHED writers pass the video's THUMBNAIL:
 *   worker/index.ts:1461      mediaUrl: post.video?.thumbnailPath ? getPublicUrl(...) : null
 *   lib/posts/retry-publish.ts:640    the same expression
 *   lib/sheets/handoff-writeback.ts   permalink + thumbnail
 * The batch writer passes the VIDEO url:
 *   lib/posting/batch-publish.ts:538  mediaUrl: videoUrl
 * and `videoUrl` is the S3 object the publish job just sent to Post-for-Me.
 *
 * `PlatformPost.mediaUrl` is consumed as an image source — components/campaigns/
 * ManualMatchPanel.tsx:1630/1829/2459 feed it to `<PostThumbnail src=…>`, whose
 * fallback is a grey Eye placeholder. Batch eligibility is exactly "two or more
 * PFM accounts on DIFFERENT platforms" (lib/posting/batch-eligibility.ts), i.e.
 * the ordinary IG + TikTok creator, so this is the common case, not the corner.
 *
 * Black-box, lane `publishing` (b2.log, G1): one post to IG + TikTok + YouTube
 * produced ONE stub create with external_id `post-batch-<id>` and two
 * PlatformPost rows whose mediaUrl is
 * `https://ripple-qa.s3.us-east-1.amazonaws.com/videos/…/qa-pub-r2v4.mp4`,
 * while the single-target post published a minute earlier (F2) has
 * `mediaUrl: null` — the thumbnail expression, with no thumbnail on the row.
 *
 * The assertion below is the invariant the other four writers share: the batch
 * path must hand `trackPublishedPost` the same media reference the per-target
 * path does — the thumbnail when there is one, null when there is not — never
 * the video object.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectedAccount, Platform } from "@prisma/client";
import type { DemuxedBatchResult } from "@/lib/providers/pfm-batch";

const mocks = vi.hoisted(() => ({
  publishBatchPostForMe: vi.fn(),
  findExistingPfmPostByExternalId: vi.fn(async (): Promise<string | null> => null),
  refreshAccountToken: vi.fn(),
  verifyTargetCampaignIntact: vi.fn(),
  trackPublishedPost: vi.fn(),
  scheduleCapRetryIfEligible: vi.fn(),
  store: { targets: [] as Record<string, unknown>[], accounts: [] as Record<string, unknown>[] },
}));

vi.mock("@/lib/providers/post-for-me", () => ({
  publishBatchPostForMe: (...a: unknown[]) => mocks.publishBatchPostForMe(...a),
  findExistingPfmPostByExternalId: () => mocks.findExistingPfmPostByExternalId(),
  isTikTokRateCapError: () => false,
}));
vi.mock("@/lib/token-refresh", () => ({
  refreshAccountToken: (...a: unknown[]) => mocks.refreshAccountToken(...a),
}));
vi.mock("@/lib/publish-guard", () => ({
  verifyTargetCampaignIntact: (...a: unknown[]) => mocks.verifyTargetCampaignIntact(...a),
}));
vi.mock("@/lib/sync/track-published-post", () => ({
  trackPublishedPost: (...a: unknown[]) => mocks.trackPublishedPost(...a),
}));
vi.mock("@/lib/posts/cap-retry", () => ({
  scheduleCapRetryIfEligible: (...a: unknown[]) => mocks.scheduleCapRetryIfEligible(...a),
}));
vi.mock("@/lib/prisma", () => {
  const store = mocks.store;
  const prisma = {
    postTarget: {
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const t = store.targets.find((x) => x.id === where.id);
        if (t) Object.assign(t, data);
        return t;
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const ids = (where.id as { in?: string[] })?.in;
        const matched = store.targets.filter((t) => (!ids || ids.includes(t.id as string)));
        for (const t of matched) Object.assign(t, data);
        return { count: matched.length };
      },
    },
    connectedAccount: {
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const a = store.accounts.find((x) => x.id === where.id);
        if (a) Object.assign(a, data);
        return a;
      },
      findUnique: async ({ where }: { where: { id: string } }) => {
        const a = store.accounts.find((x) => x.id === where.id);
        return a ? { accessToken: a.accessToken } : null;
      },
      updateMany: async () => ({ count: 0 }),
    },
    // #1849's assertPublishContextCurrent row-locks the post via $queryRaw. No
    // row back = no deal move, which is this fixture (it never moves deals).
    $queryRaw: async () => [],
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  return { prisma };
});

import { publishBatchForPost } from "@/lib/posting/batch-publish";

const VIDEO_URL = "https://cdn.example.com/videos/u1/clip.mp4";

function makeAccount(platform: Platform): ConnectedAccount {
  return {
    id: `acc_${platform.toLowerCase()}`,
    userId: "user_1",
    campaignId: null,
    platform,
    username: platform.toLowerCase(),
    accessToken: "enc",
    refreshToken: null,
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
    providerAccountId: `sa_${platform.toLowerCase()}`,
    disconnectedAt: null,
    needsReauthAt: null,
  } as unknown as ConnectedAccount;
}

function makeTarget(account: ConnectedAccount): Record<string, unknown> {
  return {
    id: `pt_${account.id}`,
    scheduledPostId: "post_1",
    connectedAccountId: account.id,
    connectedAccount: account,
    platformPostId: null,
    providerPostId: null,
    status: "SCHEDULED",
    publishedAt: null,
    autoRetryAt: null,
    autoRetryCount: 0,
    tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    tiktokAllowComment: true,
    tiktokAllowDuet: false,
    tiktokAllowStitch: true,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    youtubeTitle: "T",
    youtubePrivacy: "public",
    youtubeCategoryId: "24",
    youtubeMadeForKids: false,
    igTrialReelType: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  const accounts = (["INSTAGRAM", "TIKTOK"] as Platform[]).map(makeAccount);
  mocks.store.accounts = accounts as unknown as Record<string, unknown>[];
  mocks.store.targets = accounts.map(makeTarget);
  mocks.refreshAccountToken.mockResolvedValue(undefined);
  mocks.verifyTargetCampaignIntact.mockResolvedValue({ intact: true });
  mocks.trackPublishedPost.mockResolvedValue({ platformPostRowId: "pp_1" });
  const results = new Map<string, DemuxedBatchResult>([
    ["sa_instagram", { success: true, platformPostId: "ig_1" }],
    ["sa_tiktok", { success: true, platformPostId: "tt_1" }],
  ]);
  mocks.publishBatchPostForMe.mockImplementation(
    async (params: { onProviderPostCreated?: (id: string) => Promise<void> }) => {
      await params.onProviderPostCreated?.("pfm_batch_1");
      return { providerPostId: "pfm_batch_1", results };
    },
  );
});

describe("publishing-08 — the batch path's PlatformPost.mediaUrl", () => {
  it("must not be the video object: every other PUBLISHED writer stores the thumbnail", async () => {
    await publishBatchForPost({
      post: { id: "post_1", userId: "user_1", campaignId: null, user: { adminRole: null } },
      targets: mocks.store.targets as never,
      videoUrl: VIDEO_URL,
      finalCaption: "caption",
      postDescription: "caption",
      campaignDefaultHashtags: null,
      log: vi.fn(async () => {}),
    } as never);

    expect(mocks.trackPublishedPost).toHaveBeenCalledTimes(2);
    const mediaUrls = mocks.trackPublishedPost.mock.calls.map(
      (c) => (c[0] as { mediaUrl?: string | null }).mediaUrl,
    );

    // The defect: both rows carry the .mp4 the publish job just sent to PFM.
    // ManualMatchPanel renders this through <PostThumbnail src=…>, so the card
    // falls to its grey placeholder for every batched post.
    for (const url of mediaUrls) {
      expect(
        url,
        "batch-publish.ts:538 passes `mediaUrl: videoUrl` — the video, not the thumbnail",
      ).not.toBe(VIDEO_URL);
    }
  });
});
