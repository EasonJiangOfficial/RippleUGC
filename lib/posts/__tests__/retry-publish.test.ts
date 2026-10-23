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
const mockNotifyCapGaveUp = vi.fn(async (..._a: unknown[]) => ({ ok: true }));
vi.mock("@/lib/notification-service", () => ({
  notifyPublishAutoRetryGaveUp: (...a: unknown[]) => mockNotifyGaveUp(...a),
  notifyCapRetryGaveUp: (...a: unknown[]) => mockNotifyCapGaveUp(...a),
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
  // Seeded PRIOR ERROR PostLog messages (most-recent-first) for the
  // needsReauthAt terminal precheck's classification lookup — separate from
  // postLogs above (which records what THIS call writes).
  priorErrorLogs: [] as Array<{ message: string }>,
  // Every connectedAccount.updateMany call this test run made, for spy-style
  // assertions on the stamp/clear call shape (e.g. "clearNeedsReauth was
  // called on success" even when it's a behavioral no-op).
  connectedAccountUpdateManyCalls: [] as Array<{ where: any; data: any }>,
  // Ordered log of the claim transaction's lock/write operations, used to pin
  // the parent → target lock-acquisition order (deadlock-cycle fix). Each label
  // is pushed by the corresponding prisma mock method below.
  txCalls: [] as string[],
  // When true, the atomic FAILED→PUBLISHING claim reports count 0 — simulating a
  // concurrent claim that won the race between the pre-tx read and this tx. Lets
  // a test exercise the in-tx claim-lost branch (the pre-tx status guard already
  // returns 409 for a target that is non-FAILED at read time, so it never
  // reaches the tx).
  forceClaimLost: false,
  onParentLock: null as (() => void) | null,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    // Lock-only parent read (SELECT "id" FROM "ScheduledPost" ... FOR UPDATE)
    // that the claim tx issues FIRST to establish parent → target lock order.
    // Records "scheduledPost.forUpdate" (or "queryRaw:other" for any other raw
    // query) so tests can pin the acquisition order.
    $queryRaw: async (
      strings: TemplateStringsArray,
      ..._values: unknown[]
    ): Promise<unknown[]> => {
      const sql = Array.from(strings).join(" ");
      store.txCalls.push(
        /ScheduledPost/i.test(sql) && /FOR UPDATE/i.test(sql)
          ? "scheduledPost.forUpdate"
          : "queryRaw:other",
      );
      store.onParentLock?.();
      return store.post ? [{ id: store.post.id, campaignId: store.post.campaignId }] : [];
    },
    scheduledPost: {
      findFirst: async () => store.post,
      update: async () => {
        store.txCalls.push("scheduledPost.update");
        return store.post;
      },
      // The roll-up settle write: a compare-and-set on the previous status
      // (lib/planner/publish-creative-phase.ts writeSettledPostStatus).
      updateMany: async () => {
        store.txCalls.push("scheduledPost.settle");
        return { count: 1 };
      },
    },
    postTarget: {
      findFirst: async () =>
        store.target
          ? { ...store.target, connectedAccount: store.account }
          : null,
      // Backs the REAL scheduleCapRetryIfEligible (lib/posts/cap-retry.ts),
      // exercised for real by the cap-branch tests below so the cadence and the
      // exhausted terminal state are asserted end-to-end, not spy-only.
      findUnique: async () =>
        store.target
          ? {
              status: store.target.status,
              autoRetryCount: store.target.autoRetryCount ?? 0,
              autoRetryAt: store.target.autoRetryAt ?? null,
              providerPostId: store.target.providerPostId ?? null,
              connectedAccount: { provider: store.account?.provider },
            }
          : null,
      updateMany: async ({ where, data }: any) => {
        store.txCalls.push("postTarget.updateMany");
        // Simulate a lost claim race: the target was FAILED at the pre-tx read
        // but a concurrent claim flipped it before this updateMany ran.
        if (store.forceClaimLost) return { count: 0 };
        const t = store.target;
        const idOk = where.id === undefined || t.id === where.id;
        const statusOk =
          where.status === undefined || t.status === where.status;
        if (idOk && statusOk) {
          // Honor Prisma's `{ increment: n }` atomic-update shape so the real
          // cap scheduler's budget bump lands as a NUMBER, not an object.
          const { autoRetryCount, ...rest } = data ?? {};
          Object.assign(t, rest);
          if (autoRetryCount?.increment != null) {
            t.autoRetryCount = (t.autoRetryCount ?? 0) + autoRetryCount.increment;
          }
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
    connectedAccount: {
      update: async () => {
        store.txCalls.push("connectedAccount.update");
        return store.account;
      },
      // Backs stampNeedsReauthIfHardFailure / clearNeedsReauth (lib/posts/
      // needs-reauth.ts), run for real against this mock (not stubbed away)
      // so the stamp/clear/precheck tests below exercise the actual
      // classification + first-detection-wins + no-op-when-already-clear
      // logic, not just a spy assertion. Distinguishes stamp vs clear by
      // `data.needsReauthAt` (a Date for stamp, null for clear) — the two
      // functions never write any other shape.
      updateMany: async ({ where, data }: any) => {
        store.connectedAccountUpdateManyCalls.push({ where, data });
        if (where.id !== store.account.id) return { count: 0 };
        if (data.needsReauthAt === null) {
          if (store.account.needsReauthAt == null) return { count: 0 };
          store.account.needsReauthAt = null;
          return { count: 1 };
        }
        if (store.account.needsReauthAt != null) return { count: 0 };
        store.account.needsReauthAt = data.needsReauthAt;
        return { count: 1 };
      },
    },
    postLog: {
      create: async ({ data }: any) => {
        store.postLogs.push({ level: data.level, message: data.message });
        return {};
      },
      // The exhaustion give-up handler probes for an existing WARN line to
      // dedupe per episode; no prior line in these single-shot tests → write.
      findFirst: async () => null,
      // Backs the needsReauthAt terminal precheck's best-effort classification
      // lookup (most recent ERROR PostLogs for this post). Tests seed
      // store.priorErrorLogs pre-ordered (most-recent-first). Honors
      // `where.message.contains` (account-scoped attribution fix,
      // 2026-07-30) so tests can pin that a sibling target/account's log on
      // the SAME post is correctly excluded, not just that the code compiles.
      findMany: async ({ where }: any = {}) => {
        const needle: string | undefined = where?.message?.contains;
        if (!needle) return store.priorErrorLogs;
        return store.priorErrorLogs.filter((l) => l.message.includes(needle));
      },
    },
    user: { findUnique: async () => ({ adminRole: null }) },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      store.txCalls.push("tx:begin");
      const result = await fn(prisma);
      store.txCalls.push("tx:commit");
      return result;
    },
  };
  return { prisma };
});

import { retryPublishTarget, CANCELLED_RETRY_COPY, TRANSPORT_OWNED_RETRY_COPY } from "@/lib/posts/retry-publish";
import {
  MAX_CAP_AUTO_RETRIES,
  CAP_RETRY_BASE_DELAY_MS,
} from "@/lib/posts/cap-retry";
import {
  TIKTOK_RATE_CAP_MESSAGE,
  TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE,
} from "@/lib/providers/post-for-me";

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
  store.priorErrorLogs = [];
  store.connectedAccountUpdateManyCalls = [];
  store.txCalls = [];
  store.forceClaimLost = false;
  store.onParentLock = null;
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
    needsReauthAt: null,
  };
  store.post = {
    publishTransport: null,
    id: "sp_1",
    userId: "user-1",
    campaignId: null,
    hashtags: null,
    description: "hello",
    video: {
      storagePath: "v/clip.mp4",
      thumbnailPath: null,
      coverImagePath: null,
      coverFrameMs: null,
    },
  };
  store.target = makeTarget();
});

