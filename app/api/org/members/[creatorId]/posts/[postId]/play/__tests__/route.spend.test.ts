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
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
// The same-video group read (lib/org/post-detail.ts#loadSameVideoRows): no
// other copies here, so every answer is the opened post's own.
const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { platformPost: { findFirst, findMany, update: vi.fn() } } }));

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

/**
 * Per-key sliding window on `Date.now()`, the real limiter's semantics
 * (lib/rate-limit.ts: prune entries at or before now - window, count, admit
 * below the max; the peek prunes and counts without adding). With the clock
 * frozen it is a plain counter, which is all the older cases need.
 */
const hits = vi.hoisted(() => new Map<string, number[]>());
vi.mock("@/lib/rate-limit", () => {
  const live = (key: string, windowSec: number) => {
    const floor = Date.now() - windowSec * 1000;
    const kept = (hits.get(key) ?? []).filter((t) => t > floor);
    hits.set(key, kept);
    return kept;
  };
  return {
    checkRateLimit: async (key: string, opts: { maxRequests: number; windowSec: number }) => {
      const kept = live(key, opts.windowSec);
      if (kept.length >= opts.maxRequests) return { allowed: false, remaining: 0, retryAfterSec: 30 };
      kept.push(Date.now());
      return { allowed: true, remaining: opts.maxRequests - kept.length, retryAfterSec: 0 };
    },
    peekRateLimit: async (key: string, opts: { maxRequests: number; windowSec: number }) => {
      const kept = live(key, opts.windowSec);
      return kept.length >= opts.maxRequests
        ? { allowed: false, remaining: 0, retryAfterSec: 30 }
        : { allowed: true, remaining: opts.maxRequests - kept.length, retryAfterSec: 0 };
    },
  };
});

const looter2 = vi.hoisted(() => vi.fn());
vi.mock("@/lib/scrape/instagram-inspiration", async () => {
  const actual = await vi.importActual<typeof import("@/lib/scrape/instagram-inspiration")>(
    "@/lib/scrape/instagram-inspiration",
  );
  return { ...actual, fetchInstagramPostViaRapidApi: (...a: unknown[]) => looter2(...a) };
});

const { GET } = await import("@/app/api/org/members/[creatorId]/posts/[postId]/play/route");
const { videoMirrorJobId, VIDEO_MIRROR_FORCE_BUCKET_MS } = await import("@/lib/queue");
const { IG_FORCE_WINDOW_SEC, IG_SCRAPE_DAILY_MAX } = await import("@/lib/org/post-playback");
const { Looter2BudgetExhaustedError } = await import("@/lib/scrape/looter2-budget");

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
  findMany.mockResolvedValue([]);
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

