/**
 * Tests for POST /api/posts/[id]/retry-target — the manual "Post again" path.
 *
 * This route is the user's escape hatch when a target shows FAILED. The
 * live-posting hazards it must defend against (user's exact report: "when I
 * hit post again it posts but also posts a duplicate on tiktok / youtube /
 * insta"):
 *
 *   (a) ADOPT, don't re-post. If PFM's POST actually succeeded but our
 *       blocking poll timed out, the target is marked FAILED while the post
 *       is LIVE. A retry must FIRST ask PFM about the stored providerPostId
 *       and, if PFM says "published", adopt that result (PUBLISHED +
 *       platformPostId, trackPublishedPost) instead of POSTing a 2nd live
 *       video. It must also refuse to re-post while PFM says "pending".
 *       (route.ts: getPostForMePublishStatus branch, ~lines 215-234.)
 *
 *   (b) ONE publish under concurrent retries. Two near-simultaneous retries
 *       (double-click, or the same post retried on two platforms/tabs at
 *       once) must not both call the provider. The atomic FAILED→PUBLISHING
 *       updateMany claim (route.ts ~lines 119-126) is the guard: exactly one
 *       caller sees count===1, the loser gets a 409.
 *
 * Idempotency note (verified against PFM docs 2026-06-01, "Linking Data with
 * External IDs"): PFM does NOT dedupe on external_id — it is correlation
 * metadata only. So the status-check-before-repost here is the REAL duplicate
 * guard; the deterministic external_id (`post-target-<id>`) is only for
 * traceability. That makes path (a) safety-critical, hence this coverage.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Mock surface ────────────────────────────────────────────────────────────

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

// Rate limit always allows in these tests.
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));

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
const mockFindExistingPfmPost = vi.fn(async () => null);
vi.mock("@/lib/providers/post-for-me", () => ({
  getPostForMePublishStatus: (...a: unknown[]) =>
    mockGetPostForMePublishStatus(...a),
  findExistingPfmPostByExternalId: (...a: unknown[]) =>
    mockFindExistingPfmPost(...a),
}));

// ─── Stateful prisma mock ────────────────────────────────────────────────────
//
// The store holds ONE target row. postTarget.updateMany honors its `where`
// (id + status) so the FAILED→PUBLISHING claim is genuinely atomic in the
// mock: the first caller flips FAILED→PUBLISHING and gets count 1; a second
// concurrent caller now sees status PUBLISHING, its `where: { status:
// "FAILED" }` matches nothing, and it gets count 0. This is exactly the
// Postgres single-statement-update semantics the route relies on.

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
    scheduledPost: {
      findFirst: async () => store.post,
      update: async () => store.post,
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

import { POST } from "../[id]/retry-target/route";

function req(): NextRequest {
  return new NextRequest("http://localhost/api/posts/sp_1/retry-target", {
    method: "POST",
    body: JSON.stringify({ targetId: "pt_1" }),
  });
}

const params = Promise.resolve({ id: "sp_1" });

beforeEach(() => {
  vi.clearAllMocks();
  // Default: no orphaned PFM post for this external_id (dedup guard falls
  // through to a normal publish).
  mockFindExistingPfmPost.mockResolvedValue(null);
  mockRequireSession.mockResolvedValue({ userId: "user-1", error: null });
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

    const res = await POST(req(), { params });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toMatchObject({ ok: true, platformPostId: "tt_live_123" });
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

    const res = await POST(req(), { params });
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.error).toMatch(/still processing/i);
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

    const res = await POST(req(), { params });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.platformPostId).toBe("tt_new_456");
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

    const res = await POST(req(), { params });
    expect(res.status).toBe(200);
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
    // Make the publish slow so both requests are in-flight across the claim.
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

    const [r1, r2] = await Promise.all([
      POST(req(), { params }),
      POST(req(), { params }),
    ]);
    const statuses = [r1.status, r2.status].sort();

    // One wins (200), one loses the claim (409) — never two publishes.
    expect(statuses).toEqual([200, 409]);
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);

    const loser = r1.status === 409 ? r1 : r2;
    const loserJson = await loser.json();
    expect(loserJson.error).toMatch(/no longer be retried/i);
  });

  it("a target already PUBLISHING (not FAILED) is rejected outright — no re-post", async () => {
    // Simulates the worker still mid-flight or a prior retry that claimed it.
    store.target = makeTarget({ status: "PUBLISHING" });

    const res = await POST(req(), { params });
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.error).toMatch(/only FAILED targets can be retried/i);
    expect(mockPublishForAccount).not.toHaveBeenCalled();
  });
});

describe("retry-target — (c) Instagram Trial Reels survive a retry (Codex review)", () => {
  // The worker threads PostTarget.igTrialReelType into
  // PublishOptions.instagram (worker/index.ts ~L875). The retry route must
  // mirror it in BOTH publishForAccount calls, or a failed IG Trial Reel
  // that the user retries silently goes live as a NORMAL reel.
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

    const res = await POST(req(), { params });

    expect(res.status).toBe(200);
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

    const res = await POST(req(), { params });

    expect(res.status).toBe(200);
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

    const res = await POST(req(), { params });

    expect(res.status).toBe(200);
    const options = mockPublishForAccount.mock.calls[0][1] as {
      instagram?: unknown;
    };
    expect(options.instagram).toBeUndefined();
  });
});
