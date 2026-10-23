/**
 * A channel converted IN PLACE from Post for Me to YOUTUBE_DIRECT
 * (lib/connected-account/youtube-direct-connect.ts) keeps its targets. Most of
 * the ones that matter are quota deferrals: FAILED, `autoRetryAt` at 00:05
 * Pacific, and a providerPostId from the Post for Me attempt that hit the
 * shared limit. These pin what the next sweep does with them:
 *
 *   - it goes out through YOUTUBE_DIRECT (Ripple's own project), once;
 *   - it asks Post for Me about the old attempt first, so an upload that was
 *     still in flight there at the switch is never sent twice;
 *   - the same 429 'Video Uploads per day' on Ripple's own project defers
 *     exactly like the Post for Me one, with the same creator copy;
 *   - with the rollout off, a non-reviewer's direct row is refused as before.
 *
 * Real: retryPublishTarget, the cap/quota sweep, scheduleYouTubeQuotaDeferral,
 * isYouTubeUploadQuotaError. Mocked: Prisma (an in-memory row), the provider
 * edge, and the Post for Me network lookups.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://cdn.example.com/${p}` }));
vi.mock("@/lib/publish-guard", () => ({ verifyTargetCampaignIntact: async () => ({ intact: true }) }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/matching/link-scheduled", () => ({ linkFromScheduledPosts: vi.fn(async () => {}) }));
vi.mock("@/lib/sync/track-published-post", () => ({ trackPublishedPost: vi.fn(async () => {}) }));
vi.mock("@/lib/posts/publish-outcome-effects", () => ({ runPublishOutcomeEffects: vi.fn(async () => {}) }));
vi.mock("@/lib/notification-service", () => ({
  notifyPublishAutoRetryGaveUp: vi.fn(async () => ({ ok: true })),
  notifyCapRetryGaveUp: vi.fn(async () => ({ ok: true })),
}));

const mockPublishForAccount = vi.hoisted(() => vi.fn());
vi.mock("@/lib/providers", () => ({
  publishForAccount: (...a: unknown[]) => mockPublishForAccount(...a),
}));

const mockPfmStatus = vi.hoisted(() => vi.fn());
const mockFindPfmPost = vi.hoisted(() => vi.fn());
vi.mock("@/lib/providers/post-for-me", async () => {
  const actual = await vi.importActual<typeof import("@/lib/providers/post-for-me")>(
    "@/lib/providers/post-for-me",
  );
  return {
    ...actual,
    getPostForMePublishStatus: (...a: unknown[]) => mockPfmStatus(...a),
    findExistingPfmPostByExternalId: (...a: unknown[]) => mockFindPfmPost(...a),
  };
});

const store = vi.hoisted(() => ({
  target: null as any,
  account: null as any,
  post: null as any,
  logs: [] as Array<{ level: string; message: string }>,
  adminRole: null as string | null,
}));

vi.mock("@/lib/prisma", () => {
  const prisma: any = {
    $queryRaw: async () => [],
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    scheduledPost: {
      findFirst: async () => store.post,
      findUnique: async () => ({ userId: store.post.userId }),
      update: async () => store.post,
      updateMany: async () => ({ count: 1 }),
    },
    postTarget: {
      findMany: async ({ where }: any) =>
        store.target.status === where.status &&
        store.target.autoRetryAt &&
        store.target.autoRetryAt <= where.autoRetryAt.lte
          ? [{ id: store.target.id, scheduledPostId: store.target.scheduledPostId }]
          : [],
      findFirst: async () => ({ ...store.target, connectedAccount: store.account }),
      findUnique: async () => ({
        ...store.target,
        connectedAccount: { provider: store.account.provider },
        scheduledPost: { scheduledAt: store.post.scheduledAt },
      }),
      updateMany: async ({ where, data }: any) => {
        const t = store.target;
        if (where.status && t.status !== where.status) return { count: 0 };
        if (where.autoRetryAt?.not === null && !t.autoRetryAt) return { count: 0 };
        Object.assign(t, data);
        return { count: 1 };
      },
      update: async ({ data }: any) => Object.assign(store.target, data),
      groupBy: async () => [{ status: store.target.status, _count: { _all: 1 } }],
      count: async () => (store.target.status === "PUBLISHED" ? 1 : 0),
    },
    connectedAccount: {
      update: async () => store.account,
      updateMany: async () => ({ count: 0 }),
    },
    postLog: {
      create: async ({ data }: any) => {
        store.logs.push({ level: data.level, message: data.message });
        return {};
      },
      findFirst: async () => null,
      findMany: async () => [],
    },
    user: { findUnique: async () => ({ adminRole: store.adminRole }) },
  };
  return { prisma };
});

import { retryPublishTarget } from "@/lib/posts/retry-publish";
import { recoverCapDeferredTargets } from "@/lib/posts/cap-retry-sweep";
import {
  YOUTUBE_QUOTA_RESET_BUFFER_MS,
  nextYouTubeQuotaResetAt,
  youtubeQuotaDeferredMessage,
} from "@/lib/posts/youtube-quota-defer";

const DUE = new Date("2026-10-17T07:05:00Z"); // 00:05 PDT

/** The body Google returns for the shared-limit 429 (production PostLog, 2026-09). */
function googleUploadQuotaBody(projectNumber: string) {
  return {
    error: {
      code: 429,
      message: `Quota exceeded for quota metric 'Video Uploads' and limit 'Video Uploads per day' of service 'youtube.googleapis.com' for consumer 'project_number:${projectNumber}'.`,
      errors: [{ message: "Quota exceeded", domain: "global", reason: "rateLimitExceeded" }],
      status: "RESOURCE_EXHAUSTED",
    },
  };
}