describe("retryPublishTarget — result mapping", () => {
  it("holds a delivered batch sibling without an attached cut, then until approval and reschedule", async () => {
    // This is a non-first original row: no plannedEditRequests points at it.
    const future = new Date(Date.now() + 60 * 60_000);
    store.post = { ...store.post, status: "SCHEDULED", videoId: null, scheduledAt: future,
      reviewDecidedVideoId: null, plannedEditRequests: [],
      batchEditRequest: { id: "batch-1", autoEdit: true, status: "DELIVERED" } };
    const retry = () => retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(await retry()).toMatchObject({ ok: false, status: 409 });
    expect(mockPublishForAccount).not.toHaveBeenCalled();

    store.post.videoId = "cut-1";
    store.post.status = "PENDING_APPROVAL";
    expect(await retry()).toMatchObject({ ok: false, status: 409 });
    store.post.status = "SCHEDULED";
    store.post.reviewDecidedVideoId = "older-cut";
    expect(await retry()).toMatchObject({ ok: false, status: 409 });
    store.post.reviewDecidedVideoId = "cut-1";
    store.post.scheduledAt = new Date(Date.now() - 48 * 60 * 60_000);
    expect(await retry()).toMatchObject({ ok: false, status: 409 });
    expect(mockPublishForAccount).not.toHaveBeenCalled();

    store.post.scheduledAt = future;
    mockPublishForAccount.mockResolvedValue({ platformPostId: "tt_batch" });
    expect(await retry()).toEqual({ ok: true, platformPostId: "tt_batch" });
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
  });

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

  it("409 — a post HANDED OFF to the staff Sheet is never republished", async () => {
    // ⛔ Ripple V2 spec Q4, and the FIFTH path into the publish engine. The
    // worker's `if (post.publishHandoff)` refusal sits BELOW its
    // `job.data.retryTargetId` branch, which returns into THIS function first —
    // so "Post again" (and the retry link in a failure email) reached the
    // provider without ever passing the lock. Its failure mode is the worst one
    // in V2: a human publishes the post from the Sheet, the creator retries the
    // target that failed earlier, and the account posts the same video twice.
    store.post = { ...store.post, publishHandoff: "SHEET_WRITTEN" };
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toMatchObject({ ok: false, status: 409 });
    // 409 specifically: worker/index.ts classifies every 409 from here as a
    // BENIGN conflict (INFO PostLog, not "Retry failed"), which is exactly
    // right — nothing is broken, a human owns this post.
    if (!r.ok) expect(r.error).toMatch(/handed to the team/i);
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    // Refused BEFORE the target is even read, so no claim is taken and nothing
    // is left mid-flight.
    expect(store.target.status).toBe("FAILED");
  });

  it("409 for SHEET_PENDING too — both states mean a human owns the post", async () => {
    store.post = { ...store.post, publishHandoff: "SHEET_PENDING" };
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(mockPublishForAccount).not.toHaveBeenCalled();
  });

  // F2 (boosted posting ended 2026-10-21): a Boosted row with no transport and
  // no handoff used to slip past both checks and go out through PFM.
  it("409 — a Boosted (premiumRail) row is never republished on the normal rail", async () => {
    store.post = { ...store.post, premiumRail: true, publishTransport: null, publishHandoff: null };
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toMatchObject({ ok: false, status: 409 });
    if (!r.ok) expect(r.error).toMatch(/Boosted posting has ended/);
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    expect(store.target.status).toBe("FAILED");
  });

  // Review F5 (2026-10-22): the retirement migration cancels the target-only
  // boosted shapes (premiumRail false) and leaves their FAILED targets FAILED
  // with autoRetryAt set. "Post again", the retry link and the sweep all land
  // here, so a cancelled post must be refused here.
  it("409 — a CANCELLED post is never republished, whichever path asked", async () => {
    store.post = { ...store.post, status: "CANCELLED", premiumRail: false, publishTransport: null };
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toEqual({ ok: false, status: 409, error: CANCELLED_RETRY_COPY });
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    expect(store.target.status).toBe("FAILED");
  });

  it.each([
    ["swelloUseAccountDefaults true", { swelloUseAccountDefaults: true }],
    ["igFacebookCrosspost false", { igFacebookCrosspost: false }],
  ])("409 — a FAILED target with explicit Swello intent (%s) is never replayed on the normal rail", async (_label, intent) => {
    store.target = makeTarget(intent);
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toEqual({ ok: false, status: 409, error: TRANSPORT_OWNED_RETRY_COPY });
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    expect(store.target.status).toBe("FAILED");
  });

  it("a NULL publishHandoff (every row today) retries exactly as before", async () => {
    // The guard must be a no-op for LITE/FREE/ADMIN and for every row that
    // exists in production, or it has broken retry for everyone.
    store.post = { ...store.post, publishHandoff: null };
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "tt_new",
      providerPostId: "sp_pfm_new",
    });
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toEqual({ ok: true, platformPostId: "tt_new" });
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

  /**
   * Production 2026-09-29 (@RagztheYapper): PFM's shared YouTube project ran
   * out of 'Video Uploads per day'. The retry must queue the target for just
   * after the midnight-Pacific reset and tell the creator it goes out on its
   * own, never "retry tomorrow".
   */
  it("YouTube upload quota defers to just after midnight Pacific", async () => {
    store.account = { ...store.account, platform: "YOUTUBE", username: "chan" };
    store.target = makeTarget({
      providerPostId: null,
      autoRetryAt: null,
      youtubePrivacy: "public",
      youtubeMadeForKids: false,
      youtubeTitle: "t",
    });
    mockPublishForAccount.mockRejectedValue(
      new Error(
        "Failed to post to Youtube: Failed to start YouTube resumable upload session: 429 Too Many Requests. Quota exceeded for quota metric 'Video Uploads' and limit 'Video Uploads per day' of service 'youtube.googleapis.com'",
      ),
    );

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 429 });
    expect((r as { error: string }).error).toMatch(/automatically/i);
    expect(store.target.status).toBe("FAILED");
    const nextAt = store.target.autoRetryAt as Date;
    expect(nextAt).toBeInstanceOf(Date);
    const pt = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(nextAt);
    expect(pt).toBe("00:05");
    expect(nextAt.getTime() - Date.now()).toBeLessThanOrEqual(25 * 60 * 60 * 1000);
    expect(
      store.postLogs.some((l) => l.level === "INFO" && /post it automatically/i.test(l.message)),
    ).toBe(true);
    // Not the minutes-cadence transient path.
    expect(mockScheduleTransientRetry).not.toHaveBeenCalled();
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

  /**
   * Owner report 2026-08-15: the same TikTok target failed Aug 13, Aug 14 and
   * Aug 15 while the product promised a ~24h reset and did nothing useful in
   * between. `reached_active_user_cap` is an APP-WIDE distinct-creator quota
   * whose slots free up continuously, so the next attempt belongs MINUTES
   * later, and the copy must not blame the creator's account or promise a
   * reset time.
   */
  it("cap failure queues the next attempt in MINUTES and logs honest, non-blaming copy", async () => {
    store.target = makeTarget({
      providerPostId: null,
      autoRetryCount: 0,
      autoRetryAt: null,
    });
    mockPublishForAccount.mockRejectedValue(
      new Error("reached_active_user_cap: too many posts in 24h"),
    );

    const before = Date.now();
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({
      ok: false,
      status: 429,
      code: "TIKTOK_RATE_CAP",
      error: TIKTOK_RATE_CAP_MESSAGE,
    });

    const nextAt = store.target.autoRetryAt as Date;
    expect(nextAt).toBeInstanceOf(Date);
    const waitMs = nextAt.getTime() - before;
    expect(waitMs).toBeGreaterThan(0);
    expect(waitMs).toBeLessThanOrEqual(CAP_RETRY_BASE_DELAY_MS + 5_000);
    // The whole point: minutes, not a day.
    expect(waitMs).toBeLessThan(60 * 60 * 1000);

    const line = store.postLogs.find(
      (l) => l.level === "INFO" && /posting cap is full/i.test(l.message),
    );
    expect(line).toBeTruthy();
    expect(line!.message).toMatch(/how many creators can post through Ripple/i);
    expect(line!.message).not.toMatch(/reset/i);
    expect(line!.message).not.toMatch(/~24h/i);
  });

  it("at the bound: stops retrying, clears the pending time, and lands an honest terminal state", async () => {
    store.target = makeTarget({
      providerPostId: null,
      autoRetryCount: MAX_CAP_AUTO_RETRIES,
      autoRetryAt: new Date(Date.now() + 60_000),
    });
    mockPublishForAccount.mockRejectedValue(
      new Error("reached_active_user_cap"),
    );

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({
      ok: false,
      status: 429,
      code: "TIKTOK_RATE_CAP",
      error: TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE,
    });
    // Never a state that still claims a retry is coming.
    expect(store.target.autoRetryAt).toBeNull();
    expect(store.target.status).toBe("FAILED");
    // Never a silent give-up: a WARN line naming who has to act, plus one
    // in-app notification.
    const warn = store.postLogs.find(
      (l) =>
        l.level === "WARN" && /Automatic retries have stopped/i.test(l.message),
    );
    expect(warn).toBeTruthy();
    expect(warn!.message).toMatch(/Ripple has to raise it with TikTok/i);
    expect(mockNotifyCapGaveUp).toHaveBeenCalledTimes(1);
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

describe("retryPublishTarget — claim tx lock order (parent → target, no deadlock cycle)", () => {
  it("acquires the PARENT row lock (SELECT ... FOR UPDATE) BEFORE the target claim updateMany", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "tt_new",
      providerPostId: "sp_pfm_new",
    });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r).toEqual({ ok: true, platformPostId: "tt_new" });

    const iBegin = store.txCalls.indexOf("tx:begin");
    const iLock = store.txCalls.indexOf("scheduledPost.forUpdate");
    const iClaim = store.txCalls.indexOf("postTarget.updateMany");
    const iCommit = store.txCalls.indexOf("tx:commit");

    // The parent lock is the FIRST db op inside the tx, and it precedes the
    // child (target) claim. This is the same parent → target order the retarget
    // PATCH tx uses, so the two can never form a deadlock cycle.
    expect(iBegin).toBeGreaterThanOrEqual(0);
    expect(iLock).toBe(iBegin + 1);
    expect(iLock).toBeLessThan(iClaim);
    // Both lock acquisitions happen inside the same transaction.
    expect(iClaim).toBeLessThan(iCommit);
    expect(store.txCalls).not.toContain("queryRaw:other");
  });

  it("on a WON claim, bumps parent.updatedAt and touches the connectedAccount — both INSIDE the tx, both AFTER the claim", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "tt_new",
      providerPostId: "sp_pfm_new",
    });

    await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    const iBegin = store.txCalls.indexOf("tx:begin");
    const iCommit = store.txCalls.indexOf("tx:commit");
    const iClaim = store.txCalls.indexOf("postTarget.updateMany");
    // The parent updatedAt bump is the FIRST scheduledPost.update (a second one
    // is the post-tx roll-up finalStatus write, which must land AFTER commit).
    const iBump = store.txCalls.indexOf("scheduledPost.update");
    const iAcct = store.txCalls.indexOf("connectedAccount.update");

    // Recovery-window bump preserved: still written, still after the claim,
    // still before commit.
    expect(iBump).toBeGreaterThan(iClaim);
    expect(iBump).toBeLessThan(iCommit);
    // dissolveCampaign serialization touch preserved: connectedAccount write is
    // inside the tx.
    expect(iAcct).toBeGreaterThan(iBegin);
    expect(iAcct).toBeLessThan(iCommit);
    // The roll-up finalStatus write (the status compare-and-set) lands after tx.
    const settle = store.txCalls.lastIndexOf("scheduledPost.settle");
    expect(settle).toBeGreaterThan(iCommit);
  });

  it("claim-lost short-circuits AFTER taking the parent lock but WITHOUT the parent updatedAt write or connectedAccount touch", async () => {
    // Target is FAILED at the pre-tx read (passes the status guard), then a
    // concurrent claim wins the race → the in-tx updateMany reports count 0.
    store.target = makeTarget({ status: "FAILED", providerPostId: null });
    store.forceClaimLost = true;

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    // Same 409 claim-lost outcome as before.
    expect(r).toMatchObject({ ok: false, status: 409 });
    if (!r.ok) expect(r.error).toMatch(/can no longer be retried/i);
    expect(mockPublishForAccount).not.toHaveBeenCalled();

    // The parent lock WAS acquired first (order preserved even on the lost race)…
    const iLock = store.txCalls.indexOf("scheduledPost.forUpdate");
    const iClaim = store.txCalls.indexOf("postTarget.updateMany");
    expect(iLock).toBeGreaterThanOrEqual(0);
    expect(iLock).toBeLessThan(iClaim);
    // …but because the lock is a read-only SELECT ... FOR UPDATE, a lost claim
    // commits NO spurious parent updatedAt bump and NO connectedAccount touch.
    expect(store.txCalls).not.toContain("scheduledPost.update");
    expect(store.txCalls).not.toContain("connectedAccount.update");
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

/**
 * needsReauthAt stamp / clear / terminal-precheck (health-sweep #40 follow-
 * up). This was the ONE failure-recording path (of five in the codebase)
 * that never stamped needsReauthAt — a manual "Post again" / email retry-
 * link click against a hard-broken account produced a real, wasted provider
 * call every time. stampNeedsReauthIfHardFailure / clearNeedsReauth run for
 * REAL here (against the mocked prisma above), not as spies, so these tests
 * exercise the actual classification + first-detection-wins logic, not just
 * "was the function called".
 */
describe("retryPublishTarget — needsReauthAt stamp on hard-credential failure", () => {
  const HARD_FAMILIES: Array<[string, string]> = [
    [
      "TikTok dead refresh token (verbatim production string)",
      "Refresh token is invalid or expired.",
    ],
    [
      "Meta session invalidated",
      "Error validating access token: The session has been invalidated",
    ],
  ];

  it.each(HARD_FAMILIES)(
    "stamps needsReauthAt when the retry itself fails with a hard-credential shape: %s",
    async (_label, providerMessage) => {
      store.target = makeTarget({ providerPostId: null });
      mockPublishForAccount.mockRejectedValue(new Error(providerMessage));

      const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

      expect(r).toMatchObject({ ok: false, status: 500 });
      expect(store.target.status).toBe("FAILED");
      expect(store.account.needsReauthAt).toBeInstanceOf(Date);
    },
  );

  it("does NOT stamp needsReauthAt when the retry itself fails with the transient never-granted-Page-permission shape (reclassified 2026-07-29 — no longer a hard credential failure)", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockRejectedValue(
      new Error(
        "Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
      ),
    );

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 500 });
    expect(store.target.status).toBe("FAILED");
    expect(store.account.needsReauthAt).toBeNull();
  });

  it("does NOT stamp needsReauthAt for the TikTok active-creator cap — still auto-retries via the cap branch", async () => {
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
    // Re-armed FAILED so a later retry (after the cap window resets) can
    // succeed — unchanged cap behavior (requirement: don't touch this).
    expect(store.target.status).toBe("FAILED");
    expect(store.account.needsReauthAt).toBeNull();
  });

  it("does NOT stamp needsReauthAt for a transient 5xx — still schedules the bounded auto-retry", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockRejectedValue(axiosError(502));

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 500 });
    expect(store.account.needsReauthAt).toBeNull();
    expect(mockScheduleTransientRetry).toHaveBeenCalledTimes(1);
  });

  it("calls clearNeedsReauth on a successful retry (safe no-op when the account was already healthy)", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "tt_new",
      providerPostId: "sp_pfm_new",
    });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toEqual({ ok: true, platformPostId: "tt_new" });
    const clearCall = store.connectedAccountUpdateManyCalls.find(
      (c) => c.data.needsReauthAt === null,
    );
    expect(clearCall).toBeDefined();
    expect(clearCall?.where).toMatchObject({
      id: "acc_1",
      needsReauthAt: { not: null },
    });
  });
});

