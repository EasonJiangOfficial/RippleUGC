/**
 * publishing-02 — the retry engine posts a held post's RAW clips.
 *
 * worker/index.ts holds a row whose creativePhase is EDITING (editorHoldReason)
 * and never publishes it; lib/posts/retry-publish.ts runs none of those gates.
 * The transient auto-retry sweep (lib/posts/cap-retry-sweep.ts) calls
 * retryPublishTarget directly, so a FAILED target on a post that was since sent
 * to an editor is republished with the raw footage while the worker refuses the
 * same row.
 *
 * Black-box repro (lane `publishing`): stub pfm.publishStatus=500 → target
 * FAILED + autoRetryAt (+10 min); set creativePhase=EDITING; disarm; run
 * recoverCapDeferredTargets(now+12min) → the stub records a NEW create for
 * `post-target-<id>` and the target is PUBLISHED. See the ledger, I6.
 *
 * Also asserts the YouTube category default: the worker sends
 * DEFAULT_YOUTUBE_CATEGORY_ID ("24") for a null youtubeCategoryId, the retry
 * sends "22" (F17).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://cdn.example.com/${p}` }));
vi.mock("@/lib/publish-guard", () => ({ verifyTargetCampaignIntact: async () => ({ intact: true }) }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/matching/link-scheduled", () => ({ linkFromScheduledPosts: vi.fn(async () => {}) }));
vi.mock("@/lib/sync/track-published-post", () => ({ trackPublishedPost: vi.fn(async () => {}) }));
vi.mock("@/lib/notification-service", () => ({
  notifyPublishAutoRetryGaveUp: vi.fn(async () => ({ ok: true })),
  notifyCapRetryGaveUp: vi.fn(async () => ({ ok: true })),
}));
const mockPublishForAccount = vi.hoisted(() => vi.fn());
vi.mock("@/lib/providers", () => ({ publishForAccount: (...a: unknown[]) => mockPublishForAccount(...a) }));
vi.mock("@/lib/providers/post-for-me", async () => {
  const actual = await vi.importActual<typeof import("@/lib/providers/post-for-me")>("@/lib/providers/post-for-me");
  return { ...actual, getPostForMePublishStatus: vi.fn(), findExistingPfmPostByExternalId: vi.fn(async () => null) };
});

const store = vi.hoisted(() => ({ post: null as any, target: null as any, account: null as any, logs: [] as string[] }));
vi.mock("@/lib/prisma", () => {
  const prisma = {
    $queryRaw: async () => [],
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    scheduledPost: { findFirst: async () => store.post, update: async () => store.post },
    postTarget: {
      findFirst: async () => ({ ...store.target, connectedAccount: store.account }),
      findUnique: async () => store.target,
      updateMany: async ({ where, data }: any) => {
        if (where.status && store.target.status !== where.status) return { count: 0 };
        Object.assign(store.target, data);
        return { count: 1 };
      },
      update: async ({ data }: any) => Object.assign(store.target, data),
      count: async () => 1,
      groupBy: async () => [{ status: store.target.status, _count: { _all: 1 } }],
    },
    connectedAccount: { update: async () => store.account, updateMany: async () => ({ count: 0 }) },
    postLog: {
      create: async ({ data }: any) => { store.logs.push(`${data.level} ${data.message}`); return {}; },
      findFirst: async () => null,
      findMany: async () => [],
    },
    user: { findUnique: async () => ({ adminRole: null }) },
  };
  return { prisma };
});

import { retryPublishTarget } from "@/lib/posts/retry-publish";
import { editorHoldReason } from "@/lib/posts/editor-hold";
import { DEFAULT_YOUTUBE_CATEGORY_ID } from "@/lib/youtube/categories";

beforeEach(() => {
  vi.clearAllMocks();
  store.logs = [];
  store.account = { id: "acc_1", platform: "INSTAGRAM", username: "alice", provider: "POST_FOR_ME", providerAccountId: "sa_1", disconnectedAt: null, needsReauthAt: null };
  store.post = {
    // A real row always carries `publishTransport` (null = native publishing).
    // a60969233 (#1637) made retryPublishTarget refuse anything but an exact
    // null, so a fixture without the column answered the transport-owned 409
    // before any hold below was ever evaluated.
    id: "sp_1", userId: "user-1", campaignId: null, publishTransport: null, hashtags: null, description: "raw clips",
    // Out at the editor = the named job's claim clock (2026-10-13); the
    // Editing column alone is a planner label.
    creativePhase: "EDITING", editClaimDueAt: new Date("2099-01-01T00:00:00Z"), videoId: "raw-clips", editedVideoId: null, publishHandoff: null,
    video: { storagePath: "v/raw-clips.mov", thumbnailPath: null, coverImagePath: null, coverFrameMs: null },
  };
  store.target = { id: "pt_1", scheduledPostId: "sp_1", status: "FAILED", providerPostId: null, platformPostId: null, autoRetryCount: 1, autoRetryAt: null, igTrialReelType: null, youtubeCategoryId: null, youtubePrivacy: "public", youtubeMadeForKids: false, youtubeTitle: "t", tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" };
  mockPublishForAccount.mockResolvedValue({ platformPostId: "ig_live", providerPostId: "sp_pfm" });
});

describe("publishing-02: retryPublishTarget must honour the editor hold the worker honours", () => {
  it("refuses a FAILED target on a post that is out at the editor (claim clock set)", async () => {
    expect(editorHoldReason(store.post)).not.toBeNull(); // the worker would hold this row
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    expect(r.ok).toBe(false);
    expect(store.target.status).toBe("FAILED");
  });

  it("refuses when the editor delivered a cut the creator has not chosen yet", async () => {
    store.post = { ...store.post, creativePhase: "FEEDBACK", editClaimDueAt: null, editedVideoId: "the-cut", videoId: "raw-clips" };
    expect(editorHoldReason(store.post)).not.toBeNull();
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    expect(r.ok).toBe(false);
  });

  it("F17: a legacy YouTube target with no category retries in the same category the worker uses", async () => {
    store.post = { ...store.post, creativePhase: "FILMED", editClaimDueAt: null };
    store.account = { ...store.account, platform: "YOUTUBE", username: "tube" };
    await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
    const opts = mockPublishForAccount.mock.calls[0][1] as { youtube?: { categoryId: string } };
    expect(opts.youtube?.categoryId).toBe(DEFAULT_YOUTUBE_CATEGORY_ID);
  });
});