/** What axios throws when lib/posting/youtube.ts's resumable init gets that 429. */
function axios429(projectNumber: string) {
  return Object.assign(new Error("Request failed with status code 429"), {
    isAxiosError: true,
    response: { status: 429, data: googleUploadQuotaBody(projectNumber) },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(DUE.getTime() + 60_000));
  vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "quota");
  store.logs = [];
  store.adminRole = null;
  mockFindPfmPost.mockResolvedValue(null);
  store.account = {
    id: "ca_yt",
    platform: "YOUTUBE",
    username: "chan",
    provider: "YOUTUBE_DIRECT",
    providerAccountId: "spc_1", // kept by the in-place conversion
    disconnectedAt: null,
    needsReauthAt: null,
  };
  store.post = {
    id: "sp_1",
    userId: "user-1",
    publishTransport: null,
    publishHandoff: null,
    campaignId: null,
    hashtags: null,
    description: "a short",
    scheduledAt: new Date("2026-10-16T22:00:00Z"),
    plannedEditRequests: [],
    batchEditRequest: null,
    video: { storagePath: "v/a.mp4", thumbnailPath: null, coverImagePath: null, coverFrameMs: null },
  };
  // The quota deferral the Post for Me attempt left behind.
  store.target = {
    id: "pt_1",
    scheduledPostId: "sp_1",
    status: "FAILED",
    autoRetryAt: DUE,
    autoRetryCount: 0,
    providerPostId: "sp_pfm_old",
    youtubePrivacy: "public",
    youtubeMadeForKids: false,
    youtubeTitle: "t",
    youtubeCategoryId: null,
    tiktokPrivacyLevel: null,
    igTrialReelType: null,
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the deferred quota retry on a converted account", () => {
  it("goes out through YOUTUBE_DIRECT on the next sweep, once Post for Me confirms the old attempt failed", async () => {
    mockPfmStatus.mockResolvedValue({ status: "failed", error: "quota" });
    mockPublishForAccount.mockImplementation(async () => {
      // The stale PFM id is gone BEFORE the upload starts, so the PFM recovery
      // cron cannot settle this PUBLISHING row from the old attempt mid-upload.
      expect(store.target.status).toBe("PUBLISHING");
      expect(store.target.providerPostId).toBeNull();
      return { platformPostId: "yt_direct_1" };
    });

    const res = await recoverCapDeferredTargets(Date.now());

    expect(mockPfmStatus).toHaveBeenCalledWith("sp_pfm_old", "spc_1");
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
    expect(mockPublishForAccount.mock.calls[0][0]).toMatchObject({
      id: "ca_yt",
      provider: "YOUTUBE_DIRECT",
    });
    expect(res.republished).toBe(1);
    expect(store.target).toMatchObject({ status: "PUBLISHED", platformPostId: "yt_direct_1" });
  });

  it("an upload still in flight at Post for Me is never sent again (pending → left for the PFM cron)", async () => {
    mockPfmStatus.mockResolvedValue({ status: "pending" });
    const res = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(mockPublishForAccount).not.toHaveBeenCalled();
    // Still PUBLISHING with its PFM id, which is exactly what the recovery
    // cron (findStuckPublishingTargetsWithProviderId) scans for.
    expect(store.target).toMatchObject({ status: "PUBLISHING", providerPostId: "sp_pfm_old" });
  });

  it("a Post for Me upload that DID go live is adopted, not re-uploaded", async () => {
    mockPfmStatus.mockResolvedValue({ status: "published", platformPostId: "yt_via_pfm" });
    const res = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(res).toEqual({ ok: true, platformPostId: "yt_via_pfm" });
    expect(mockPublishForAccount).not.toHaveBeenCalled();
  });

  it("with no recorded PFM id it still looks the target up at Post for Me before uploading", async () => {
    store.target.providerPostId = null;
    mockPublishForAccount.mockResolvedValue({ platformPostId: "yt_direct_2" });
    await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(mockFindPfmPost).toHaveBeenCalledWith("post-target-pt_1");
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
  });

  it("a channel connected direct from the start (no PFM id) never calls Post for Me", async () => {
    store.account.providerAccountId = null;
    store.target.providerPostId = null;
    mockPublishForAccount.mockResolvedValue({ platformPostId: "yt_direct_3" });
    await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    expect(mockFindPfmPost).not.toHaveBeenCalled();
    expect(mockPfmStatus).not.toHaveBeenCalled();
    expect(mockPublishForAccount).toHaveBeenCalledTimes(1);
  });

  it("rollout off: a non-reviewer's direct row is refused exactly as before", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "off");
    const res = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
    expect(res).toMatchObject({ ok: false, status: 403 });
    expect(mockPublishForAccount).not.toHaveBeenCalled();
  });

  it("rollout off: a reviewer's direct row still publishes", async () => {
    vi.stubEnv("YOUTUBE_DIRECT_ROLLOUT", "off");
    store.adminRole = "REVIEWER";
    mockPfmStatus.mockResolvedValue({ status: "failed" });
    mockPublishForAccount.mockResolvedValue({ platformPostId: "yt_r" });
    expect(await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" })).toEqual({
      ok: true,
      platformPostId: "yt_r",
    });
  });
});

