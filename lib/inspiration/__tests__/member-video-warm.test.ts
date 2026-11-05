/**
 * The member-video warm cron (owner 2026-11-04: "if theyre scraped why are
 * they not automatically downloaded"): the selector, the daily cap, the
 * fail-closed Redis posture, the warm-pool enqueue, and the two seams that make
 * it worth anything: a warm failure never locks the click path out, and a
 * warmed TikTok copy plays for its Facebook sibling.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({ findMany: vi.fn(), findUnique: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { platformPost: db } }));
const queue = vi.hoisted(() => ({ enqueueVideoMirror: vi.fn(async () => true), enqueueVideoMirrorWarm: vi.fn(async () => true) }));
vi.mock("@/lib/queue", () => queue);
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 9, retryAfterSec: 0 }),
  peekRateLimit: async () => ({ allowed: true, remaining: 9, retryAfterSec: 0 }),
  sharedRedis: () => {
    throw new Error("tests inject their own redis");
  },
}));

import {
  loadMemberVideoRows,
  memberVideoWarmClaimKey,
  memberVideoWarmDailyMax,
  memberVideoWarmDayKey,
  pickMemberVideoWarms,
  runMemberVideoWarmTick,
  MEMBER_VIDEO_WARM_COOLDOWN_SEC,
  type MemberVideoRow,
  type MemberVideoWarmDeps,
  type MemberVideoWarmRedis,
} from "@/lib/inspiration/member-video-warm";
import { VIDEO_MEDIA_TYPES } from "@/lib/targets/daily-target";
import {
  runWarmVideoMirrorJob,
  type VideoMirrorDb,
  type VideoMirrorReadDb,
} from "@/lib/inspiration/video-mirror";
import { playOrgPost, type PostForPlayback } from "@/lib/org/post-playback";
import { CRON_REGISTRY } from "@/lib/worker/cron-registry";
import { ROLE_QUEUES } from "@/lib/worker/roles";

const NOW = Date.parse("2026-11-04T12:00:00Z");
const HOUR = 60 * 60 * 1000;

function mrow(id: string, over: Partial<MemberVideoRow> = {}): MemberVideoRow {
  return {
    id,
    platform: "TIKTOK",
    platformPostId: `p-${id}`,
    permalinkUrl: null,
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    postedAt: new Date(NOW - HOUR),
    mirroredVideoKey: null,
    videoMirrorAttemptedAt: null,
    unifiedVideoLink: null,
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
    connectedAccount: { userId: "creator-1", username: "francis" },
    ...over,
  } as MemberVideoRow;
}
const viaPost = (sp: string, video: { storagePath: string; clipsDeletedAt: Date | null } | null = null) => ({
  scheduledPostTarget: { scheduledPostId: sp, scheduledPost: { video } },
});
const ig = (id: string, over: Partial<MemberVideoRow> = {}) =>
  mrow(id, { platform: "INSTAGRAM", permalinkUrl: `https://www.instagram.com/reel/${id.toUpperCase()}/`, ...over });
const fb = (id: string, over: Partial<MemberVideoRow> = {}) => mrow(id, { platform: "FACEBOOK", ...over });
const yt = (id: string, over: Partial<MemberVideoRow> = {}) => mrow(id, { platform: "YOUTUBE", ...over });
const ids = (rows: { post: { id: string } }[]) => rows.map((p) => p.post.id);

// ─── The selector ───────────────────────────────────────────────────────────

describe("pickMemberVideoWarms (pure)", () => {
  it("ONE pick per video: a TikTok + Instagram + Facebook cross-post is one pick; two videos are two", () => {
    const picks = pickMemberVideoWarms(
      [
        fb("v1-fb", { ...viaPost("sp-1"), viewCount: 900 }),
        mrow("v1-tt", viaPost("sp-1")),
        ig("v1-ig", viaPost("sp-1")),
        mrow("v2-tt", { postedAt: new Date(NOW - 2 * HOUR) }),
      ],
      NOW,
    );
    expect(ids(picks)).toEqual(["v1-tt", "v2-tt"]);
  });

  it("prefers the TikTok copy even when the Instagram copy is newer and most-viewed", () => {
    const picks = pickMemberVideoWarms(
      [ig("v-ig", { ...viaPost("sp-1"), viewCount: 9_000, postedAt: new Date(NOW - 60_000) }), mrow("v-tt", viaPost("sp-1"))],
      NOW,
    );
    expect(picks).toEqual([
      expect.objectContaining({ kind: "tiktok", pageUrl: expect.stringMatching(/^https:\/\/www\.tiktok\.com\/@francis\/video\//) }),
    ]);
    expect(ids(picks)).toEqual(["v-tt"]);
  });

  it("falls back to the Instagram copy (with its post URL) when the video has no TikTok copy", () => {
    const picks = pickMemberVideoWarms([fb("v-fb", viaPost("sp-1")), ig("v-ig", viaPost("sp-1"))], NOW);
    expect(picks).toEqual([
      expect.objectContaining({ kind: "instagram", postUrl: "https://www.instagram.com/reel/V-IG/" }),
    ]);
  });

  it("falls back to Instagram when the TikTok copy is inside the click path's 24h failure cooldown", () => {
    const picks = pickMemberVideoWarms(
      [mrow("v-tt", { ...viaPost("sp-1"), videoMirrorAttemptedAt: new Date(NOW - HOUR) }), ig("v-ig", viaPost("sp-1"))],
      NOW,
    );
    expect(ids(picks)).toEqual(["v-ig"]);
  });

  it("skips Facebook-only, YouTube-only and Facebook+YouTube videos (no bytes path)", () => {
    expect(
      pickMemberVideoWarms([fb("a-fb"), yt("b-yt"), fb("c-fb", viaPost("sp-c")), yt("c-yt", viaPost("sp-c"))], NOW),
    ).toEqual([]);
  });

  it("skips a video when ANY copy is mirrored, or any copy has a live Ripple clip; a swept clip does not count", () => {
    const picks = pickMemberVideoWarms(
      [
        // Mirrored Instagram copy: the TikTok sibling would be a second copy of bytes we hold.
        mrow("m-tt", viaPost("sp-m")),
        ig("m-ig", { ...viaPost("sp-m"), mirroredVideoKey: "inspiration/videos/PLATFORM_POST/m-ig.mp4" }),
        // Live Ripple clip on the Facebook leg (post-playback step 2 plays it).
        mrow("c-tt", viaPost("sp-c")),
        fb("c-fb", { facebookCrosspostTarget: { scheduledPostId: "sp-c", scheduledPost: { video: { storagePath: "videos/c.mp4", clipsDeletedAt: null } } } }),
        // Swept clip: no longer playable, so the video is warmed.
        mrow("s-tt", viaPost("sp-s", { storagePath: "videos/s.mp4", clipsDeletedAt: new Date(NOW - HOUR) })),
      ],
      NOW,
    );
    expect(ids(picks)).toEqual(["s-tt"]);
  });

  it("returns the picks newest first, across creators", () => {
    const picks = pickMemberVideoWarms(
      [
        mrow("old", { postedAt: new Date(NOW - 5 * 24 * HOUR) }),
        mrow("new", { postedAt: new Date(NOW - HOUR), connectedAccount: { userId: "creator-2", username: "ana" } }),
        mrow("mid", { postedAt: new Date(NOW - 24 * HOUR) }),
      ],
      NOW,
    );
    expect(ids(picks)).toEqual(["new", "mid", "old"]);
  });
});

describe("loadMemberVideoRows (the read)", () => {
  it("roster members only, live accounts only, video media types only, the last 7 days, newest first", async () => {
    db.findMany.mockResolvedValueOnce([]);
    await loadMemberVideoRows(new Date(NOW));
    const args = db.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      postedAt: { gte: new Date(NOW - 7 * 24 * HOUR) },
      mediaType: { in: VIDEO_MEDIA_TYPES },
      connectedAccount: { disconnectedAt: null, user: { creatorMemberships: { some: {} } } },
    });
    expect(args.orderBy).toEqual([{ postedAt: "desc" }, { id: "asc" }]);
    // Never the thumbnail, never a money column.
    expect(Object.keys(args.select)).not.toContain("mediaUrl");
    expect(Object.keys(args.select).some((k) => /Snapshot|Earnings|override/i.test(k))).toBe(false);
  });
});

// ─── The tick ───────────────────────────────────────────────────────────────

/** A Redis double with real SET NX / INCR semantics, and an outage switch. */
function fakeRedis() {
  const store = new Map<string, number | string>();
  const ttl = new Map<string, number>();
  let down = false;
  const guard = () => {
    if (down) throw new Error("ECONNREFUSED");
  };
  const redis: MemberVideoWarmRedis = {
    async set(key, value, _ex, seconds, _nx) {
      guard();
      if (store.has(key)) return null;
      store.set(key, value);
      ttl.set(key, seconds);
      return "OK";
    },
    async del(key) {
      guard();
      return store.delete(key) ? 1 : 0;
    },
    multi() {
      const ops: (() => [null, unknown])[] = [];
      const m = {
        incr(key: string) {
          ops.push(() => {
            const n = Number(store.get(key) ?? 0) + 1;
            store.set(key, n);
            return [null, n];
          });
        },
        expire(key: string, seconds: number) {
          ops.push(() => {
            ttl.set(key, seconds);
            return [null, 1];
          });
        },
        async exec() {
          guard();
          return ops.map((op) => op());
        },
      };
      return m;
    },
  };
  return { redis, store, ttl, goDown: () => (down = true) };
}

