/**
 * Tests for `retryPublishTarget` — the engine behind the manual "Post again"
 * button and the email retry link. As of the async-retry change the HTTP route
 * only ENQUEUES (see retry-target-enqueue.test.ts); the actual guarded publish
 * runs in the BullMQ worker via this function. The live-posting hazards it must
 * defend against (user's exact report: "when I hit post again it posts but also
 * posts a duplicate on tiktok / youtube / insta"):
 *
 *   (a) ADOPT, don't re-post. If PFM's POST actually succeeded but our
 *       blocking poll timed out, the target is marked FAILED while the post
 *       is LIVE. A retry must FIRST ask PFM about the stored providerPostId
 *       and, if PFM says "published", adopt that result (PUBLISHED +
 *       platformPostId, trackPublishedPost) instead of POSTing a 2nd live
 *       video. It must also refuse to re-post while PFM says "pending".
 *
 *   (b) ONE publish under concurrent retries. Two near-simultaneous retries
 *       (double-click, or the same post retried on two platforms/tabs at
 *       once) must not both call the provider. The atomic FAILED→PUBLISHING
 *       updateMany claim is the guard: exactly one caller sees count===1, the
 *       loser gets {ok:false,409}.
 *
 * Idempotency note (verified against PFM docs 2026-06-01, "Linking Data with
 * External IDs"): PFM does NOT dedupe on external_id — it is correlation
 * metadata only. So the status-check-before-repost here is the REAL duplicate
 * guard; the deterministic external_id (`post-target-<id>`) is only for
 * traceability. That makes path (a) safety-critical, hence this coverage.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mock surface ────────────────────────────────────────────────────────────

vi.mock("@/lib/storage", () => ({
  getPublicUrl: (p: string) => `https://cdn.example.com/${p}`,
}));

// Campaign integrity always intact for these tests (no campaign attached).
vi.mock("@/lib/publish-guard", () => ({
  verifyTargetCampaignIntact: async () => ({ intact: true }),
}));

vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: vi.fn(),
}));

vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: vi.fn(async () => {}),
}));

const mockTrackPublishedPost = vi.fn((..._a: unknown[]) => Promise.resolve());
vi.mock("@/lib/sync/track-published-post", () => ({
  trackPublishedPost: (...a: unknown[]) => mockTrackPublishedPost(...a),
}));

const mockPublishForAccount = vi.fn();
vi.mock("@/lib/providers", () => ({
  publishForAccount: (...a: unknown[]) => mockPublishForAccount(...a),
}));

const mockGetPostForMePublishStatus = vi.fn();
const mockFindExistingPfmPost = vi.fn(async (..._a: unknown[]) => null);
vi.mock("@/lib/providers/post-for-me", () => ({
  getPostForMePublishStatus: (...a: unknown[]) =>
    mockGetPostForMePublishStatus(...a),
  findExistingPfmPostByExternalId: (...a: unknown[]) =>
    mockFindExistingPfmPost(...a),
  // Pure helpers also imported by retry-publish's catch block. The cap branch
  // is not exercised in this file (no error here matches the cap pattern), so a
  // constant-false detector is correct and keeps definitive failures → 500.
  isTikTokRateCapError: () => false,
  TIKTOK_RATE_CAP_MESSAGE: "TikTok's app-wide posting cap is full right now.",
  TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE:
    "TikTok's app-wide posting cap stayed full; Ripple stopped retrying.",
}));

// ─── Stateful prisma mock ────────────────────────────────────────────────────
//
// The store holds ONE target row. postTarget.updateMany honors its `where`
// (id + status) so the FAILED→PUBLISHING claim is genuinely atomic in the
// mock: the first caller flips FAILED→PUBLISHING and gets count 1; a second
// concurrent caller now sees status PUBLISHING, its `where: { status:
// "FAILED" }` matches nothing, and it gets count 0. This is exactly the
// Postgres single-statement-update semantics retryPublishTarget relies on.

interface TargetRow {
  id: string;
  scheduledPostId: string;
  status: string;
  providerPostId: string | null;
  platformPostId: string | null;
  publishedAt: Date | null;
  tiktokPrivacyLevel: string | null;
  tiktokAllowComment: boolean;
  tiktokAllowDuet: boolean;
  tiktokAllowStitch: boolean;
  tiktokIsBrandOrganic: boolean;
  tiktokIsBrandedContent: boolean;
  youtubePrivacy: string | null;
  youtubeMadeForKids: boolean | null;
  youtubeTitle: string | null;
  youtubeCategoryId: string | null;
  igTrialReelType: string | null;
}

const store = vi.hoisted(() => ({
  target: null as any,
  post: null as any,
  account: null as any,
}));

function makeTarget(overrides: Partial<TargetRow> = {}): TargetRow {
  return {
    id: "pt_1",
    scheduledPostId: "sp_1",
    status: "FAILED",
    providerPostId: null,
    platformPostId: null,
    publishedAt: null,
    tiktokPrivacyLevel: null,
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

vi.mock("@/lib/prisma", () => {
  const prisma = {
    // Lock-only parent read the claim tx issues FIRST (SELECT "id" FROM
    // "ScheduledPost" ... FOR UPDATE) to take the parent row lock before the
    // target claim — the parent → target lock order that prevents a deadlock
    // cycle with the retarget PATCH tx. Returns no rows; the engine ignores them.
    $queryRaw: async () => [],
    scheduledPost: {
      findFirst: async () => store.post,
      update: async () => store.post,
      updateMany: async () => ({ count: 1 }),
    },
    postTarget: {
      findFirst: async () => ({
        ...store.target,
        connectedAccount: store.account,
      }),
      // Atomic claim semantics: only update if the WHERE (id + status) matches.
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
    connectedAccount: {
      update: async () => store.account,
    },
    postLog: {
      create: async () => ({}),
    },
    // Interactive transaction — run the callback against the same mock.
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  return { prisma };
});

import { retryPublishTarget } from "@/lib/posts/retry-publish";
// Real (not mocked) — `shouldLeavePublishing` classifies against this exact class.
import { PfmPublishPendingError } from "@/lib/providers/pfm-errors";

/** Invoke the engine exactly as the worker does for a retry job. */
const run = () => retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