describe("retryPublishTarget — terminal precheck when needsReauthAt is already set", () => {
  it("refuses fast (400) without calling the provider, and names the specific failure class", async () => {
    store.account.needsReauthAt = new Date("2026-07-01T00:00:00.000Z");
    store.priorErrorLogs = [
      { message: "[1/1] Failed TIKTOK @alice: Refresh token is invalid or expired." },
    ];
    store.target = makeTarget({ providerPostId: null });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 400 });
    if (!r.ok) expect(r.error).toMatch(/^Reconnect TikTok/);
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    // Never claimed FAILED→PUBLISHING — the precheck returns before the
    // atomic claim transaction runs at all.
    expect(store.target.status).toBe("FAILED");
    expect(store.txCalls).not.toContain("tx:begin");
  });

  it("falls back to a generic-but-actionable message when no classifiable prior ERROR log exists", async () => {
    store.account.needsReauthAt = new Date("2026-07-01T00:00:00.000Z");
    store.priorErrorLogs = [];
    store.target = makeTarget({ providerPostId: null });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 400 });
    if (!r.ok) expect(r.error).toMatch(/^Reconnect TikTok/);
    expect(mockPublishForAccount).not.toHaveBeenCalled();
  });

  it("does NOT block a user who has since reconnected (needsReauthAt cleared before this call)", async () => {
    // Simulates clearNeedsReauth having already run from a completely
    // different code path (e.g. the OAuth reconnect callback) before this
    // retry — retryPublishTarget reads `account` fresh on every call, so it
    // sees needsReauthAt already null here and is never blocked.
    store.account.needsReauthAt = null;
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "tt_new",
      providerPostId: "sp_pfm_new",
    });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toEqual({ ok: true, platformPostId: "tt_new" });
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
  });

  it("does NOT refuse a stale latch whose most-recent error is the transient never-granted-Page-permission shape — it actually retries against the provider (2026-07-29 fix)", async () => {
    // A FAILED Facebook PostTarget whose account was latched by a PRIOR hard
    // failure classification that no longer applies (this message is now
    // advisory, not hard — see session-invalidated.ts). The flag being SET is
    // not proof this retry would fail identically: production shows this
    // exact shape self-heals on ~58% of retries. The precheck must fall
    // through to a REAL publish attempt instead of returning a canned 400.
    store.account = {
      id: "acc_fb_1",
      platform: "FACEBOOK",
      username: "tradingwifniki",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
      needsReauthAt: new Date("2026-07-27T02:02:22.000Z"),
    };
    store.priorErrorLogs = [
      {
        message:
          "[1/1] Failed FACEBOOK @tradingwifniki: Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
      },
    ];
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "fb_new",
      providerPostId: "sp_pfm_new",
    });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    // Actually retried — NOT the 400 stale-latch refusal.
    expect(r).toEqual({ ok: true, platformPostId: "fb_new" });
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
    // A successful retry clears the stale flag (existing clearNeedsReauth
    // wiring — unchanged by this fix), so the account is healthy again.
    expect(store.account.needsReauthAt).toBeNull();
  });

  it("still refuses fast (400) when the most-recent error is a DIFFERENT, genuinely hard credential failure — the guard is narrowed, not removed", async () => {
    store.account = {
      id: "acc_fb_2",
      platform: "FACEBOOK",
      username: "someoneelse",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
      needsReauthAt: new Date("2026-07-27T02:02:22.000Z"),
    };
    store.priorErrorLogs = [
      {
        message:
          "[1/1] Failed FACEBOOK @someoneelse: Error validating access token: The session has been invalidated",
      },
    ];
    store.target = makeTarget({ providerPostId: null });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(mockPublishForAccount).not.toHaveBeenCalled();
  });

  it("does NOT refuse the PRODUCTION-shaped stale latch: the batch summary line sits at index [0] (newest) and the real provider error is at [1] — the hatch must look past the summary line, not just recentErrors[0] (2026-07-29 fix, PR #1168 follow-up)", async () => {
    // This is the EXACT shape worker/index.ts always writes: the per-target
    // failure log first, then summarizePublishOutcome's ERROR-level batch
    // summary a few dozen ms later — so `desc` ordering puts the summary at
    // [0] and the real provider error at [1]. Before this fix,
    // recentErrors[0] was tested directly, which is the summary line — it
    // contains no provider text, so isNeverGrantedPagePermissionMessage(it)
    // is always false and the hatch never opens. Reproduced against
    // production: the hatch opened on 0 of 89 currently-blocked targets.
    store.account = {
      id: "acc_fb_1",
      platform: "FACEBOOK",
      username: "tradingwifniki",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
      needsReauthAt: new Date("2026-07-21T13:02:46.451Z"),
    };
    store.priorErrorLogs = [
      { message: "3/4 target(s) published — 1 failed" },
      {
        message:
          "[4/4] Failed FACEBOOK @tradingwifniki: Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
      },
    ];
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "fb_new",
      providerPostId: "sp_pfm_new",
    });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    // Actually retried — NOT the 400 stale-latch refusal.
    expect(r).toEqual({ ok: true, platformPostId: "fb_new" });
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
    expect(store.account.needsReauthAt).toBeNull();
  });

  it("keeps the hatch CLOSED when the newest REAL (non-summary) error is a genuinely terminal hard-credential failure, even though an OLDER transient never-granted-Page-permission error is further back in the same 10 rows — a naive .some() over all rows would wrongly open this", async () => {
    store.account = {
      id: "acc_fb_3",
      platform: "FACEBOOK",
      username: "latched",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
      needsReauthAt: new Date("2026-07-27T02:02:22.000Z"),
    };
    store.priorErrorLogs = [
      // Newest: batch summary line (skip past it).
      { message: "0/1 target(s) published — 1 failed" },
      // Newest REAL error: a genuinely terminal, hard-credential failure —
      // the account has since latched for real. The hatch must stay CLOSED.
      {
        message:
          "[1/1] Failed FACEBOOK @latched: Error validating access token: The session has been invalidated",
      },
      // Older: the transient never-granted-Page-permission shape from a
      // prior attempt. A `.some()` scan over all 10 rows would incorrectly
      // match this and re-open the hatch on a now-dead credential, wasting a
      // real provider call.
      {
        message:
          "[1/1] Failed FACEBOOK @latched: Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
      },
    ];
    store.target = makeTarget({ providerPostId: null });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    // Still latched — no fall-through retry happened.
    expect(store.account.needsReauthAt).not.toBeNull();
  });

  it("account-scoped attribution (2026-07-30 fix): a SIBLING target's newer, unrelated ERROR on the SAME post does not shadow THIS account's own stale-transient error", async () => {
    // Reproduces the cross-target misattribution finding: PostLog only
    // carries scheduledPostId, not a target/account id, so a post with two
    // targets shares ONE log stream. Facebook target A latched a stale
    // transient never-granted-Page-permission error; Instagram target B on
    // the SAME post later writes an unrelated, genuinely terminal
    // session-invalidated error. Before the fix, "most recent ERROR for this
    // post" picked up B's newer message and refused A's retry outright — even
    // though B's failure has nothing to do with A's account. The fix filters
    // on THIS account's own `${platform} @${username}` label, so B's log can
    // never be selected when classifying A's retry.
    store.account = {
      id: "acc_fb_A",
      platform: "FACEBOOK",
      username: "target-a",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
      needsReauthAt: new Date("2026-07-27T02:02:22.000Z"),
    };
    store.priorErrorLogs = [
      // Newest overall — but belongs to Instagram target B, a DIFFERENT
      // account on the same post. Must be excluded when classifying A.
      {
        message:
          "[2/2] Failed INSTAGRAM @target-b: Error validating access token: The session has been invalidated",
      },
      // A's own (older, but still THIS account's newest) stale-transient log.
      {
        message:
          "[1/2] Failed FACEBOOK @target-a: Any of the pages_read_engagement, pages_manage_metadata, pages_read_user_content, pages_manage_ads, pages_show_list or pages_messaging permission(s) must be granted before impersonating a user's page. (Request failed with status code 400)",
      },
    ];
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "fb_a_new",
      providerPostId: "sp_pfm_new",
    });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    // A's own log is transient — the hatch opens and A actually retries,
    // unaffected by B's newer, unrelated, genuinely-terminal message.
    expect(r).toEqual({ ok: true, platformPostId: "fb_a_new" });
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
    expect(store.account.needsReauthAt).toBeNull();
  });

  it("account-scoped attribution: a sibling target's OLDER genuinely-terminal error does not wrongly latch THIS account when THIS account has no matching log at all", async () => {
    // The inverse direction: target B (Instagram) has a real hard failure;
    // target A (Facebook) on the same post has needsReauthAt set but NO
    // log of its own in the lookback window. Before the fix this could
    // classify A's refusal using B's message (same post, no account filter).
    // After the fix, A gets the generic fallback — never B's specific text.
    store.account = {
      id: "acc_fb_A2",
      platform: "FACEBOOK",
      username: "target-a2",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
      needsReauthAt: new Date("2026-07-27T02:02:22.000Z"),
    };
    store.priorErrorLogs = [
      {
        message:
          "[2/2] Failed INSTAGRAM @target-b2: Error validating access token: The session has been invalidated",
      },
    ];
    store.target = makeTarget({ providerPostId: null });

    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r).toMatchObject({ ok: false, status: 400 });
    if (!r.ok) {
      // Generic fallback, NOT B's Instagram-specific copy.
      expect(r.error).toMatch(/^Reconnect Facebook/);
      expect(r.error).not.toMatch(/session was invalidated/);
    }
    expect(mockPublishForAccount).not.toHaveBeenCalled();
  });
});

