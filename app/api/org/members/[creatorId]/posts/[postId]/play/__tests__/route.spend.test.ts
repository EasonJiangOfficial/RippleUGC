/**
 * The coach play route's SPEND bound, measured against the REAL lib/queue.
 *
 * Owner, 2026-10-25, chosen option verbatim: "Yes, fetch and save
 * (Recommended)" = "... One paid call per post, the first time a coach opens
 * it, within the existing daily caps. ...".
 *
 * route.test.ts mocks `enqueueVideoMirror`, so it can only show that every
 * TikTok poll sends the same payload. This file runs the real enqueue (its
 * deterministic, cooldown-bucketed jobId) against a BullMQ stub keyed the way
 * Redis is (`<queue>::<jobId>`, an existing id is a no-op, as
 * addStandardJob's EXISTS check is), so "a preparing poll does not enqueue a
 * second paid job" is a counted fact, not an inference. The gate is stubbed
 * (route.test.ts runs it for real); storage, Redis and the paid providers are
 * never reached.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/** Jobs "in Redis", keyed by `${queueName}::${jobId}`. */
const stored = vi.hoisted(() => new Map<string, unknown>());

vi.mock("bullmq", () => {
  function Queue(this: { name: string }, name: string) {
    this.name = name;
  }
  Queue.prototype.add = vi.fn(async function (
    this: { name: string },
    _jobName: string,
    data: unknown,
    opts?: { jobId?: string },
  ) {
    const jobId = opts?.jobId ?? `auto-${stored.size}`;
    const key = `${this.name}::${jobId}`;
    if (!stored.has(key)) stored.set(key, data);
    return { id: jobId };
  });
  Queue.prototype.getJob = vi.fn();
  return { Queue };
});
vi.mock("@/lib/redis-connection", () => ({
  getQueuePrefix: () => "bull-test",
  getRedisConnection: vi.fn().mockReturnValue({}),
}));

const findFirst = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { platformPost: { findFirst, update: vi.fn() } } }));

vi.mock("@/lib/org/post-detail", async () => {
  const actual = await vi.importActual<typeof import("@/lib/org/post-detail")>("@/lib/org/post-detail");
  return {
    ...actual,
    requireOrgMemberGate: async () => ({
      gate: { orgId: "org-c", orgKind: "community", orgName: "UGM", userId: "coach-1" },
      error: null,
    }),
  };
});

const storage = vi.hoisted(() => ({
  createSignedDownloadUrl: vi.fn(async (key: string) => `https://ripple-media.s3.amazonaws.com/${key}?sig=1`),
  uploadBuffer: vi.fn(),
  deleteStorageObject: vi.fn(),
}));
vi.mock("@/lib/storage", () => storage);

/** Per-key counting limiter (the real one is a Redis sliding window). */
const hits = vi.hoisted(() => new Map<string, number>());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async (key: string, opts: { maxRequests: number }) => {
    const n = (hits.get(key) ?? 0) + 1;
    if (n > opts.maxRequests) return { allowed: false, remaining: 0, retryAfterSec: 30 };
    hits.set(key, n);
    return { allowed: true, remaining: opts.maxRequests - n, retryAfterSec: 0 };
  },
  // The non-consuming read of the same window.
  peekRateLimit: async (key: string, opts: { maxRequests: number }) =>
    (hits.get(key) ?? 0) >= opts.maxRequests
      ? { allowed: false, remaining: 0, retryAfterSec: 30 }
      : { allowed: true, remaining: opts.maxRequests - (hits.get(key) ?? 0), retryAfterSec: 0 },
}));

const looter2 = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", async () => {
  const actual = await vi.importActual<typeof import("@/lib/scrape/instagram-inspiration")>(
    "@/lib/scrape/instagram-inspiration",
  );
  return { ...actual, fetchInstagramPostViaRapidApi: (...a: unknown[]) => looter2(...a) };
});

const { GET } = await import("@/app/api/org/members/[creatorId]/posts/[postId]/play/route");
const { videoMirrorJobId, VIDEO_MIRROR_FORCE_BUCKET_MS } = await import("@/lib/queue");
const { IG_FORCE_WINDOW_SEC } = await import("@/lib/org/post-playback");

const LIVE_QUEUE = "inspiration-video-mirror";

function post(over: Record<string, unknown> = {}) {
  return {
    id: "pp-tt",
    platform: "TIKTOK",
    platformPostId: "7301234567890",
    permalinkUrl: null,
    mediaType: "VIDEO",
    mirroredVideoKey: null,
    videoMirrorAttemptedAt: null,
    connectedAccount: { username: "francis" },
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
    ...over,
  };
}

const play = (postId: string, query = "?orgKind=community&probe=1") =>
  GET(new NextRequest(`http://localhost/api/org/members/creator-1/posts/${postId}/play${query}`), {
    params: Promise.resolve({ creatorId: "creator-1", postId }),
  });

const liveJobs = () => [...stored.keys()].filter((k) => k.startsWith(`${LIVE_QUEUE}::`));

beforeEach(() => {
  stored.clear();
  hits.clear();
  vi.clearAllMocks();
  looter2.mockResolvedValue(null);
});

