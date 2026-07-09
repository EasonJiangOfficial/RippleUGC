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

// Stub the transient-retry SCHEDULER (a DB write) but keep the REAL
// isTransientPublishError so the 5xx-vs-4xx classification under test is the
// production one.
const mockScheduleTransientRetry = vi.fn();
vi.mock("@/lib/posts/transient-retry", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/posts/transient-retry")
  >("@/lib/posts/transient-retry");
  return {
    ...actual,
    scheduleTransientRetryIfEligible: (...a: unknown[]) =>
      mockScheduleTransientRetry(...a),
  };
});

const mockNotifyGaveUp = vi.fn(async (..._a: unknown[]) => ({ ok: true }));
vi.mock("@/lib/notification-service", () => ({
  notifyPublishAutoRetryGaveUp: (...a: unknown[]) => mockNotifyGaveUp(...a),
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
  postLogs: [] as Array<{ level: string; message: string }>,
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
    postLog: {
      create: async ({ data }: any) => {
        store.postLogs.push({ level: data.level, message: data.message });
        return {};
      },
      // The exhaustion give-up handler probes for an existing WARN line to
      // dedupe per episode; no prior line in these single-shot tests → write.
      findFirst: async () => null,
    },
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
  store.postLogs = [];
  mockScheduleTransientRetry.mockResolvedValue({
    scheduled: true,
    nextAt: new Date(Date.now() + 10 * 60 * 1000),
    exhausted: false,
  });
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

  it("500 on a generic publish error — and no auto-retry for a non-axios error", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockRejectedValue(new Error("boom"));
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toMatchObject({ ok: false, status: 500 });
    if (!r.ok) expect(r.code).toBeUndefined();
    // Our own invariants / content rejections are not transient — never scheduled.
    expect(mockScheduleTransientRetry).not.toHaveBeenCalled();
  });
});

/** Shape axios errors the way the real PFM client surfaces them. */
function axiosError(status: number) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    name: "AxiosError",
    response: { status, headers: {}, data: {} },
    toJSON: () => ({}),
  });
}

describe("retryPublishTarget — transient (5xx/network) auto-retry", () => {
  it("schedules a bounded auto-retry and tells the creator when the publish 502s", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockRejectedValue(axiosError(502));

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 500 });
    // Re-armed FAILED so the sweep's replay can claim FAILED→PUBLISHING.
    expect(store.target.status).toBe("FAILED");
    expect(mockScheduleTransientRetry).toHaveBeenCalledTimes(1);
    expect(mockScheduleTransientRetry).toHaveBeenCalledWith("pt_1");
    // Activity Log tells the creator it will self-heal (~10 min out).
    const info = store.postLogs.find(
      (l) => l.level === "INFO" && /retry automatically in ~\d+ min/.test(l.message),
    );
    expect(info).toBeDefined();
    expect(mockNotifyGaveUp).not.toHaveBeenCalled();
  });

  it("does NOT schedule an auto-retry on a permanent 4xx (validation/auth)", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockRejectedValue(axiosError(400));

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 500 });
    expect(store.target.status).toBe("FAILED");
    expect(mockScheduleTransientRetry).not.toHaveBeenCalled();
    expect(mockNotifyGaveUp).not.toHaveBeenCalled();
  });

  it("notifies the creator once when the auto-retry budget is exhausted and the provider still 5xxs", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockRejectedValue(axiosError(503));
    mockScheduleTransientRetry.mockResolvedValue({
      scheduled: false,
      nextAt: null,
      exhausted: true,
    });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 500 });
    expect(store.target.status).toBe("FAILED");
    expect(mockNotifyGaveUp).toHaveBeenCalledTimes(1);
    expect(mockNotifyGaveUp).toHaveBeenCalledWith({
      userId: "user-1",
      postId: "sp_1",
      targetId: "pt_1",
    });
    const warn = store.postLogs.find(
      (l) => l.level === "WARN" && /automatic retries are exhausted/i.test(l.message),
    );
    expect(warn).toBeDefined();
  });

  it("a transient 5xx AFTER PFM accepted the post is left PUBLISHING — never FAILED, never auto-retry-scheduled", async () => {
    store.target = makeTarget({ providerPostId: null });
    // The provider accepted the create (onProviderPostCreated fired), then the
    // poll hit a 502 — ambiguous: the post may be live. Must defer to the
    // reconciliation cron, NOT to the transient auto-retry.
    mockPublishForAccount.mockImplementation(async (_acct: any, opts: any) => {
      await opts.onProviderPostCreated?.("sp_pfm_accepted");
      throw axiosError(502);
    });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(store.target.status).toBe("PUBLISHING");
    expect(mockScheduleTransientRetry).not.toHaveBeenCalled();
  });
});
