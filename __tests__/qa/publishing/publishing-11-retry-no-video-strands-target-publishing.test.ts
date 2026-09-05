/**
 * publishing-11 — clicking Retry on a post whose video was removed strands the
 * target at PUBLISHING for ten minutes, and the recovery line then blames the
 * worker for it.
 *
 * `retryPublishTarget` claims the target FAILED → PUBLISHING inside the
 * parent's FOR UPDATE transaction (lib/posts/retry-publish.ts:356-410), and
 * only AFTER that transaction commits does it check the video:
 *
 *     // A FAILED target implies the post already attempted publishing, so it
 *     // must have a video. Guard the nullable access with a clear 409.
 *     if (!post.video) { return { ok: false, status: 409, error: "This post
 *       has no video attached. Finish setting it up in the slideout before
 *       retrying." }; }                                    // :435-445
 *
 * There is no rollback on that branch, so the claim stands. `post.video` was
 * already read at the top of the handler, so this is not a race — the row is
 * known to be videoless before the claim is taken.
 *
 * WHAT THE USER SEES (measured, lane `publishing`, b3.log, I4):
 *   POST /api/posts/<id>/retry-target  → 202 {"ok":true,"status":"queued"}
 *   23:33:33  INFO  Retry skipped for target pt: This post has no video
 *                   attached. Finish setting it up in the slideout before
 *                   retrying. (status 409)
 *   … target PUBLISHING, providerPostId null, parent pinned PUBLISHING by
 *     derivePublishStatus's in-flight-first rule — the planner reads "posting…"
 *   +10 min, recoverStuckPublishingTargetsWithoutProviderId:
 *   ERROR  Recovered stuck INSTAGRAM @qa_publishing_instagram — was PUBLISHING
 *          with no provider post id (worker likely crashed before posting).
 *          Marked FAILED so it can be retried.
 *
 * So the API says "queued", the planner says "posting…" for ten minutes for a
 * post that was never going to be posted, and the ERROR line the creator ends
 * up with names a worker crash that did not happen.
 *
 * Repro: publish with `pfm.publishStatus=500` so the target lands FAILED;
 * `prisma.scheduledPost.update({ data: { videoId: null } })`; POST
 * `/api/posts/<id>/retry-target` with that targetId; read the PostTarget.
 *
 * The invariant: a refusal must not leave a claim behind. Either the video
 * check runs before the claim, or the 409 branch reverts PUBLISHING → FAILED.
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
vi.mock("@/lib/providers", () => ({
  publishForAccount: (...a: unknown[]) => mockPublishForAccount(...a),
}));
vi.mock("@/lib/providers/post-for-me", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/providers/post-for-me")>(
      "@/lib/providers/post-for-me",
    );
  return {
    ...actual,
    getPostForMePublishStatus: vi.fn(),
    findExistingPfmPostByExternalId: vi.fn(async () => null),
  };
});

const store = vi.hoisted(() => ({
  post: null as Record<string, unknown> | null,
  target: null as Record<string, unknown> | null,
  account: null as Record<string, unknown> | null,
  logs: [] as string[],
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    $queryRaw: async () => [],
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    scheduledPost: { findFirst: async () => store.post, update: async () => store.post },
    postTarget: {
      findFirst: async () => ({ ...store.target, connectedAccount: store.account }),
      findUnique: async () => store.target,
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (where.status && store.target!.status !== where.status) return { count: 0 };
        Object.assign(store.target!, data);
        return { count: 1 };
      },
      update: async ({ data }: { data: Record<string, unknown> }) =>
        Object.assign(store.target!, data),
      count: async () => 1,
      groupBy: async () => [{ status: store.target!.status, _count: { _all: 1 } }],
    },
    connectedAccount: { update: async () => store.account, updateMany: async () => ({ count: 0 }) },
    postLog: {
      create: async ({ data }: { data: { level: string; message: string } }) => {
        store.logs.push(`${data.level} ${data.message}`);
        return {};
      },
      findFirst: async () => null,
      findMany: async () => [],
    },
    user: { findUnique: async () => ({ adminRole: null }) },
  };
  return { prisma };
});

import { retryPublishTarget } from "@/lib/posts/retry-publish";

beforeEach(() => {
  vi.clearAllMocks();
  store.logs = [];
  store.account = {
    id: "acc_1",
    platform: "INSTAGRAM",
    username: "alice",
    provider: "POST_FOR_ME",
    providerAccountId: "sa_1",
    disconnectedAt: null,
    needsReauthAt: null,
  };
  // The creator removed the footage after the first attempt failed.
  store.post = {
    id: "sp_1",
    userId: "user-1",
    campaignId: null,
    hashtags: null,
    description: "post with the footage taken off",
    creativePhase: "FILMED",
    videoId: null,
    editedVideoId: null,
    publishHandoff: null,
    video: null,
  };
  store.target = {
    id: "pt_1",
    scheduledPostId: "sp_1",
    status: "FAILED",
    providerPostId: null,
    platformPostId: null,
    autoRetryCount: 1,
    autoRetryAt: null,
    igTrialReelType: null,
    youtubeCategoryId: null,
    youtubePrivacy: "public",
    youtubeMadeForKids: false,
    youtubeTitle: "t",
    tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
  };
});

describe("publishing-11: a retry that refuses must not leave the target claimed", () => {
  it("returns the no-video 409 without stranding the target at PUBLISHING", async () => {
    const r = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(r.ok).toBe(false);
    expect((r as { status?: number }).status).toBe(409);
    expect(mockPublishForAccount).not.toHaveBeenCalled();

    expect(
      store.target!.status,
      "lib/posts/retry-publish.ts returns the no-video 409 AFTER the FAILED→PUBLISHING " +
        "claim committed and never reverts it, so the target shows 'posting…' until " +
        "recoverStuckPublishingTargetsWithoutProviderId reverts it 10 minutes later " +
        "with an ERROR line blaming a worker crash",
    ).toBe("FAILED");
  });
});