function tickDeps(rows: MemberVideoRow[], over: Partial<MemberVideoWarmDeps> = {}) {
  const r = fakeRedis();
  const enqueueWarm = vi.fn(async (_job: Parameters<NonNullable<MemberVideoWarmDeps["enqueueWarm"]>>[0]) => true);
  const scrapeInstagram = vi.fn(async (_url: string) => "https://scontent.cdninstagram.com/v/t50/fresh.mp4?oh=1" as string | null);
  const readState = vi.fn(async (_id: string) => ({ mirroredVideoKey: null, videoMirrorAttemptedAt: null }) as {
    mirroredVideoKey: string | null;
    videoMirrorAttemptedAt: Date | null;
  } | null);
  const loadRows = vi.fn(async () => rows);
  const clock = { now: NOW };
  const deps: MemberVideoWarmDeps = {
    now: () => clock.now,
    cap: 300,
    redis: r.redis,
    loadRows,
    readState,
    enqueueWarm,
    scrapeInstagram,
    tiktokBudgetOk: async () => true,
    instagramBudgetOk: async () => true,
    ...over,
  };
  return { deps, ...r, enqueueWarm, scrapeInstagram, readState, loadRows, clock };
}

const fiveTikToks = () =>
  ["a", "b", "c", "d", "e"].map((x, i) => mrow(`tt-${x}`, { postedAt: new Date(NOW - (i + 1) * HOUR) }));

