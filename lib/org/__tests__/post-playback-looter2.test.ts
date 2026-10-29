/**
 * The coach play path's Instagram branch, end to end through the REAL Looter2
 * code: `fetchInstagramPostViaRapidApi` -> `classifyLooter2PostFetch` ->
 * `looter2RequestHeaders` (the daily budget gate) -> the payload mapper ->
 * `resolvePlayableVideoUrl`'s allowlist -> `isMirrorableSourceUrl` -> the
 * mirror enqueue. Only the HTTP call (axios), the usage counter, Redis, the
 * queue and storage are stubbed: nothing here reaches RapidAPI, S3 or Redis.
 *
 * Why it exists (owner 2026-10-29, lane 6 item d): production showed 0
 * PlatformPost Instagram mirrors and 0 recorded failures since 2026-10-25,
 * while TikTok mirrored 10, and no "[Looter2 /post]" line in 24h. These cases
 * pin which parts of that path are sound (a real /post body becomes a mirror
 * job; a never-written marker does not read as blocked) and which one
 * produced exactly that signature (a budget denial makes no request and no
 * `[Looter2 /post]` line, and used to lock the post for 24h with no trace).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const axiosGet = vi.hoisted(() => vi.fn());
vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return { ...actual, default: { ...actual.default, get: axiosGet }, isAxiosError: actual.isAxiosError };
});

/** Today's metered Looter2 spend, as the budget gate reads it. */
const spent = vi.hoisted(() => ({ value: 0 }));
vi.mock("@/lib/capacity/counters", () => ({
  readUsageStrict: async () => spent.value,
  readUsage: async () => spent.value,
  incrUsage: async () => {},
}));
vi.mock("@/lib/capacity/instrument", () => ({
  meterRapidApiRequest: () => {},
  captureRapidApiHeaders: () => {},
}));
vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => ({ set: async () => null }) }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const queue = vi.hoisted(() => ({ enqueueVideoMirror: vi.fn(async () => true) }));
vi.mock("@/lib/queue", () => queue);
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn() }));

const hits = vi.hoisted(() => new Map<string, number>());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async (key: string, opts: { maxRequests: number }) => {
    const n = (hits.get(key) ?? 0) + 1;
    if (n > opts.maxRequests) return { allowed: false, remaining: 0, retryAfterSec: 30 };
    hits.set(key, n);
    return { allowed: true, remaining: opts.maxRequests - n, retryAfterSec: 0 };
  },
  peekRateLimit: async (key: string, opts: { maxRequests: number }) =>
    (hits.get(key) ?? 0) >= opts.maxRequests
      ? { allowed: false, remaining: 0, retryAfterSec: 30 }
      : { allowed: true, remaining: opts.maxRequests - (hits.get(key) ?? 0), retryAfterSec: 0 },
}));

import { playOrgPost, type PostForPlayback } from "@/lib/org/post-playback";

const PERMALINK = "https://www.instagram.com/reel/DAbC12_x/";
const VIDEO = "https://instagram.flax3-1.fna.fbcdn.net/o1/v/t16/f2/m86/AQN_reel.mp4?efg=x&oh=00_sig&oe=6721";

function igPost(over: Partial<PostForPlayback> = {}): PostForPlayback {
  return {
    id: "pp-ig",
    platform: "INSTAGRAM",
    platformPostId: "3456789012345678901",
    permalinkUrl: PERMALINK,
    mediaType: "REEL",
    mirroredVideoKey: null,
    videoMirrorAttemptedAt: null,
    viewCount: 1,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    postedAt: new Date("2026-10-26T00:00:00Z"),
    unifiedVideoLink: null,
    connectedAccount: { username: "francis" },
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
    ...over,
  } as PostForPlayback;
}

const request = { userId: "coach-1", probe: true, retry: false };
const logs: string[] = [];