beforeEach(() => {
  vi.clearAllMocks();
  // Default: no orphaned PFM post for this external_id (dedup guard falls
  // through to a normal publish).
  mockFindExistingPfmPost.mockResolvedValue(null);
  store.account = {
    id: "acc_1",
    platform: "TIKTOK",
    username: "alice",
    provider: "POST_FOR_ME",
    disconnectedAt: null,
  };
  store.post = {
    publishTransport: null,
    id: "sp_1",
    userId: "user-1",
    campaignId: null,
    hashtags: null,
    description: "hello",
    video: { storagePath: "v/clip.mp4", thumbnailPath: null },
  };
  store.target = makeTarget({ tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" });
});

describe("retry-target — (a) adopt an already-live PFM post instead of re-posting", () => {
  it("when PFM reports the prior attempt PUBLISHED, adopts it and never calls publishForAccount", async () => {
    // The target failed in our DB only because our poll timed out — PFM
    // actually published it. We stored its providerPostId before polling.
    store.target = makeTarget({
      status: "FAILED",
      providerPostId: "sp_pfm_99",
      tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    });
    mockGetPostForMePublishStatus.mockResolvedValue({
      status: "published",
      platformPostId: "tt_live_123",
    });

    const result = await run();

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`expected ok: ${result.error}`);
    expect(result.platformPostId).toBe("tt_live_123");
    // The whole point: we must NOT POST a second live video.
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    // We adopted the live post: target is PUBLISHED with the platform id.
    expect(store.target.status).toBe("PUBLISHED");
    expect(store.target.platformPostId).toBe("tt_live_123");
    expect(store.target.providerPostId).toBe("sp_pfm_99");
    // And it gets tracked like any other live post (views/earnings).
    expect(mockTrackPublishedPost).toHaveBeenCalledTimes(1);
  });

  it("when PFM reports the prior attempt still pending, refuses to re-post and leaves it PUBLISHING", async () => {
    store.target = makeTarget({
      status: "FAILED",
      providerPostId: "sp_pfm_pending",
      tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    });
    mockGetPostForMePublishStatus.mockResolvedValue({ status: "pending" });

    const result = await run();

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.status).toBe(409);
    expect(result.error).toMatch(/still processing/i);
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    // Left PUBLISHING (NOT re-armed FAILED): the recovery cron settles it
    // against PFM, so a post that goes live is not stranded showing FAILED.
    // Re-posting a still-pending post would duplicate the live video.
    expect(store.target.status).toBe("PUBLISHING");
  });

  it("when PFM reports the prior attempt failed, DOES re-post (fresh publish)", async () => {
    store.target = makeTarget({
      status: "FAILED",
      providerPostId: "sp_pfm_dead",
      tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    });
    mockGetPostForMePublishStatus.mockResolvedValue({
      status: "failed",
      error: "video rejected",
    });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "tt_new_456",
      providerPostId: "sp_pfm_new",
    });

    const result = await run();

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`expected ok: ${result.error}`);
    expect(result.platformPostId).toBe("tt_new_456");
    // A genuinely-dead prior attempt SHOULD be re-published.
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
    expect(store.target.status).toBe("PUBLISHED");
  });

  it("with NO stored providerPostId, skips the status check and publishes fresh", async () => {
    store.target = makeTarget({
      status: "FAILED",
      providerPostId: null,
      tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "tt_first_789",
      providerPostId: "sp_pfm_first",
    });

    const result = await run();
    expect(result.ok).toBe(true);
    // Never had an upstream post to adopt → no status lookup, just publish.
    expect(mockGetPostForMePublishStatus).not.toHaveBeenCalled();
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
  });
});