describe("runMemberVideoWarmTick — the daily cap", () => {
  it("stops at N videos per UTC day, newest first, logs the rest as droppedByCap, and frees the over-cap claim", async () => {
    const t = tickDeps(fiveTikToks(), { cap: 3 });
    const out = await runMemberVideoWarmTick(t.deps);
    expect(t.enqueueWarm.mock.calls.map(([j]) => j.videoId)).toEqual(["tt-a", "tt-b", "tt-c"]);
    expect(out).toMatchObject({ cap: 3, picked: 5, enqueuedTikTok: 3, droppedByCap: 2, redisDown: false });
    expect(t.store.has(memberVideoWarmClaimKey("tt-d"))).toBe(false); // released, retried tomorrow
    expect(t.ttl.get(memberVideoWarmDayKey("2026-11-04"))).toBe(48 * 60 * 60);

    // Same UTC day: nothing more, however many ticks run.
    const again = await runMemberVideoWarmTick(t.deps);
    expect(t.enqueueWarm).toHaveBeenCalledTimes(3);
    expect(again).toMatchObject({ enqueuedTikTok: 0, cooldown: 3, droppedByCap: 2 });
  });

  it("the cap is per UTC day: past midnight UTC the next N go out", async () => {
    const t = tickDeps(fiveTikToks(), { cap: 3 });
    await runMemberVideoWarmTick(t.deps);
    t.clock.now = Date.parse("2026-11-05T00:00:01Z");
    const out = await runMemberVideoWarmTick(t.deps);
    expect(t.enqueueWarm.mock.calls.map(([j]) => j.videoId)).toEqual(["tt-a", "tt-b", "tt-c", "tt-d", "tt-e"]);
    expect(out).toMatchObject({ enqueuedTikTok: 2, cooldown: 3 });
    expect(t.store.get(memberVideoWarmDayKey("2026-11-05"))).toBe(2);
  });

  it("FAILS CLOSED: with Redis down, zero jobs are enqueued and no Looter2 call is made", async () => {
    const t = tickDeps([...fiveTikToks(), ig("ig-only", { postedAt: new Date(NOW - 60_000) })]);
    t.goDown();
    const out = await runMemberVideoWarmTick(t.deps);
    expect(t.enqueueWarm).not.toHaveBeenCalled();
    expect(t.scrapeInstagram).not.toHaveBeenCalled();
    expect(out).toMatchObject({ redisDown: true, enqueuedTikTok: 0, enqueuedInstagram: 0 });
  });

  it("MEMBER_VIDEO_WARM_DAILY_MAX: unset/invalid -> 300, a non-negative integer as given, 0 = off (no read)", async () => {
    expect(memberVideoWarmDailyMax(undefined)).toBe(300);
    expect(memberVideoWarmDailyMax("")).toBe(300);
    expect(memberVideoWarmDailyMax("abc")).toBe(300);
    expect(memberVideoWarmDailyMax("-1")).toBe(300);
    expect(memberVideoWarmDailyMax("2.5")).toBe(300);
    expect(memberVideoWarmDailyMax(" 50 ")).toBe(50);
    expect(memberVideoWarmDailyMax("0")).toBe(0);
    const t = tickDeps(fiveTikToks(), { cap: 0 });
    expect(await runMemberVideoWarmTick(t.deps)).toMatchObject({ picked: 0, enqueuedTikTok: 0 });
    expect(t.loadRows).not.toHaveBeenCalled();
  });
});

