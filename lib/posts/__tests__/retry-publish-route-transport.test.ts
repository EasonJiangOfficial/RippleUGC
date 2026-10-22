/**
 * B13: a per-target retry of a post the posting partner owns.
 *
 * Before: the route enqueued it, the worker refused it as "another publishing
 * transport" (logged as INFO), and the UI had already toasted "Posting…". Now
 * the route answers 409 with a human sentence BEFORE anything is queued, and the
 * worker path says the same sentence.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
const mockEnqueueRetryTarget = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/queue", () => ({ enqueueRetryTarget: (...a: unknown[]) => mockEnqueueRetryTarget(...a) }));

vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://cdn.example.com/${p}` }));
vi.mock("@/lib/publish-guard", () => ({ verifyTargetCampaignIntact: async () => ({ intact: true }) }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/matching/link-scheduled", () => ({ linkFromScheduledPosts: vi.fn(async () => {}) }));
vi.mock("@/lib/sync/track-published-post", () => ({ trackPublishedPost: vi.fn(async () => {}) }));
vi.mock("@/lib/providers", () => ({ publishForAccount: vi.fn() }));
vi.mock("@/lib/providers/post-for-me", () => ({
  getPostForMePublishStatus: vi.fn(),
  findExistingPfmPostByExternalId: vi.fn(async () => null),
  isTikTokRateCapError: () => false,
  TIKTOK_RATE_CAP_MESSAGE: "cap",
  TIKTOK_RATE_CAP_EXHAUSTED_MESSAGE: "cap exhausted",
}));

const store = vi.hoisted(() => ({
  post: null as Record<string, unknown> | null,
  target: { status: "FAILED" } as Record<string, unknown>,
  targetReads: 0,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findFirst: async () => store.post },
    postTarget: {
      findFirst: async () => {
        store.targetReads += 1;
        return store.target;
      },
    },
  },
}));

import { POST } from "@/app/api/posts/[id]/retry-target/route";
import { retryPublishTarget, TRANSPORT_OWNED_RETRY_COPY, CANCELLED_RETRY_COPY } from "@/lib/posts/retry-publish";

const req = () => new NextRequest("http://localhost/api/posts/sp_1/retry-target", { method: "POST", body: JSON.stringify({ targetId: "pt_1" }) });
const params = Promise.resolve({ id: "sp_1" });

beforeEach(() => {
  vi.clearAllMocks();
  store.targetReads = 0;
  store.target = { status: "FAILED" };
  mockRequireSession.mockResolvedValue({ userId: "user-1", error: null });
  store.post = { id: "sp_1", publishTransport: null };
});

describe("POST /retry-target on a post the posting partner owns", () => {
  it.each(["SWELLO", "SWELLO_PENDING"])("%s: 409 with a human sentence, and nothing is enqueued", async (publishTransport) => {
    store.post = { id: "sp_1", publishTransport };
    const res = await POST(req(), { params });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("POST_TRANSPORT_OWNED");
    expect(body.error).toBe(TRANSPORT_OWNED_RETRY_COPY);
    expect(body.error).toMatch(/can't be retried from here/i);
    // 2026-10-21: no "pick a new time" — there is no boosted posting to send it to.
    expect(body.error).toMatch(/^Boosted posting has ended/);
    expect(body.error).not.toMatch(/pick a new time/i);
    expect(body.error).not.toMatch(/transport/i);
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
    expect(store.targetReads).toBe(0);
  });

  it("a Boosted (premiumRail) row with no transport: 409 before anything is enqueued", async () => {
    store.post = { id: "sp_1", publishTransport: null, premiumRail: true };
    const res = await POST(req(), { params });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(TRANSPORT_OWNED_RETRY_COPY);
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
    expect(store.targetReads).toBe(0);
  });

  // Review F5: the same refusals as the engine, before anything is queued.
  it("a CANCELLED post: 409 and nothing is enqueued", async () => {
    store.post = { id: "sp_1", status: "CANCELLED", publishTransport: null, premiumRail: false };
    const res = await POST(req(), { params });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(CANCELLED_RETRY_COPY);
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });

  it("a FAILED target with explicit Swello intent: 409 and nothing is enqueued", async () => {
    store.target = { status: "FAILED", swelloUseAccountDefaults: true, igFacebookCrosspost: null };
    const res = await POST(req(), { params });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(TRANSPORT_OWNED_RETRY_COPY);
    expect(mockEnqueueRetryTarget).not.toHaveBeenCalled();
  });

  it("a legacy (null transport) post is still enqueued", async () => {
    const res = await POST(req(), { params });
    expect(res.status).toBe(202);
    expect(mockEnqueueRetryTarget).toHaveBeenCalledWith("sp_1", "pt_1");
  });
});

describe("the worker path says the same sentence", () => {
  it("retryPublishTarget on a SWELLO post is a 409 with the shared copy", async () => {
    store.post = { id: "sp_1", publishTransport: "SWELLO" };
    const result = await retryPublishTarget({ postId: "sp_1", targetId: "pt_1" } as Parameters<typeof retryPublishTarget>[0]);
    expect(result).toEqual({ ok: false, status: 409, error: TRANSPORT_OWNED_RETRY_COPY });
  });
});