describe("retry-target — (b) concurrent retries of one target publish only once", () => {
  it("two simultaneous retries → exactly one publishForAccount call, the loser gets 409", async () => {
    // No providerPostId so both go straight for the atomic claim + publish
    // path (isolates the claim race from the adoption path).
    store.target = makeTarget({
      status: "FAILED",
      providerPostId: null,
      tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    });
    // Make the publish slow so both calls are in-flight across the claim.
    mockPublishForAccount.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                platformPostId: "tt_once",
                providerPostId: "sp_once",
              }),
            10,
          ),
        ),
    );

    const [r1, r2] = await Promise.all([run(), run()]);

    // One wins (ok), one loses the claim (409) — never two publishes.
    const winners = [r1, r2].filter((r) => r.ok);
    expect(winners).toHaveLength(1);
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);

    const loser = r1.ok ? r2 : r1;
    expect(loser.ok).toBe(false);
    if (loser.ok) throw new Error("expected a loser");
    expect(loser.status).toBe(409);
    expect(loser.error).toMatch(/no longer be retried/i);
  });

  it("a target already PUBLISHING (not FAILED) is rejected outright — no re-post", async () => {
    // Simulates the worker still mid-flight or a prior retry that claimed it.
    store.target = makeTarget({ status: "PUBLISHING" });

    const result = await run();

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.status).toBe(409);
    expect(result.error).toMatch(/only FAILED targets can be retried/i);
    expect(mockPublishForAccount).not.toHaveBeenCalled();
  });
});