describe("coach play · spend bound against the real enqueue", () => {
  it("23 TikTok preparing polls (the player's whole schedule) create ONE mirror job", async () => {
    findFirst.mockResolvedValue(post());
    for (let i = 0; i < 23; i++) {
      expect((await (await play("pp-tt")).json()).state).toBe("preparing");
    }
    expect(liveJobs()).toEqual([`${LIVE_QUEUE}::${videoMirrorJobId("pp-tt", "PLATFORM_POST", Date.now())}`]);
    expect(stored.get(liveJobs()[0])).toEqual({
      videoId: "pp-tt",
      source: "PLATFORM_POST",
      pageUrl: "https://www.tiktok.com/@francis/video/7301234567890",
      strategy: "yt-dlp",
    });
    expect([...stored.keys()].some((k) => !k.startsWith(`${LIVE_QUEUE}::`))).toBe(false); // never the warm queue
    expect(looter2).not.toHaveBeenCalled();
  });

  it("mashed Retry inside the cooldown collapses onto ONE forced job per 10-minute bucket", async () => {
    findFirst.mockResolvedValue(post({ videoMirrorAttemptedAt: new Date(Date.now() - 60 * 60 * 1000) }));
    for (let i = 0; i < 8; i++) await play("pp-tt", "?orgKind=community&probe=1&retry=1");
    expect(liveJobs()).toEqual([
      `${LIVE_QUEUE}::${videoMirrorJobId("pp-tt", "PLATFORM_POST", Date.now(), { force: true })}`,
    ]);
  });

  it("Instagram: one Looter2 call and one job for a burst of opens; once mirrored, zero calls", async () => {
    const fresh = "https://scontent.cdninstagram.com/v/t50/fresh.mp4";
    looter2.mockResolvedValue({ mediaUrl: fresh });
    findFirst.mockResolvedValue(
      post({ id: "pp-ig", platform: "INSTAGRAM", permalinkUrl: "https://www.instagram.com/reel/DAbC/" }),
    );
    const states: string[] = [];
    for (let i = 0; i < 5; i++) states.push((await (await play("pp-ig")).json()).state);
    expect(states).toEqual(["playable", "preparing", "preparing", "preparing", "preparing"]);
    expect(looter2).toHaveBeenCalledTimes(1);
    expect(liveJobs()).toHaveLength(1);
    expect(stored.get(liveJobs()[0])).toEqual({ videoId: "pp-ig", source: "PLATFORM_POST", sourceUrl: fresh });

    // The worker records the key: every later open is a free presign.
    findFirst.mockResolvedValue(
      post({
        id: "pp-ig",
        platform: "INSTAGRAM",
        permalinkUrl: "https://www.instagram.com/reel/DAbC/",
        mirroredVideoKey: "inspiration/videos/PLATFORM_POST/pp-ig.mp4",
      }),
    );
    hits.clear(); // even with the per-post window reopened
    for (let i = 0; i < 3; i++) expect((await (await play("pp-ig")).json()).reason).toBe("mirror");
    expect(looter2).toHaveBeenCalledTimes(1);
    expect(liveJobs()).toHaveLength(1);
    expect(storage.uploadBuffer).not.toHaveBeenCalled();
    expect(storage.deleteStorageObject).not.toHaveBeenCalled();
  });

  it("the Instagram per-post force window is TikTok's forced-job bucket width", () => {
    expect(IG_FORCE_WINDOW_SEC * 1000).toBe(VIDEO_MIRROR_FORCE_BUCKET_MS);
  });

  it("Instagram inside the cooldown: 12 Retries cost ONE Looter2 call and land ONE forced mirror job", async () => {
    const fresh = "https://scontent.cdninstagram.com/v/t50/fresh.mp4";
    looter2.mockResolvedValue({ mediaUrl: fresh });
    findFirst.mockResolvedValue(
      post({
        id: "pp-ig",
        platform: "INSTAGRAM",
        permalinkUrl: "https://www.instagram.com/reel/DAbC/",
        videoMirrorAttemptedAt: new Date(Date.now() - 60 * 60 * 1000),
      }),
    );
    const states: string[] = [];
    for (let i = 0; i < 12; i++) states.push((await (await play("pp-ig", "?orgKind=community&probe=1&retry=1")).json()).state);
    expect(states[0]).toBe("playable");
    expect(states.slice(1).every((s) => s === "unavailable")).toBe(true);
    expect(looter2).toHaveBeenCalledTimes(1);
    expect(liveJobs()).toEqual([
      `${LIVE_QUEUE}::${videoMirrorJobId("pp-ig", "PLATFORM_POST", Date.now(), { force: true })}`,
    ]);
    expect(stored.get(liveJobs()[0])).toEqual({ videoId: "pp-ig", source: "PLATFORM_POST", sourceUrl: fresh });
  });

  it("Instagram, a null scrape: three later windows cost ZERO further Looter2 calls", async () => {
    findFirst.mockResolvedValue(
      post({ id: "pp-ig", platform: "INSTAGRAM", permalinkUrl: "https://www.instagram.com/reel/DAbC/" }),
    );
    const answers: string[] = [];
    for (let w = 0; w < 4; w++) {
      hits.delete("org-post-video-scrape:pp-ig"); // a new 10-minute window
      answers.push((await (await play("pp-ig")).json()).reason);
    }
    expect(answers).toEqual([
      expect.stringMatching(/^(ambiguous-null-scrape|no-rapidapi-key)$/), // varies with RAPIDAPI_KEY
      "instagram-scrape-failed",
      "instagram-scrape-failed",
      "instagram-scrape-failed",
    ]);
    expect(looter2).toHaveBeenCalledTimes(1);
    expect(liveJobs()).toHaveLength(0);
  });
});