describe("runMemberVideoWarmTick — the warm pool, the cooldown, the budget tiers", () => {
  beforeEach(() => {
    queue.enqueueVideoMirror.mockClear();
    queue.enqueueVideoMirrorWarm.mockClear();
  });

  it("enqueues on the WARM pool (enqueueVideoMirrorWarm), never the live queue", async () => {
    const t = tickDeps([mrow("tt-1")]);
    const { enqueueWarm: _drop, ...rest } = t.deps;
    await runMemberVideoWarmTick(rest);
    expect(queue.enqueueVideoMirrorWarm).toHaveBeenCalledWith({
      videoId: "tt-1",
      source: "PLATFORM_POST",
      pageUrl: expect.stringMatching(/^https:\/\/www\.tiktok\.com\/@francis\/video\//),
      strategy: "yt-dlp",
    });
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
  });

  it("a claimed post is not re-tried for 24h (the warm cooldown is a Redis key, not a PlatformPost column)", async () => {
    const t = tickDeps([mrow("tt-1")]);
    await runMemberVideoWarmTick(t.deps);
    expect(t.ttl.get(memberVideoWarmClaimKey("tt-1"))).toBe(MEMBER_VIDEO_WARM_COOLDOWN_SEC);
    const out = await runMemberVideoWarmTick(t.deps);
    expect(out).toMatchObject({ cooldown: 1, enqueuedTikTok: 0 });
    expect(t.enqueueWarm).toHaveBeenCalledTimes(1);
  });

  it("an enqueue Redis did not confirm frees the claim, so the next tick retries it", async () => {
    const t = tickDeps([mrow("tt-1")]);
    t.enqueueWarm.mockResolvedValueOnce(false);
    expect(await runMemberVideoWarmTick(t.deps)).toMatchObject({ enqueueFailed: 1 });
    expect(t.store.has(memberVideoWarmClaimKey("tt-1"))).toBe(false);
    expect(await runMemberVideoWarmTick(t.deps)).toMatchObject({ enqueuedTikTok: 1 });
  });

  it("a refused provider tier defers that platform: nothing claimed, nothing counted, retried next tick", async () => {
    let allowed = false;
    const t = tickDeps([mrow("tt-1"), ig("ig-1", { postedAt: new Date(NOW - 2 * HOUR) })], {
      tiktokBudgetOk: async () => allowed,
    });
    expect(await runMemberVideoWarmTick(t.deps)).toMatchObject({ deferredBudget: 1, enqueuedInstagram: 1 });
    expect(t.store.has(memberVideoWarmClaimKey("tt-1"))).toBe(false);
    expect(t.store.get(memberVideoWarmDayKey("2026-11-04"))).toBe(1);
    allowed = true;
    expect(await runMemberVideoWarmTick(t.deps)).toMatchObject({ enqueuedTikTok: 1 });
  });

  it("Instagram: re-reads the row, one Looter2 call, then a direct-fetch warm job with the fresh CDN url", async () => {
    const t = tickDeps([ig("ig-1")]);
    const out = await runMemberVideoWarmTick(t.deps);
    expect(t.readState).toHaveBeenCalledWith("ig-1");
    expect(t.scrapeInstagram).toHaveBeenCalledWith("https://www.instagram.com/reel/IG-1/");
    expect(t.enqueueWarm).toHaveBeenCalledWith({
      videoId: "ig-1",
      source: "PLATFORM_POST",
      sourceUrl: "https://scontent.cdninstagram.com/v/t50/fresh.mp4?oh=1",
      strategy: "direct-fetch",
    });
    expect(out).toMatchObject({ enqueuedInstagram: 1, looter2Calls: 1 });
  });

  it("Instagram mirrored by a coach's click mid-tick: no Looter2 call", async () => {
    const t = tickDeps([ig("ig-1")]);
    t.readState.mockResolvedValueOnce({ mirroredVideoKey: "inspiration/videos/PLATFORM_POST/ig-1.mp4", videoMirrorAttemptedAt: null });
    expect(await runMemberVideoWarmTick(t.deps)).toMatchObject({ changedUnderUs: 1, looter2Calls: 0 });
    expect(t.scrapeInstagram).not.toHaveBeenCalled();
    expect(t.enqueueWarm).not.toHaveBeenCalled();
  });

  it("Instagram scrape that yields nothing keeps the claim: the post is not re-scraped every tick", async () => {
    const t = tickDeps([ig("ig-1")]);
    t.scrapeInstagram.mockResolvedValueOnce(null);
    expect(await runMemberVideoWarmTick(t.deps)).toMatchObject({ scrapeFailed: 1, looter2Calls: 1 });
    expect(await runMemberVideoWarmTick(t.deps)).toMatchObject({ cooldown: 1, looter2Calls: 0 });
    expect(t.scrapeInstagram).toHaveBeenCalledTimes(1);
    expect(t.enqueueWarm).not.toHaveBeenCalled();
  });
});

// ─── The seams that make the warm worth anything ────────────────────────────

/** PlatformPost rows as both the warm worker and the coach play path see them. */
function world() {
  const swept = { storagePath: "videos/creator-1/sp1.mp4", clipsDeletedAt: new Date("2026-10-30") };
  const base = {
    mediaType: "VIDEO",
    mirroredVideoKey: null,
    videoMirrorAttemptedAt: null,
    viewCount: 1,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    postedAt: new Date(NOW - HOUR),
    unifiedVideoLink: null,
    connectedAccount: { username: "francis" },
    facebookCrosspostTarget: null,
  };
  const rows = new Map<string, PostForPlayback>([
    ["v-tt", { ...base, id: "v-tt", platform: "TIKTOK", platformPostId: "7302000000001", permalinkUrl: null,
      scheduledPostTarget: { scheduledPostId: "sp-1", scheduledPost: { video: swept } } } as PostForPlayback],
    ["v-fb", { ...base, id: "v-fb", platform: "FACEBOOK", platformPostId: "1234", permalinkUrl: null, viewCount: 9000,
      scheduledPostTarget: null,
      facebookCrosspostTarget: { scheduledPostId: "sp-1", scheduledPost: { video: swept } } } as PostForPlayback],
  ]);
  const update = vi.fn(async (args: unknown) => {
    const { where, data } = args as { where: { id: string }; data: Record<string, unknown> };
    Object.assign(rows.get(where.id)!, data);
    return {};
  });
  const findUnique = vi.fn(async (args: unknown) => {
    const r = rows.get((args as { where: { id: string } }).where.id);
    return r ? { mirroredVideoKey: r.mirroredVideoKey, videoMirrorAttemptedAt: r.videoMirrorAttemptedAt } : null;
  });
  const other = { update: vi.fn(), findUnique: vi.fn() };
  const mirrorDb = { trendVideo: other, publicCreatorVideo: other, trendingFormatExampleVideo: other, platformPost: { update } } as unknown as VideoMirrorDb;
  const readDb = { trendVideo: other, publicCreatorVideo: other, trendingFormatExampleVideo: other, platformPost: { findUnique } } as unknown as VideoMirrorReadDb;
  return { rows, update, mirrorDb, readDb };
}

const warmJob = {
  videoId: "v-tt",
  source: "PLATFORM_POST" as const,
  pageUrl: "https://www.tiktok.com/@francis/video/7302000000001",
  strategy: "yt-dlp" as const,
  warm: true,
  tier: "warm" as const,
};
const quiet = { warn: () => {}, log: () => {} };
const presign = async (key: string) => `https://ripple-media.s3.amazonaws.com/${key}?sig=1`;
const probe = { userId: "coach-1", probe: true, retry: false };

describe("a warm failure never locks the click path out", () => {
  beforeEach(() => queue.enqueueVideoMirror.mockClear());

  it("the warm job fails, PlatformPost is untouched, and the coach's click still enqueues a live mirror", async () => {
    const w = world();
    await expect(
      runWarmVideoMirrorJob(warmJob, { attemptsMade: 0, configuredAttempts: 1 }, {
        db: w.mirrorDb,
        readDb: w.readDb,
        checkWarmBudget: async () => ({ allowed: true }),
        mirrorTikTok: async () => ({ status: "failed", reason: "fetch-failed", detail: "204" }) as const,
        logger: quiet,
      }),
    ).rejects.toThrow(/fetch-failed/);
    expect(w.update).not.toHaveBeenCalled();
    expect(w.rows.get("v-tt")!.videoMirrorAttemptedAt).toBeNull();

    const res = await playOrgPost(w.rows.get("v-tt")!, probe, { presign });
    expect(await res.json()).toEqual({ state: "preparing", reason: "tiktok-mirror-pending" });
    expect(queue.enqueueVideoMirror).toHaveBeenCalledWith(
      expect.objectContaining({ videoId: "v-tt", source: "PLATFORM_POST", strategy: "yt-dlp" }),
    );
  });
});

describe("a warmed TikTok copy plays for its Facebook sibling", () => {
  it("selector picks the TikTok copy -> warm job mirrors it -> the Facebook copy plays that mirror, free", async () => {
    const w = world();
    // The selector, over the same two copies (one Ripple post, sp-1): TikTok is the pick.
    const [pick] = pickMemberVideoWarms(
      [
        mrow("v-tt", { platformPostId: "7302000000001", ...viaPost("sp-1") }),
        fb("v-fb", { facebookCrosspostTarget: { scheduledPostId: "sp-1", scheduledPost: { video: null } }, viewCount: 9000 }),
      ],
      NOW,
    );
    expect(pick).toMatchObject({ kind: "tiktok", pageUrl: warmJob.pageUrl });

    const key = "inspiration/videos/PLATFORM_POST/v-tt.mp4";
    const out = await runWarmVideoMirrorJob(warmJob, { attemptsMade: 0, configuredAttempts: 1 }, {
      db: w.mirrorDb,
      readDb: w.readDb,
      checkWarmBudget: async () => ({ allowed: true }),
      mirrorTikTok: async () => ({ status: "mirrored", key, bytes: 9, contentType: "video/mp4" }) as const,
      logger: quiet,
    });
    expect(out.status).toBe("mirrored");
    expect(w.rows.get("v-tt")!.mirroredVideoKey).toBe(key);

    // The coach opens the FACEBOOK copy (no bytes path of its own).
    queue.enqueueVideoMirror.mockClear();
    const res = await playOrgPost(w.rows.get("v-fb")!, probe, {
      presign,
      siblings: async () => ({ openedClip: "clip-0", copies: [{ post: w.rows.get("v-tt")!, clip: "clip-1" }] }),
    });
    expect(await res.json()).toEqual({ state: "playable", reason: "mirror", url: await presign(key), playedPostId: "v-tt" });
    expect(queue.enqueueVideoMirror).not.toHaveBeenCalled();
  });
});

// ─── The cron ───────────────────────────────────────────────────────────────

describe("member-video-warm cron", () => {
  const src = readFileSync("worker/index.ts", "utf8");

  it("is registered every 15 minutes on scrape (the warm pool's role) under its own cron lock", () => {
    expect(src).toMatch(
      /if \(roles\.has\("scrape"\)\) cron\.schedule\("\*\/15 \* \* \* \*", \(\) => \{\s*void safeWithCronLock\("member-video-warm", 14 \* 60 \* 1000, async \(\) => \{\s*console\.log\("\[member-video-warm\]", await runMemberVideoWarmTick\(\)\);\s*\}\);\s*\}, \{ name: "member-video-warm" \}\);/,
    );
    expect(src.match(/name: "member-video-warm"/g)).toHaveLength(1);
    expect(CRON_REGISTRY["member-video-warm"]).toEqual({ schedule: "*/15 * * * *", role: "scrape", maxGapMs: 2_700_000 });
    expect(ROLE_QUEUES.scrape).toContain("inspiration-video-mirror-warm");
  });
});