// ─── the creator's chosen cover must survive a retry ──────────────────────────
//
// The worker resolves `cover` and passes it to publishForAccount; this path did
// not, so any replay republished with NO cover fields at all — `thumbnail_url`
// and `thumbnail_timestamp_ms` absent, platform picks its own frame, the
// creator's choice silently gone. Every replay lands here: the cap sweep, the
// transient auto-retry, "Post again", the emailed retry link, the worker retry
// job. A cover survived only if the FIRST attempt happened to succeed.

describe("retryPublishTarget — the chosen cover survives the replay", () => {
  it("sends a frame cover", async () => {
    store.post = {
      ...store.post,
      video: {
        storagePath: "v/clip.mp4",
        thumbnailPath: null,
        coverImagePath: null,
        coverFrameMs: 1500,
      },
    };
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({ platformPostId: "tt_new" });

    await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(mockPublishForAccount).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ cover: { frameMs: 1500 } }),
    );
  });

  it("sends an uploaded image cover", async () => {
    store.post = {
      ...store.post,
      video: {
        storagePath: "v/clip.mp4",
        thumbnailPath: null,
        coverImagePath: "covers/user-1/vid.jpg",
        coverFrameMs: null,
      },
    };
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({ platformPostId: "tt_new" });

    await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    const opts = mockPublishForAccount.mock.calls.at(-1)![1] as {
      cover?: { imageUrl?: string };
    };
    expect(opts.cover?.imageUrl).toContain("covers/user-1/vid.jpg");
  });

  it("sends no cover when the creator never chose one", async () => {
    store.target = makeTarget({ providerPostId: null });
    mockPublishForAccount.mockResolvedValue({ platformPostId: "tt_new" });

    await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    // `undefined` is the pre-feature default: send no cover fields at all and
    // let the platform pick. It must NOT become a null or an empty object.
    const opts = mockPublishForAccount.mock.calls.at(-1)![1] as {
      cover?: unknown;
    };
    expect(opts.cover).toBeUndefined();
  });
});


