/**
 * Tests for the shared retry core (lib/posts/retry-publish.ts).
 *
 * Focus: the TYPED RESULT MAPPING the route + the public retry-link both rely
 * on. The deep concurrency/adoption behavior is already pinned by
 * app/api/posts/__tests__/retry-target-idempotency.test.ts (which exercises
 * this same function through the session route). Here we assert the result
 * shape for each branch the callers switch on:
 *   - ok:true on a fresh publish
 *   - 404 unknown post / target
 *   - 409 non-FAILED target ("Only FAILED targets...")
 *   - 409 PFM still-processing ("still processing")
 *   - 429 + code TIKTOK_RATE_CAP on the cap error
 *   - 500 on a generic publish error
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/storage", () => ({
  getPublicUrl: (p: string) => `https://cdn.example.com/${p}`,
}));
vi.mock("@/lib/publish-guard", () => ({
  verifyTargetCampaignIntact: async () => ({ intact: true }),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: vi.fn(async () => {}),
}));
vi.mock("@/lib/sync/track-published-post", () => ({
  trackPublishedPost: vi.fn(async () => {}),
}));

const mockPublishForAccount = vi.fn();
vi.mock("@/lib/providers", () => ({
  publishForAccount: (...a: unknown[]) => mockPublishForAccount(...a),
}));

const mockGetPostForMePublishStatus = vi.fn();
const mockFindExistingPfmPost = vi.fn();
vi.mock("@/lib/providers/post-for-me", async () => {
  // Keep the real cap-detector + message; stub the network lookups.
  const actual = await vi.importActual<
    typeof import("@/lib/providers/post-for-me")
  >("@/lib/providers/post-for-me");
  return {
    ...actual,
    getPostForMePublishStatus: (...a: unknown[]) =>
      mockGetPostForMePublishStatus(...a),
    findExistingPfmPostByExternalId: (...a: unknown[]) =>
      mockFindExistingPfmPost(...a),
  };
});

const store = vi.hoisted(() => ({
  target: null as any,
  post: null as any,
  account: null as any,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    scheduledPost: {
      findFirst: async () => store.post,
      update: async () => store.post,
    },
    postTarget: {
      findFirst: async () =>
        store.target
          ? { ...store.target, connectedAccount: store.account }
          : null,
      updateMany: async ({ where, data }: any) => {
        const t = store.target;
        const idOk = where.id === undefined || t.id === where.id;
        const statusOk =
          where.status === undefined || t.status === where.status;
        if (idOk && statusOk) {
          Object.assign(t, data);
          return { count: 1 };
        }
        return { count: 0 };
      },
      update: async ({ data }: any) => {
        Object.assign(store.target, data);
        return store.target;
      },
      count: async ({ where }: any) =>
        store.target.scheduledPostId === where.scheduledPostId &&
        store.target.status === where.status
          ? 1
          : 0,
      groupBy: async () => [
        { status: store.target.status, _count: { _all: 1 } },
      ],
    },
    connectedAccount: { update: async () => store.account },
    postLog: { create: async () => ({}) },
    user: { findUnique: async () => ({ adminRole: null }) },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  return { prisma };
});

import { retryPublishTarget } from "@/lib/posts/retry-publish";

function makeTarget(overrides: Record<string, unknown> = {}) {
  return {
    id: "pt_1",
    scheduledPostId: "sp_1",
    status: "FAILED",
    providerPostId: null,
    platformPostId: null,
    publishedAt: null,
    tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    tiktokAllowComment: true,
    tiktokAllowDuet: true,
    tiktokAllowStitch: true,
    tiktokIsBrandOrganic: false,
    tiktokIsBrandedContent: false,
    youtubePrivacy: null,
    youtubeMadeForKids: null,
    youtubeTitle: null,
    youtubeCategoryId: null,
    igTrialReelType: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: no orphaned PFM post exists for this target's external_id, so the
  // dedup guard falls through to a normal (re)publish.
  mockFindExistingPfmPost.mockResolvedValue(null);
  store.account = {
    id: "acc_1",
    platform: "TIKTOK",
    username: "alice",
    provider: "POST_FOR_ME",
    disconnectedAt: null,
  };
  store.post = {
    id: "sp_1",
    userId: "user-1",
    campaignId: null,
    hashtags: null,
    description: "hello",
    video: { storagePath: "v/clip.mp4", thumbnailPath: null },
  };
  store.target = makeTarget();
});

describe("retryPublishTarget — result mapping", () => {
  it("ok:true with platformPostId on a fresh publish", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "tt_new",
      providerPostId: "sp_pfm_new",
    });
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toEqual({ ok: true, platformPostId: "tt_new" });
  });

  it("passes the post description as the required PFM caption for YouTube retries", async () => {
    store.account = {
      ...store.account,
      platform: "YOUTUBE",
      username: "tube",
    };
    store.post = {
      ...store.post,
      description: "YouTube description",
      hashtags: "#tag",
    };
    store.target = makeTarget({
      providerPostId: null,
      youtubeTitle: "Custom title",
      youtubePrivacy: "unlisted",
      youtubeCategoryId: "24",
      youtubeMadeForKids: false,
    });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "yt_new",
      providerPostId: "sp_pfm_yt",
    });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toEqual({ ok: true, platformPostId: "yt_new" });
    const [, options] = mockPublishForAccount.mock.calls[0];
    expect(options).toMatchObject({
      caption: "YouTube description",
      youtube: {
        title: "Custom title #tag",
        privacyStatus: "unlisted",
        categoryId: "24",
        madeForKids: false,
      },
    });
  });

  it("404 when the post is unknown", async () => {
    store.post = null;
    const r = await retryPublishTarget({ postId: "missing", targetId: "pt_1" });
    expect(r).toMatchObject({ ok: false, status: 404 });
  });

  it("404 when the target is unknown", async () => {
    store.target = null;
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "nope" });
    expect(r).toMatchObject({ ok: false, status: 404 });
  });

  it("409 when the target is not FAILED", async () => {
    store.target = makeTarget({ status: "PUBLISHING" });
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toMatchObject({ ok: false, status: 409 });
    if (!r.ok) expect(r.error).toMatch(/Only FAILED targets/i);
    expect(mockPublishForAccount).not.toHaveBeenCalled();
  });

  it("409 when PFM is still processing — leaves the target PUBLISHING (not FAILED)", async () => {
    store.target = makeTarget({ providerPostId: "sp_pfm_pending" });
    mockGetPostForMePublishStatus.mockResolvedValue({ status: "pending" });
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toMatchObject({ ok: false, status: 409 });
    if (!r.ok) expect(r.error).toMatch(/still processing/i);
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    // NOT re-armed FAILED: left PUBLISHING (the atomic claim moved it there) so
    // the recovery cron settles it against PFM — a post that goes live must not
    // be stranded showing FAILED.
    expect(store.target.status).toBe("PUBLISHING");
  });

  it("adopts an orphaned PFM post (lost-response) by external_id instead of re-posting", async () => {
    store.target = makeTarget({ providerPostId: null });
    // A prior POST succeeded on PFM but its response was lost — we never
    // recorded the id. The external_id lookup finds it; it is already published
    // → ADOPT it, never re-post (which would duplicate the live video).
    mockFindExistingPfmPost.mockResolvedValue("sp_orphan");
    mockGetPostForMePublishStatus.mockResolvedValue({
      status: "published",
      platformPostId: "tt_orphan",
    });
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toEqual({ ok: true, platformPostId: "tt_orphan" });
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    expect(store.target.providerPostId).toBe("sp_orphan");
    expect(store.target.status).toBe("PUBLISHED");
  });

  it("429 + code TIKTOK_RATE_CAP on the active-creator cap error", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockRejectedValue(
      new Error("reached_active_user_cap: too many posts in 24h"),
    );
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toMatchObject({
      ok: false,
      status: 429,
      code: "TIKTOK_RATE_CAP",
    });
    // Re-armed FAILED so a later retry (after reset) can succeed.
    expect(store.target.status).toBe("FAILED");
  });

  it("500 on a generic publish error", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockRejectedValue(new Error("boom"));
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toMatchObject({ ok: false, status: 500 });
    if (!r.ok) expect(r.code).toBeUndefined();
  });
});