describe("the same daily limit on Ripple's OWN project", () => {
  const expectedNext = () =>
    new Date(nextYouTubeQuotaResetAt(Date.now()).getTime() + YOUTUBE_QUOTA_RESET_BUFFER_MS);

  it("is classified and deferred to the next Pacific reset, with the same creator copy", async () => {
    store.account.providerAccountId = null;
    store.target.providerPostId = null;
    store.target.autoRetryAt = null;
    mockPublishForAccount.mockRejectedValue(axios429("111111111111"));

    const res = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });

    const next = expectedNext();
    expect(store.target.status).toBe("FAILED");
    expect(store.target.autoRetryAt).toEqual(next);
    const copy = youtubeQuotaDeferredMessage("YOUTUBE @chan", next);
    expect(res).toEqual({ ok: false, status: 429, error: copy });
    expect(store.logs).toContainEqual({ level: "INFO", message: copy });
  });

  it("matches the Post for Me path's outcome for the same Google error, byte for byte", async () => {
    const run = async (provider: string, err: unknown) => {
      store.account = { ...store.account, provider, providerAccountId: null };
      store.target = { ...store.target, status: "FAILED", autoRetryAt: null, providerPostId: null };
      store.logs = [];
      mockPublishForAccount.mockReset().mockRejectedValue(err);
      const res = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" });
      return { res, autoRetryAt: store.target.autoRetryAt, info: store.logs.filter((l) => l.level === "INFO") };
    };
    // Post for Me hands the Google body back as plain error text.
    const pfm = await run(
      "POST_FOR_ME",
      new Error(
        `POST_FOR_ME publish failed: Failed to post to Youtube: Failed to start YouTube resumable upload session: 429 Too Many Requests. ${JSON.stringify(googleUploadQuotaBody("823315471809"))}`,
      ),
    );
    const direct = await run("YOUTUBE_DIRECT", axios429("111111111111"));

    expect(direct.res).toEqual(pfm.res);
    expect(direct.autoRetryAt).toEqual(pfm.autoRetryAt);
    expect(direct.info.map((l) => l.message)).toEqual(pfm.info.map((l) => l.message));
    expect(direct.info.some((l) => /daily upload limit/.test(l.message))).toBe(true);
  });
});