describe("campaign moves invalidate a retry snapshot before any target claim", () => {
  it("restarts all preflight after an atomic same-policy move and publishes once", async () => {
    mockPublishForAccount.mockResolvedValue({ platformPostId: "fresh-retry" });
    store.post = { ...store.post, campaignId: "old-deal" };
    let moves = 0;
    store.onParentLock = () => {
      if (moves++ === 0) store.post = { ...store.post, campaignId: "new-deal" };
    };
    const result = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(result.ok).toBe(true);
    expect(store.txCalls.filter(call => call === "scheduledPost.forUpdate")).toHaveLength(2);
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
    expect(store.target.status).toBe("PUBLISHED");
  });
  it("reruns policy gates after a move and preserves the failed target on refusal", async () => {
    store.post = { ...store.post, campaignId: "old-deal" };
    store.onParentLock = () => { store.post = { ...store.post, campaignId: "new-deal", premiumRail: true }; };
    const result = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(result.ok).toBe(false);
    expect(store.target.status).toBe("FAILED");
    expect(store.txCalls).not.toContain("postTarget.updateMany");
    expect(mockPublishForAccount).not.toHaveBeenCalled();
  });
  it("bounds repeated moves without a claim or provider call", async () => {
    let moves = 0;
    store.post = { ...store.post, campaignId: "deal-0" };
    store.onParentLock = () => { store.post = { ...store.post, campaignId: `deal-${++moves}` }; };
    const result = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(moves).toBe(3);
    expect(store.target.status).toBe("FAILED");
    expect(store.txCalls).not.toContain("postTarget.updateMany");
    expect(mockPublishForAccount).not.toHaveBeenCalled();
  });
});