// ── Owner 2026-10-29, lane 6 item e: lockouts sized by failure, spend capped ─
// A TRANSIENT Looter2 failure (ambiguous null, timeout, 429, our own budget)
// locks a post for at most an hour, a DEFINITE one (no video) for a day, and
// no rolling 24h ever holds more than IG_SCRAPE_DAILY_MAX (24) calls for one
// post, opens and Retries together. The clock is walked, not assumed.
describe("coach play · Instagram lockouts and the daily ceiling, walked across a day", () => {
  const T0 = new Date("2026-10-29T00:00:00Z").getTime();
  const MIN = 60_000;
  const igPost = () =>
    post({ id: "pp-ig", platform: "INSTAGRAM", permalinkUrl: "https://www.instagram.com/reel/DAbC/" });
  const calls: number[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    calls.length = 0;
    findFirst.mockImplementation(async () => igPost());
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Every `stepMin` minutes for `hours`, run `tick` at that instant. */
  async function walk(hours: number, stepMin: number, tick: () => Promise<void>) {
    for (let m = 0; m < hours * 60; m += stepMin) {
      vi.setSystemTime(T0 + m * MIN);
      await tick();
    }
  }
  const maxInAnyDay = () =>
    Math.max(0, ...calls.map((t) => calls.filter((u) => u > t - 24 * 60 * MIN && u <= t).length));

  it("transient failures, an open every 5 minutes for a day: one call an hour, 24 in all, never locked past the hour", async () => {
    looter2.mockImplementation(async () => {
      calls.push(Date.now());
      return null;
    });
    await walk(24, 5, async () => {
      await play("pp-ig");
    });
    expect(calls).toHaveLength(24);
    for (let i = 1; i < calls.length; i++) expect(calls[i] - calls[i - 1]).toBe(60 * MIN);
    expect(liveJobs()).toHaveLength(0);
  });

  it("transient failures with Retry mashed every 5 minutes for two days: no rolling day holds more than 24 calls", async () => {
    looter2.mockImplementation(async () => {
      calls.push(Date.now());
      return null;
    });
    await walk(48, 5, async () => {
      await play("pp-ig");
      await play("pp-ig", "?orgKind=community&probe=1&retry=1");
    });
    expect(IG_SCRAPE_DAILY_MAX).toBe(24);
    expect(maxInAnyDay()).toBe(IG_SCRAPE_DAILY_MAX);
    expect(calls.length).toBeLessThanOrEqual(2 * IG_SCRAPE_DAILY_MAX);
  });

  // A fetch that succeeds while the worker never records the mirror (down,
  // or an old build): every 10-minute slot paid again, 144 a day, before the
  // ceiling existed.
  it("a success whose mirror never lands, opened every 5 minutes for a day: capped at 24 calls", async () => {
    looter2.mockImplementation(async () => {
      calls.push(Date.now());
      return { mediaUrl: "https://scontent.cdninstagram.com/v/t50/fresh.mp4" };
    });
    await walk(24, 5, async () => {
      await play("pp-ig");
    });
    expect(calls).toHaveLength(IG_SCRAPE_DAILY_MAX);
    expect(calls[IG_SCRAPE_DAILY_MAX - 1] - calls[0]).toBe(23 * 10 * MIN);
  });

  // Verifier 2026-10-29: the open that hit the ceiling had already taken the
  // 10-minute single-flight slot, so for the next 10 minutes every open
  // answered `preparing` with nothing working on it (the coach player spun its
  // whole 3-minute budget, then showed the timeout panel). Past the ceiling,
  // every answer is the honest capped one, opens and Retries alike, and no
  // spend bucket is taken for a call that will never be made.
  it("past the ceiling, every open and Retry answers capped until the day rolls, never preparing", async () => {
    looter2.mockImplementation(async () => {
      calls.push(Date.now());
      return { mediaUrl: "https://scontent.cdninstagram.com/v/t50/fresh.mp4" };
    });
    const afterCap: string[] = [];
    await walk(24, 5, async () => {
      const capped = calls.length >= IG_SCRAPE_DAILY_MAX;
      for (const q of ["?orgKind=community&probe=1", "?orgKind=community&probe=1&retry=1"]) {
        const body = await (await play("pp-ig", q)).json();
        if (capped) afterCap.push(`${body.state}/${body.reason}`);
      }
    });
    expect(calls).toHaveLength(IG_SCRAPE_DAILY_MAX);
    expect(afterCap.length).toBeGreaterThan(100);
    expect(new Set(afterCap)).toEqual(new Set(["unavailable/instagram-scrape-capped"]));
    const lastCall = calls[IG_SCRAPE_DAILY_MAX - 1];
    for (const key of ["org-post-video-scrape:pp-ig", "org-post-video-scrape-force:pp-ig"]) {
      expect((hits.get(key) ?? []).filter((t) => t > lastCall)).toEqual([]);
    }
  });

  it("a definite failure (no video), an open every 5 minutes: ONE call in the day", async () => {
    looter2.mockImplementation(async () => {
      calls.push(Date.now());
      return { mediaUrl: null };
    });
    await walk(24, 5, async () => {
      await play("pp-ig");
    });
    expect(calls).toEqual([T0]);
  });

  // THE LOCKOUT THIS LANE REMOVES. Before 2026-10-29 the first failure of any
  // kind wrote the 24h marker, so a post opened during a budget-exhausted
  // stretch stayed unplayable all day after the budget came back, with no log
  // line and no DB row (the production signature: 0 Instagram mirrors and 0
  // recorded failures). On that code this case answers instagram-scrape-failed
  // until midnight and makes ONE call.
  it("budget exhausted for the first two hours, then back: the post plays at the next hourly attempt, not tomorrow", async () => {
    const fresh = "https://scontent.cdninstagram.com/v/t50/fresh.mp4";
    looter2.mockImplementation(async () => {
      calls.push(Date.now());
      if (Date.now() < T0 + 120 * MIN) throw new Looter2BudgetExhaustedError("interactive", 7500, 7500);
      return { mediaUrl: fresh };
    });
    // The worker records the mirror once its job exists (route.test covers the gap before that).
    findFirst.mockImplementation(async () =>
      liveJobs().length > 0 ? { ...igPost(), mirroredVideoKey: "inspiration/videos/PLATFORM_POST/pp-ig.mp4" } : igPost(),
    );
    let firstPlayable: number | null = null;
    await walk(6, 5, async () => {
      const body = await (await play("pp-ig")).json();
      if (body.state === "playable" && firstPlayable === null) firstPlayable = Date.now();
    });
    expect(firstPlayable).toBe(T0 + 120 * MIN);
    expect(calls).toEqual([T0, T0 + 60 * MIN, T0 + 120 * MIN]);
    expect(liveJobs()).toHaveLength(1);
  });
});