describe("retry-target — (c) Instagram Trial Reels survive a retry (Codex review)", () => {
  // The worker threads PostTarget.igTrialReelType into
  // PublishOptions.instagram. retryPublishTarget must mirror it in BOTH
  // publishForAccount calls, or a failed IG Trial Reel that the user retries
  // silently goes live as a NORMAL reel.
  beforeEach(() => {
    store.account = {
      id: "acc_ig",
      platform: "INSTAGRAM",
      username: "iggy",
      provider: "POST_FOR_ME",
      disconnectedAt: null,
    };
  });

  it("fresh publish path (no providerPostId): passes instagram.trialReelType through", async () => {
    store.target = makeTarget({
      status: "FAILED",
      providerPostId: null,
      igTrialReelType: "manual",
    });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "ig_live_1",
      providerPostId: "sp_pfm_ig_1",
    });

    const result = await run();

    expect(result.ok).toBe(true);
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
    const options = mockPublishForAccount.mock.calls[0][1] as {
      instagram?: { trialReelType?: string };
    };
    expect(options.instagram).toEqual({ trialReelType: "manual" });
  });

  it("PFM-says-failed re-publish path: also passes instagram.trialReelType through", async () => {
    store.target = makeTarget({
      status: "FAILED",
      providerPostId: "sp_pfm_dead_ig",
      igTrialReelType: "performance",
    });
    mockGetPostForMePublishStatus.mockResolvedValue({
      status: "failed",
      error: "video rejected",
    });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "ig_live_2",
      providerPostId: "sp_pfm_ig_2",
    });

    const result = await run();

    expect(result.ok).toBe(true);
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
    const options = mockPublishForAccount.mock.calls[0][1] as {
      instagram?: { trialReelType?: string };
    };
    expect(options.instagram).toEqual({ trialReelType: "performance" });
  });

  it("an IG target WITHOUT a trial flag retries as a normal reel (instagram undefined)", async () => {
    store.target = makeTarget({
      status: "FAILED",
      providerPostId: null,
      igTrialReelType: null,
    });
    mockPublishForAccount.mockResolvedValue({
      platformPostId: "ig_live_3",
      providerPostId: "sp_pfm_ig_3",
    });

    const result = await run();

    expect(result.ok).toBe(true);
    const options = mockPublishForAccount.mock.calls[0][1] as {
      instagram?: unknown;
    };
    expect(options.instagram).toBeUndefined();
  });
});

describe("retry-target — (d) ambiguous error AFTER PFM accepted the post → leave PUBLISHING (no double-post)", () => {
  // Once PFM has accepted the POST (we hold a providerPostId via
  // onProviderPostCreated), an AMBIGUOUS error — a poll-window timeout
  // (PfmPublishPendingError) or a transient 429/5xx — must NOT mark the target
  // FAILED: the post EXISTS upstream, so a FAILED would (a) be the "posted but
  // shows FAILED" bug and (b) let a later manual retry double-post. Leave it
  // PUBLISHING for recoverStuckPublishingTargets() to settle against PFM.
  it("PfmPublishPendingError after onProviderPostCreated → target left PUBLISHING (not FAILED), exactly one publish", async () => {
    store.target = makeTarget({
      status: "FAILED",
      providerPostId: null,
      tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    });
    mockFindExistingPfmPost.mockResolvedValue(null); // no orphan → goes to doPublish
    mockPublishForAccount.mockImplementation(
      async (_account: unknown, opts: any) => {
        // PFM accepted the post — we persist its id — then our poll times out.
        await opts.onProviderPostCreated("pfm_new_99");
        throw new PfmPublishPendingError("poll window elapsed");
      },
    );

    const result = await run();

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.status).toBe(409);
    // The atomic claim set PUBLISHING; the leave-PUBLISHING path returns WITHOUT
    // the FAILED update — so the target stays PUBLISHING for the recovery cron.
    expect(store.target.status).toBe("PUBLISHING");
    expect(store.target.status).not.toBe("FAILED");
    // PFM already has the post — never POST a second one.
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
  });

  it("a DEFINITIVE (non-retryable) error after acceptance → target IS marked FAILED, status 500", async () => {
    store.target = makeTarget({
      status: "FAILED",
      providerPostId: null,
      tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
    });
    mockFindExistingPfmPost.mockResolvedValue(null);
    mockPublishForAccount.mockImplementation(
      async (_account: unknown, opts: any) => {
        await opts.onProviderPostCreated("pfm_new_x");
        // A plain Error is non-axios → isRetryablePfmError=false →
        // shouldLeavePublishing=false → this is a DEFINITIVE failure → FAILED.
        throw new Error("hard fail");
      },
    );

    const result = await run();

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.status).toBe(500);
    expect(store.target.status).toBe("FAILED");
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
  });
});