beforeEach(() => {
  hits.clear();
  spent.value = 0;
  axiosGet.mockReset();
  queue.enqueueVideoMirror.mockClear();
  logs.length = 0;
  vi.stubEnv("RAPIDAPI_KEY", "test-key-not-real");
  vi.stubEnv("RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT", "");
  vi.stubEnv("RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT", "");
  for (const m of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const playLine = () => logs.filter((l) => l.startsWith("[org-post-play] post=pp-ig"));

describe("coach play · Instagram through the real Looter2 path", () => {
  it("a GraphQL /post body (video_url on an fbcdn host) becomes ONE playable answer and ONE mirror job", async () => {
    axiosGet.mockResolvedValueOnce({
      status: 200,
      data: {
        status: true,
        __typename: "XDTGraphVideo",
        id: "3456789012345678901",
        shortcode: "DAbC12_x",
        is_video: true,
        display_url: "https://scontent-lax3-1.cdninstagram.com/v/t51/thumb.jpg?oh=00_t&oe=6721",
        video_url: VIDEO,
        video_play_count: 1200,
        taken_at_timestamp: 1761436800,
      },
    });
    const body = await (await playOrgPost(igPost(), request)).json();
    expect(body).toEqual({ state: "playable", reason: "refreshed", url: VIDEO });
    expect(axiosGet).toHaveBeenCalledTimes(1);
    expect(axiosGet.mock.calls[0][1].params).toEqual({ url: PERMALINK });
    expect(queue.enqueueVideoMirror.mock.calls).toEqual([
      [{ videoId: "pp-ig", source: "PLATFORM_POST", sourceUrl: VIDEO }],
    ]);
    expect(playLine()).toEqual(["[org-post-play] post=pp-ig platform=INSTAGRAM status=playable reason=refreshed"]);
  });

  it("the V1 body (video_versions[0].url on scontent.cdninstagram.com) takes the same path", async () => {
    const v1 = "https://scontent-lax3-2.cdninstagram.com/o1/v/t16/f1/reel.mp4?oh=00_v1&oe=6721";
    axiosGet.mockResolvedValueOnce({
      status: 200,
      data: { pk: "3456789012345678901", code: "DAbC12_x", media_type: 2, video_versions: [{ url: v1 }], play_count: 9 },
    });
    expect((await (await playOrgPost(igPost(), request)).json()).url).toBe(v1);
    expect(queue.enqueueVideoMirror).toHaveBeenCalledTimes(1);
  });

  it("a body that found the post but carries no video URL is DEFINITE (24h), and is logged", async () => {
    axiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: true, id: "3456789012345678901", shortcode: "DAbC12_x", display_url: "https://scontent.cdninstagram.com/t.jpg", is_video: true },
    });
    expect((await (await playOrgPost(igPost(), request)).json()).reason).toBe("scrape-returned-no-media");
    expect(hits.get("org-post-video-scrape-failed:pp-ig")).toBe(1);
    expect(hits.has("org-post-video-scrape-transient:pp-ig")).toBe(false);
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
    expect(playLine()).toEqual([
      "[org-post-play] post=pp-ig platform=INSTAGRAM status=unavailable reason=scrape-returned-no-media",
    ]);
  });

  // The production signature. With the interactive tier at its ceiling the
  // gate throws BEFORE any request, so there is no "[Looter2 /post]" line and
  // no mirror job, hence no `videoMirrorAttemptedAt` either: "0 mirrored, 0
  // failed, no log". Until 2026-10-29 that one denial also wrote the 24h
  // marker, so every post opened in that minute stayed unplayable all day,
  // silently. It is now a 1h transient lock, and the outcome is logged.
  it("an exhausted interactive budget makes no request and no [Looter2 /post] line; it is a logged 1h lock", async () => {
    spent.value = 7500; // the derived daily limit with no env override
    const body = await (await playOrgPost(igPost(), request)).json();
    expect(body).toEqual({ state: "unavailable", reason: "scrape-budget-exhausted" });
    expect(axiosGet).not.toHaveBeenCalled();
    expect(logs.some((l) => l.includes("[Looter2 /post]"))).toBe(false);
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
    expect(hits.get("org-post-video-scrape-transient:pp-ig")).toBe(1);
    expect(hits.has("org-post-video-scrape-failed:pp-ig")).toBe(false);
    expect(playLine()).toEqual([
      "[org-post-play] post=pp-ig platform=INSTAGRAM status=unavailable reason=scrape-budget-exhausted",
    ]);
  });

  it("a never-written failure marker does not read as blocked: the first open asks Looter2", async () => {
    axiosGet.mockResolvedValueOnce({ status: 200, data: { status: false, errorMessage: "Media not found" } });
    expect(hits.size).toBe(0);
    await playOrgPost(igPost(), request);
    expect(axiosGet).toHaveBeenCalledTimes(1);
  });
});
