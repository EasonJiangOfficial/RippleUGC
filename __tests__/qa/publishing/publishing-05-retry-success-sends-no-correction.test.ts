/**
 * publishing-05 — a target recovered by the retry engine never tells the creator.
 *
 * lib/posts/retry-publish.ts recomputes the parent status itself after a
 * successful retry (PUBLISHED / PARTIALLY_PUBLISHED) and returns; it never
 * calls `runPublishOutcomeEffects` (lib/posts/publish-outcome-effects.ts) —
 * the shared, idempotent helper every OTHER settle site calls (worker
 * settlement, recovery recompute). So the last thing the creator was told
 * about the post is the failure email "Heads up: your post had an issue" and
 * the bell "Post failed to publish. Open it to retry." — and when the manual
 * Retry, the emailed retry link, or the automatic transient/cap sweep then
 * publishes it, no "Post published" bell and no success email follow.
 *
 * Black-box (lane `publishing`, F4 → I6 in the ledger): after
 * "Retry succeeded for INSTAGRAM @qa_publishing_instagram. Post ID: pp000024_0"
 * the outbox holds only `post-failure:<id>` and the Notification table only
 * `post-failed:<id>`; no `post-success:<id>` / `post-published:<id>`.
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
  notifyPostPublished: vi.fn(async () => ({ ok: true })),
  notifyPostFailed: vi.fn(async () => ({ ok: true })),
}));
// Rest param required: the wrapper below forwards `(...a: unknown[])`, and a
// spread into a zero-parameter function is TS2556. The call arguments are still
// asserted through `effects.mock.calls`.
const effects = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));
vi.mock("@/lib/posts/publish-outcome-effects", () => ({ runPublishOutcomeEffects: (...a: unknown[]) => effects(...a) }));
const mockPublishForAccount = vi.hoisted(() => vi.fn());
vi.mock("@/lib/providers", () => ({ publishForAccount: (...a: unknown[]) => mockPublishForAccount(...a) }));
vi.mock("@/lib/providers/post-for-me", async () => {
  const actual = await vi.importActual<typeof import("@/lib/providers/post-for-me")>("@/lib/providers/post-for-me");
  return { ...actual, getPostForMePublishStatus: vi.fn(), findExistingPfmPostByExternalId: vi.fn(async () => null) };
});

const store = vi.hoisted(() => ({ post: null as any, target: null as any, account: null as any }));
vi.mock("@/lib/prisma", () => {
  const prisma = {
    $queryRaw: async () => [],
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    scheduledPost: { findFirst: async () => store.post, update: async () => store.post, updateMany: async () => ({ count: 1 }) },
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
    postLog: { create: async () => ({}), findFirst: async () => null, findMany: async () => [] },
    user: { findUnique: async () => ({ adminRole: null }) },
  };
  return { prisma };
});

import { retryPublishTarget } from "@/lib/posts/retry-publish";

beforeEach(() => {
  vi.clearAllMocks();
  store.account = { id: "acc_1", platform: "INSTAGRAM", username: "alice", provider: "POST_FOR_ME", providerAccountId: "sa_1", disconnectedAt: null, needsReauthAt: null };
  store.post = { id: "sp_1", userId: "user-1", campaignId: null, publishTransport: null, hashtags: null, description: "d", creativePhase: "FILMED", videoId: "v1", editedVideoId: null, publishHandoff: null, video: { storagePath: "v/clip.mp4", thumbnailPath: null, coverImagePath: null, coverFrameMs: null } };
  store.target = { id: "pt_1", scheduledPostId: "sp_1", status: "FAILED", providerPostId: null, platformPostId: null, autoRetryCount: 0, autoRetryAt: null, igTrialReelType: null, tiktokPrivacyLevel: null, youtubePrivacy: null, youtubeMadeForKids: null };
  mockPublishForAccount.mockResolvedValue({ platformPostId: "ig_live", providerPostId: "sp_pfm" });
});

describe("publishing-05: a successful retry must run the shared settlement effects", () => {
  it("calls runPublishOutcomeEffects(postId, PUBLISHED) once the last FAILED target is live", async () => {
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(r.ok).toBe(true);
    expect(store.target.status).toBe("PUBLISHED");
    expect(effects).toHaveBeenCalledWith("sp_1", "PUBLISHED");
  });
});
