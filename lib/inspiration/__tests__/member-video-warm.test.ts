/**
 * The member-video warm cron (owner 2026-11-04: "if theyre scraped why are
 * they not automatically downloaded").
 *
 * The tick runs against a fake Prisma that EVALUATES the `where` trees the real
 * code sends (the seed read, the lens checks, playback's own
 * loadSameVideoRows walk and sibling re-read) and projects rows through the
 * real `select`s. So the grouping under test is playback's own
 * (findSiblingCopiesForPlayback), never a stub. Redis, the queue, S3, Looter2
 * and the provider budget gates are doubles: nothing here reaches the network.
 * The real Lua is proven against a real Redis in member-video-warm.real-redis.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach } from "vitest";

type Clip = { storagePath: string; clipsDeletedAt: Date | null };
type Account = {
  userId: string;
  username: string;
  disconnectedAt: Date | null;
  campaign: { brandId: string | null } | null;
  rostered: boolean;
};
type Target = { scheduledPostId: string; publishedAt: Date | null; scheduledPost: { video: Clip | null } } | null;
type Row = {
  id: string;
  platform: string;
  platformPostId: string;
  permalinkUrl: string | null;
  mediaType: string | null;
  mirroredVideoKey: string | null;
  mirroredVideoAt?: Date | null;
  videoMirrorAttemptedAt: Date | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  savedCount: number;
  postedAt: Date;
  markedIrrelevantAt: Date | null;
  unifiedVideoLink: { unifiedVideoId: string } | null;
  account: Account;
  scheduledPostTarget: Target;
  facebookCrosspostTarget: Target;
};

const h = vi.hoisted(() => {
  const world = {
    rows: [] as Row[],
    memberships: [] as { creatorId: string; brandId: string; brand: { role: string; orgType: string } }[],
  };
  const inList = (v: unknown, x: unknown) =>
    v && typeof v === "object" && "in" in (v as object) ? (v as { in: unknown[] }).in.includes(x) : v === x;

  function accountMatches(a: Account, w: Record<string, unknown>): boolean {
    for (const [k, v] of Object.entries(w)) {
      if (k === "userId") {
        if (!inList(v, a.userId)) return false;
      } else if (k === "disconnectedAt") {
        if (v !== null || a.disconnectedAt !== null) return false;
      } else if (k === "OR") {
        if (!(v as Record<string, unknown>[]).some((c) => accountMatches(a, c))) return false;
      } else if (k === "campaignId") {
        if (v !== null || a.campaign !== null) return false;
      } else if (k === "campaign") {
        if (!a.campaign || a.campaign.brandId !== (v as { brandId: string | null }).brandId) return false;
      } else if (k === "user") {
        if (!a.rostered) return false; // { creatorMemberships: { some: {} } }
      } else throw new Error(`unmodelled ConnectedAccount predicate: ${k}`);
    }
    return true;
  }

  function rowMatches(r: Row, w: Record<string, unknown>): boolean {
    for (const [k, v] of Object.entries(w)) {
      if (k === "connectedAccount") {
        if (!accountMatches(r.account, v as Record<string, unknown>)) return false;
      } else if (k === "id" && v && typeof v === "object" && "gt" in (v as object)) {
        if (!(r.id > (v as { gt: string }).gt)) return false;
      } else if (k === "id" || k === "platform" || k === "mediaType") {
        if (!inList(v, r[k])) return false;
      } else if (k === "OR") {
        if (!(v as Record<string, unknown>[]).some((c) => rowMatches(r, c))) return false;
      } else if (k === "AND") {
        if (!(v as Record<string, unknown>[]).every((c) => rowMatches(r, c))) return false;
      } else if (k === "permalinkUrl") {
        if (!r.permalinkUrl?.includes((v as { contains: string }).contains)) return false;
      } else if (k === "postedAt") {
        if (v instanceof Date) {
          if (r.postedAt.getTime() !== v.getTime()) return false;
        } else if ("lt" in (v as object)) {
          if (!(r.postedAt.getTime() < (v as { lt: Date }).lt.getTime())) return false;
        } else if (r.postedAt.getTime() < (v as { gte: Date }).gte.getTime()) return false;
      } else if (k === "mirroredVideoKey" || k === "markedIrrelevantAt") {
        if (v === null ? r[k] !== null : r[k] === null) return false; // null, or { not: null }
      } else if (k === "unifiedVideoLink") {
        if (v === null) {
          if (r.unifiedVideoLink !== null) return false;
        } else if ("unifiedVideo" in (v as object)) {
          // { unifiedVideo: { links: { none: { platformPost: cond } } } }: no row of the same UnifiedVideo matches cond.
          const uv = r.unifiedVideoLink?.unifiedVideoId;
          if (!uv) return false;
          const cond = (v as { unifiedVideo: { links: { none: { platformPost: Record<string, unknown> } } } }).unifiedVideo.links.none
            .platformPost;
          if (world.rows.some((x) => x.unifiedVideoLink?.unifiedVideoId === uv && rowMatches(x, cond))) return false;
        } else {
          const want = (v as { unifiedVideoId: { in: string[] } }).unifiedVideoId.in;
          if (!r.unifiedVideoLink || !want.includes(r.unifiedVideoLink.unifiedVideoId)) return false;
        }
      } else if (k === "scheduledPostTarget" || k === "facebookCrosspostTarget") {
        const sp = r[k]?.scheduledPostId;
        if (!sp || !(v as { scheduledPostId: { in: string[] } }).scheduledPostId.in.includes(sp)) return false;
      } else throw new Error(`unmodelled PlatformPost predicate: ${k}`);
    }
    return true;
  }

  function project(src: Record<string, unknown>, select: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(select)) {
      const val = src[k === "connectedAccount" ? "account" : k];
      if (v === true) out[k] = val;
      else if (v && typeof v === "object") {
        out[k] = val == null ? null : project(val as Record<string, unknown>, (v as { select: Record<string, unknown> }).select);
      }
    }
    return out;
  }

  type Args = { where: Record<string, unknown>; select: Record<string, unknown>; orderBy?: unknown; take?: number };
  const platformPost = {
    findMany: vi.fn(async ({ where, select, orderBy, take }: Args) => {
      let rows = world.rows.filter((r) => rowMatches(r, where));
      if (orderBy) {
        const dir = (orderBy as { postedAt?: string }[])[0]?.postedAt === "asc" ? 1 : -1;
        rows = [...rows].sort((a, b) => dir * (a.postedAt.getTime() - b.postedAt.getTime()) || (a.id < b.id ? -1 : 1));
      }
      return rows.slice(0, take ?? rows.length).map((r) => project(r as unknown as Record<string, unknown>, select));
    }),
    findFirst: vi.fn(),
    findUnique: vi.fn(async ({ where, select }: Args) => {
      const r = world.rows.find((x) => x.id === where.id);
      return r ? project(r as unknown as Record<string, unknown>, select) : null;
    }),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      Object.assign(world.rows.find((x) => x.id === where.id)!, data);
      return {};
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const hit = world.rows.filter((r) => rowMatches(r, where));
      for (const r of hit) Object.assign(r, data);
      return { count: hit.length };
    }),
  };
  const brandMembership = {
    findMany: vi.fn(async ({ where }: { where: { creatorId: { in: string[] } } }) =>
      world.memberships.filter((m) => where.creatorId.in.includes(m.creatorId)),
    ),
  };
  return {
    world,
    prisma: { platformPost, brandMembership },
    queue: { enqueueVideoMirror: vi.fn(async (_j: unknown) => true), enqueueVideoMirrorWarm: vi.fn(async (_j: unknown) => true) },
    storage: {
      createSignedDownloadUrl: vi.fn(),
      copyStorageObject: vi.fn(async (_src: string, _dest: string) => {}),
      extensionForVideoMime: (m: string | null | undefined) => (m === "video/quicktime" ? ".mov" : m === "video/webm" ? ".webm" : ".mp4"),
    },
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));
vi.mock("@/lib/queue", () => h.queue);
vi.mock("@/lib/storage", () => h.storage);
vi.mock("@/lib/community/discord-digest", () => ({
  resolveOrgDiscordConnection: async () => null,
  resolveDigestChannelId: async () => null,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 9, retryAfterSec: 0 }),
  peekRateLimit: async () => ({ allowed: true, remaining: 9, retryAfterSec: 0 }),
  sharedRedis: () => {
    throw new Error("tests inject their own redis");
  },
}));

import {
  MARK_FAILED_IF_TOKEN,
  MARK_FAILED_SEED_SETTLED,
  RESERVE_DAY_SLOT,
  memberVideoWarmClipFailedKey,
  memberVideoWarmFailedTtlSec,
  MAX_LOOTER2_PER_TICK,
  MEMBER_VIDEO_WARM_COOLDOWN_SEC,
  MEMBER_VIDEO_WARM_FAILED_TTL_SEC,
  HOLD_SEC,
  decideVideo,
  loadMemberVideoSeeds,
  memberVideoWarmBackfillDays,
  memberVideoWarmClaimKey,
  memberVideoWarmDailyMax,
  memberVideoWarmDayKey,
  runMemberVideoWarmTick,
  runWarmVideoMirrorJobSettled,
  type InstagramWarmScrape,
  type LensView,
  type MemberVideoWarmClaim,
  type MemberVideoWarmDeps,
  type MemberVideoWarmRedis,
} from "@/lib/inspiration/member-video-warm";
import { VIDEO_MEDIA_TYPES } from "@/lib/targets/daily-target";
import { runWarmVideoMirrorJob, type VideoMirrorDb, type VideoMirrorReadDb } from "@/lib/inspiration/video-mirror";
import {
  findSiblingCopiesForPlayback,
  playOrgPost,
  PLAYBACK_SELECT,
  type PostForPlayback,
} from "@/lib/org/post-playback";
import type { OrgMemberGate } from "@/lib/org/post-detail";
import { CRON_REGISTRY } from "@/lib/worker/cron-registry";
import { ROLE_QUEUES } from "@/lib/worker/roles";

const { world } = h;
const NOW = Date.parse("2026-11-04T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const TOKEN = /^p:[0-9a-f-]{36}$/;

const acct = (over: Partial<Account> = {}): Account => ({
  userId: "creator-1",
  username: "francis",
  disconnectedAt: null,
  campaign: null,
  rostered: true,
  ...over,
});
let pid = 7302000000100;
function row(id: string, over: Partial<Row> = {}): Row {
  return {
    id,
    platform: "TIKTOK",
    platformPostId: String(++pid),
    permalinkUrl: null,
    mediaType: "VIDEO",
    mirroredVideoKey: null,
    videoMirrorAttemptedAt: null,
    viewCount: 1,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    postedAt: new Date(NOW - HOUR),
    markedIrrelevantAt: null,
    unifiedVideoLink: null,
    account: acct(),
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
    ...over,
  };
}
const via = (sp: string, video: Clip | null = null, publishedAt: Date | null = null): Target => ({
  scheduledPostId: sp,
  publishedAt,
  scheduledPost: { video },
});
const ig = (id: string, over: Partial<Row> = {}) =>
  row(id, { platform: "INSTAGRAM", permalinkUrl: `https://www.instagram.com/reel/${id.replace(/\W/g, "")}/`, ...over });
const fb = (id: string, over: Partial<Row> = {}) => row(id, { platform: "FACEBOOK", ...over });
const yt = (id: string, over: Partial<Row> = {}) => row(id, { platform: "YOUTUBE", ...over });
const community = (creatorId = "creator-1", brandId = "org-c") =>
  world.memberships.push({ creatorId, brandId, brand: { role: "BRAND", orgType: "COMMUNITY" } });
const brand = (creatorId = "creator-1", brandId = "org-b") =>
  world.memberships.push({ creatorId, brandId, brand: { role: "BRAND", orgType: "BRAND" } });
const gate = (orgId: string, orgKind: "BRAND" | "COMMUNITY"): OrgMemberGate => ({ orgId, orgKind, orgName: "", userId: "" });
const asPost = (r: Row) =>
  h.prisma.platformPost.findUnique({ where: { id: r.id }, select: PLAYBACK_SELECT }) as unknown as Promise<PostForPlayback>;
const byId = (id: string) => world.rows.find((r) => r.id === id)!;

/**
 * A Redis double with real SET NX and MGET semantics, RESERVE_DAY_SLOT,
 * MARK_FAILED_IF_TOKEN and MARK_FAILED_SEED_SETTLED emulated, an outage and a
 * hang switch. It has NO decrement: nothing may refund.
 */
function fakeRedis(now: () => number = () => NOW) {
  const store = new Map<string, string | number>();
  const ttl = new Map<string, number>();
  const expiresAt = new Map<string, number>();
  const mode = { down: false, hang: false };
  const evals: number[] = [];
  const check = async () => {
    if (mode.hang) await new Promise(() => {});
    if (mode.down) throw new Error("ECONNREFUSED");
    for (const [k, at] of expiresAt) if (at <= now()) (store.delete(k), expiresAt.delete(k));
  };
  const expire = (key: string, seconds: number) => {
    ttl.set(key, seconds);
    expiresAt.set(key, now() + seconds * 1000);
  };
  const redis: MemberVideoWarmRedis = {
    async set(key: string, value: string, a: string, b: number | string, c?: string) {
      await check();
      if (a === "KEEPTTL") {
        if (b === "XX" && !store.has(key)) return null;
        store.set(key, value); // TTL untouched
        return "OK";
      }
      if (c === "NX" && store.has(key)) return null;
      store.set(key, value);
      expire(key, Number(b));
      return "OK";
    },
    async mget(...keys) {
      await check();
      return keys.map((k) => (store.has(k) ? String(store.get(k)) : null));
    },
    async eval(script, _n, key, token, seconds) {
      await check();
      if (script === RESERVE_DAY_SLOT) {
        // ARGV[1] = the cap, ARGV[2] = the TTL: INCR only while under the cap.
        const n = Number(store.get(String(key)) ?? 0);
        if (n >= Number(token)) return 0;
        store.set(String(key), n + 1);
        expire(String(key), Number(seconds));
        return n + 1;
      }
      if (script === MARK_FAILED_SEED_SETTLED) {
        const v = store.get(String(key));
        const at = expiresAt.get(String(key));
        if (!(v === "failed" || (typeof v === "string" && v.startsWith("settled:"))) || !at || at <= now()) return 0;
        store.set(String(key), `settled:${String(token)}`); // ARGV[1] is the re-check ms; the TTL is kept
        return 1;
      }
      if (script !== MARK_FAILED_IF_TOKEN) throw new Error("unexpected script");
      const acted = store.get(String(key)) === token ? 1 : 0;
      if (acted) {
        store.set(String(key), "failed");
        expire(String(key), Number(seconds));
      }
      evals.push(acted);
      return acted;
    },
  };
  /** Seed a key the way the code would (value + TTL). */
  const put = (key: string, value: string, seconds: number) => {
    store.set(key, value);
    expire(key, seconds);
  };
  return { redis, store, ttl, mode, evals, put };
}

const FRESH = "https://scontent.cdninstagram.com/v/t50/fresh.mp4?oh=1";
type Job = Record<string, unknown>;

function tick(over: Partial<MemberVideoWarmDeps> = {}) {
  const clock = { now: NOW };
  const r = fakeRedis(() => clock.now);
  const enqueueWarm = vi.fn(async (_job: Job) => true);
  const scrapeInstagram = vi.fn(async (_url: string): Promise<InstagramWarmScrape> => ({ kind: "ok", mediaUrl: FRESH }));
  const deps: MemberVideoWarmDeps = {
    now: () => clock.now,
    cap: 300,
    redis: r.redis,
    enqueueWarm: enqueueWarm as unknown as MemberVideoWarmDeps["enqueueWarm"],
    scrapeInstagram,
    tiktokBudgetOk: async () => true,
    instagramBudgetOk: async () => true,
    ...over,
  };
  return {
    ...r,
    deps,
    enqueueWarm,
    scrapeInstagram,
    clock,
    run: () => runMemberVideoWarmTick(deps),
    jobs: () => enqueueWarm.mock.calls.map(([j]) => j),
    ids: () => enqueueWarm.mock.calls.map(([j]) => j.videoId),
    day: (d = "2026-11-04") => r.store.get(memberVideoWarmDayKey(d)),
    claim: (id: string) => r.store.get(memberVideoWarmClaimKey(id)),
  };
}

beforeEach(() => {
  world.rows = [];
  world.memberships = [];
  h.queue.enqueueVideoMirror.mockClear();
  h.queue.enqueueVideoMirrorWarm.mockClear();
  h.storage.copyStorageObject.mockReset();
  h.storage.copyStorageObject.mockImplementation(async () => {});
});

// ─── decideVideo (pure) ─────────────────────────────────────────────────────

describe("decideVideo (pure)", () => {
  const pp = (r: Row) => ({ ...r, connectedAccount: { username: r.account.username } }) as unknown as PostForPlayback;
  const lens = (orgId: string, rows: Row[], clips?: string[]): LensView => ({
    orgId,
    copies: rows.map((r, i) => ({ post: pp(r), clip: clips?.[i] ?? r.id })),
  });
  const none = new Map<string, MemberVideoWarmClaim>();
  const decide = (lenses: LensView[], claims = none, allow = { tiktok: true, instagram: true }) =>
    decideVideo(lenses, claims, NOW, allow);

  it("ONE pick per video, the TikTok copy, even when Instagram is newer and most-viewed", () => {
    const d = decide([
      lens("c", [fb("v-fb", { viewCount: 9000 }), row("v-tt"), ig("v-ig", { viewCount: 9_999, postedAt: new Date(NOW - 60_000) })]),
    ]);
    expect(d).toMatchObject({
      kind: "tiktok",
      post: { id: "v-tt" },
      pageUrl: expect.stringMatching(/^https:\/\/www\.tiktok\.com\/@francis\/video\//),
    });
  });

  it("Instagram is the fallback when there is no TikTok copy", () => {
    expect(decide([lens("c", [fb("v-fb"), ig("v-ig")])])).toMatchObject({ kind: "instagram", post: { id: "v-ig" } });
  });

  it("a REFUSED TikTok tier falls back to the Instagram copy; with no Instagram copy it defers (marks nothing)", () => {
    const noTikTok = { tiktok: false, instagram: true };
    expect(decide([lens("c", [row("v-tt"), ig("v-ig")])], none, noTikTok)).toMatchObject({ kind: "instagram", post: { id: "v-ig" } });
    expect(decide([lens("c", [row("v-tt"), fb("v-fb")])], none, noTikTok)).toEqual({ kind: "deferred" });
    expect(decide([lens("c", [row("v-tt"), ig("v-ig")])], none, { tiktok: true, instagram: false })).toMatchObject({ kind: "tiktok" });
  });

  it("a TikTok copy whose warm FAILED falls back to its Instagram sibling", () => {
    const claims = new Map<string, MemberVideoWarmClaim>([["v-tt", "failed"]]);
    expect(decide([lens("c", [row("v-tt"), ig("v-ig")])], claims)).toMatchObject({ kind: "instagram", post: { id: "v-ig" } });
  });

  it("a TikTok copy in the CLICK path's 24h cooldown falls back to Instagram too", () => {
    const d = decide([lens("c", [row("v-tt", { videoMirrorAttemptedAt: new Date(NOW - HOUR) }), ig("v-ig")])]);
    expect(d).toMatchObject({ kind: "instagram", post: { id: "v-ig" } });
  });

  it("an attempt in flight on ANY copy means no second attempt: pending", () => {
    const claims = new Map<string, MemberVideoWarmClaim>([["v-tt", "pending"]]);
    expect(decide([lens("c", [row("v-tt"), ig("v-ig")])], claims)).toEqual({ kind: "pending" });
  });

  it("Facebook-only and YouTube-only videos with no live clip have nothing to warm: settle", () => {
    expect(decide([lens("c", [fb("a")])])).toEqual({ kind: "settle" });
    expect(decide([lens("c", [yt("b"), fb("b2")])])).toEqual({ kind: "settle" });
  });

  it("any mirrored copy in the lens settles the video", () => {
    expect(decide([lens("c", [row("v-tt"), ig("v-ig", { mirroredVideoKey: "k" })])])).toEqual({ kind: "settle" });
  });

  it("skips only when EVERY lens is satisfied, and prefers the copy the most needing lenses see", () => {
    const tt = row("v-tt");
    const igRow = ig("v-ig");
    expect(decide([lens("a", [tt, igRow, row("m", { mirroredVideoKey: "k" })]), lens("b", [igRow, fb("v-fb")])])).toMatchObject({
      kind: "instagram",
      post: { id: "v-ig" },
    });
    expect(decide([lens("a", [tt, igRow]), lens("b", [igRow])])).toMatchObject({ kind: "instagram", post: { id: "v-ig" } });
  });

  it("one candidate per clip: a rail duplicate of a failed copy is the same post, not a new try", () => {
    expect(decide([lens("c", [row("tt-rep"), row("tt-dup")], ["clip-0", "clip-0"])], new Map([["tt-rep", "failed"]]))).toEqual({
      kind: "settle",
    });
  });

  it("a live Ripple clip, on any platform's copy, is a clip copy, even when that copy's PAID warm failed", () => {
    const clip = { storagePath: "videos/c1/sp1.mp4", clipsDeletedAt: null };
    const f = fb("v-fb", { facebookCrosspostTarget: via("sp-1", clip) });
    const y = yt("v-yt", { scheduledPostTarget: via("sp-1", clip) });
    expect(decide([lens("c", [f, y])])).toMatchObject({ kind: "clip", post: { id: "v-fb" }, clipPath: "videos/c1/sp1.mp4" });
    expect(decide([lens("c", [f, y])], new Map([["v-fb", "failed"]]))).toMatchObject({ kind: "clip", post: { id: "v-fb" } });
    // A swept clip is no longer bytes: the video is warmed the paid way.
    const swept = [lens("c", [row("v-tt", { scheduledPostTarget: via("sp-1", { ...clip, clipsDeletedAt: new Date(NOW - HOUR) }) })])];
    expect(decide(swept)).toMatchObject({ kind: "tiktok" });
  });
});

// ─── The read ───────────────────────────────────────────────────────────────

describe("the seeds", () => {
  it("unmirrored video rows of ANY platform, roster members' live accounts, the last 7 days, newest first", async () => {
    h.prisma.platformPost.findMany.mockClear();
    await loadMemberVideoSeeds(new Date(NOW));
    const args = h.prisma.platformPost.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      postedAt: { gte: new Date(NOW - 7 * DAY) },
      mediaType: { in: VIDEO_MEDIA_TYPES },
      mirroredVideoKey: null,
      connectedAccount: { disconnectedAt: null, user: { creatorMemberships: { some: {} } } },
    });
    expect(args.orderBy).toEqual([{ postedAt: "desc" }, { id: "asc" }]);
    expect(Object.keys(args.select)).not.toContain("mediaUrl");
    expect(Object.keys(args.select).some((k) => /Snapshot|Earnings|override/i.test(k))).toBe(false);
  });

  it("the tick warms ONLY roster members, live accounts, video types, inside 7 days", async () => {
    community();
    world.rows.push(
      row("ok"),
      row("old", { postedAt: new Date(NOW - 8 * DAY) }),
      row("gone", { account: acct({ disconnectedAt: new Date(NOW - DAY) }) }),
      row("off-roster", { account: acct({ userId: "creator-9", rostered: false }) }),
      ig("still", { mediaType: "IMAGE" }),
    );
    const t = tick();
    await t.run();
    expect(t.ids()).toEqual(["ok"]);
  });
});

// ─── Playback's own grouping, per org lens (no stub) ────────────────────────

describe("the warm groups exactly as playback does, per org lens", () => {
  it("an OLD mirrored sibling outside the 7-day window still settles the video (full graph, no date limit)", async () => {
    community();
    world.rows.push(
      row("v-tt", { scheduledPostTarget: via("sp-1") }),
      ig("v-ig-old", {
        postedAt: new Date(NOW - 30 * DAY),
        scheduledPostTarget: via("sp-1"),
        mirroredVideoKey: "inspiration/videos/PLATFORM_POST/v-ig-old.mp4",
      }),
    );
    const t = tick();
    expect(await t.run()).toMatchObject({ settled: 1, enqueuedTikTok: 0 });
    expect(t.claim("v-tt")).toBe("settled");
  });

  it("a provider duplicate (same platformPostId, no shared edge) is NOT playback's sibling, so its mirror does not count", async () => {
    community();
    const A = row("dup-a", { platformPostId: "7309999", permalinkUrl: "https://www.tiktok.com/@francis/video/7309999" });
    const B = row("dup-b", {
      platformPostId: "7309999",
      account: acct({ username: "francis2" }),
      mirroredVideoKey: "inspiration/videos/PLATFORM_POST/dup-b.mp4",
    });
    world.rows.push(A, B);
    const sib = await findSiblingCopiesForPlayback(gate("org-c", "COMMUNITY"), "creator-1", await asPost(A));
    expect(sib.copies.map((c) => c.post.id)).toEqual([]);
    const t = tick();
    await t.run();
    expect(t.ids()).toEqual(["dup-a"]);
  });

  it("an org that sees only a Facebook copy (in window) and an OLD Instagram copy still gets one warmed, in the same tick", async () => {
    community("creator-1", "org-c");
    brand("creator-1", "org-b");
    world.rows.push(
      // On another brand's campaign: the community sees it, brand org-b does not.
      row("v-tt", { postedAt: new Date(NOW - 60_000), scheduledPostTarget: via("sp-1"), account: acct({ campaign: { brandId: "org-other" } }) }),
      ig("v-ig-old", { postedAt: new Date(NOW - 10 * DAY), scheduledPostTarget: via("sp-1") }),
      fb("v-fb", { facebookCrosspostTarget: via("sp-1") }),
    );
    const t = tick();
    await t.run();
    expect(t.ids()).toEqual(["v-tt", "v-ig-old"]);
  });

  it("a brand-marked-irrelevant seed is not warmed for that brand (accepted: the brand flagged it)", async () => {
    brand();
    world.rows.push(row("v-tt", { markedIrrelevantAt: new Date(NOW - HOUR) }));
    const t = tick();
    expect(await t.run()).toMatchObject({ settled: 1, enqueuedTikTok: 0 });
  });
});

// ─── The daily cap and the Redis posture ────────────────────────────────────

const fiveTikToks = () => {
  community();
  world.rows.push(...["a", "b", "c", "d", "e"].map((x, i) => row(`tt-${x}`, { postedAt: new Date(NOW - (i + 1) * HOUR) })));
};

describe("the daily cap", () => {
  it("stops at N per UTC day, newest first, logs the rest as droppedByCap; the slot is reserved before any claim", async () => {
    fiveTikToks();
    const t = tick({ cap: 3 });
    expect(await t.run()).toMatchObject({ cap: 3, enqueuedTikTok: 3, droppedByCap: 2, redisDown: false });
    expect(t.ids()).toEqual(["tt-a", "tt-b", "tt-c"]);
    // The over-cap pick never claimed with a token: re-decided free-only and held an hour, like tt-e.
    for (const x of ["d", "e"]) {
      expect(t.claim(`tt-${x}`)).toBe("settled");
      expect(t.ttl.get(memberVideoWarmClaimKey(`tt-${x}`))).toBe(HOLD_SEC);
    }
    expect(t.day()).toBe(3); // the counter never passes the cap
    expect(t.ttl.get(memberVideoWarmDayKey("2026-11-04"))).toBe(48 * 60 * 60);
    expect(await t.run()).toMatchObject({ enqueuedTikTok: 0, cooldown: 5, droppedByCap: 0 });
    expect(t.day()).toBe(3);
    expect(t.enqueueWarm).toHaveBeenCalledTimes(3);
  });

  it("the cap is per UTC day: past midnight UTC the next N go out", async () => {
    fiveTikToks();
    const t = tick({ cap: 3 });
    await t.run();
    t.clock.now = Date.parse("2026-11-05T00:00:01Z");
    expect(await t.run()).toMatchObject({ enqueuedTikTok: 2, cooldown: 3 });
    expect(t.ids()).toEqual(["tt-a", "tt-b", "tt-c", "tt-d", "tt-e"]);
    expect(t.day("2026-11-05")).toBe(2);
  });

  it("FAILS CLOSED: with Redis down, zero jobs and zero Looter2 calls", async () => {
    fiveTikToks();
    world.rows.push(ig("ig-only", { postedAt: new Date(NOW - 60_000) }));
    const t = tick();
    t.mode.down = true;
    expect(await t.run()).toMatchObject({ redisDown: true, enqueuedTikTok: 0, enqueuedInstagram: 0 });
    expect(t.enqueueWarm).not.toHaveBeenCalled();
    expect(t.scrapeInstagram).not.toHaveBeenCalled();
  });

  it("FAILS CLOSED on a HUNG Redis too: every command is timed out, and the tick ends", async () => {
    fiveTikToks();
    const t = tick({ redisTimeoutMs: 20 });
    t.mode.hang = true;
    expect(await t.run()).toMatchObject({ redisDown: true, enqueuedTikTok: 0 });
    expect(t.enqueueWarm).not.toHaveBeenCalled();
  });

  it("MEMBER_VIDEO_WARM_DAILY_MAX: unset/invalid -> 300, a non-negative integer as given, 0 = off (no read)", async () => {
    expect(memberVideoWarmDailyMax(undefined)).toBe(300);
    expect(memberVideoWarmDailyMax("")).toBe(300);
    expect(memberVideoWarmDailyMax("abc")).toBe(300);
    expect(memberVideoWarmDailyMax("-1")).toBe(300);
    expect(memberVideoWarmDailyMax("2.5")).toBe(300);
    expect(memberVideoWarmDailyMax(" 50 ")).toBe(50);
    expect(memberVideoWarmDailyMax("0")).toBe(0);
    const loadSeeds = vi.fn(async (_now: Date) => []);
    await runMemberVideoWarmTick({ cap: 0, loadSeeds, redis: fakeRedis().redis });
    expect(loadSeeds).not.toHaveBeenCalled();
  });

  it("nothing in the module can decrement the day counter (no refund path exists, so it can never go negative)", () => {
    const src = readFileSync("lib/inspiration/member-video-warm.ts", "utf8");
    // Any standalone DECR / DECRBY token (a call, an optional call, a Lua or command string).
    expect(src).not.toMatch(/\bdecr(by)?\b/i);
    expect(src).not.toMatch(/\bincrby\b/i);
  });
});

// ─── The warm pool and the claim ────────────────────────────────────────────

describe("the warm pool and the claim", () => {
  it("enqueues on the WARM pool (enqueueVideoMirrorWarm) with the claim's token; never the live queue", async () => {
    community();
    world.rows.push(row("tt-1"));
    const t = tick();
    const { enqueueWarm: _default, ...deps } = t.deps;
    await runMemberVideoWarmTick(deps);
    expect(h.queue.enqueueVideoMirrorWarm).toHaveBeenCalledWith({
      videoId: "tt-1",
      source: "PLATFORM_POST",
      pageUrl: expect.stringMatching(/^https:\/\/www\.tiktok\.com\/@francis\/video\//),
      strategy: "yt-dlp",
      memberWarmToken: expect.stringMatching(TOKEN),
      memberWarmFailedTtlSec: MEMBER_VIDEO_WARM_FAILED_TTL_SEC,
    });
    expect(h.queue.enqueueVideoMirror).not.toHaveBeenCalled();
  });

  it("the claim holds that token for 24h; it is a Redis key, not a PlatformPost column, and is not re-tried", async () => {
    community();
    world.rows.push(row("tt-1"));
    const t = tick();
    await t.run();
    expect(t.claim("tt-1")).toBe(t.jobs()[0].memberWarmToken);
    expect(t.ttl.get(memberVideoWarmClaimKey("tt-1"))).toBe(MEMBER_VIDEO_WARM_COOLDOWN_SEC);
    expect(await t.run()).toMatchObject({ cooldown: 1, enqueuedTikTok: 0 });
    expect(byId("tt-1").videoMirrorAttemptedAt).toBeNull();
  });

  it("an UNCONFIRMED enqueue may still land: its slot and pending claim are kept; 3 in a row stop paid picks", async () => {
    fiveTikToks();
    const t = tick();
    t.enqueueWarm.mockResolvedValue(false);
    expect(await t.run()).toMatchObject({ enqueueFailed: 3, enqueuedTikTok: 0 });
    expect(t.enqueueWarm).toHaveBeenCalledTimes(3);
    expect(t.day()).toBe(3);
    for (const x of ["a", "b", "c"]) expect(t.claim(`tt-${x}`)).toMatch(TOKEN);
    // The rest were decided free-only after the stop: an hour's hold, no slot.
    expect(t.claim("tt-d")).toBe("settled");
    t.enqueueWarm.mockResolvedValue(true);
    t.clock.now = NOW + HOLD_SEC * 1000 + 60_000;
    expect(await t.run()).toMatchObject({ enqueuedTikTok: 2, cooldown: 3 });
    expect(t.ids().slice(3)).toEqual(["tt-d", "tt-e"]);
  });

  it("a refused TikTok tier: the Instagram sibling is warmed instead; a TikTok-only video waits, untouched", async () => {
    community();
    world.rows.push(
      row("v-tt", { postedAt: new Date(NOW - 60_000), scheduledPostTarget: via("sp-1") }),
      ig("v-ig", { postedAt: new Date(NOW - 2 * 60_000), scheduledPostTarget: via("sp-1") }),
      row("solo-tt", { postedAt: new Date(NOW - HOUR) }),
    );
    const t = tick({ tiktokBudgetOk: async () => false });
    expect(await t.run()).toMatchObject({ enqueuedInstagram: 1, enqueuedTikTok: 0, deferredBudget: 2 });
    expect(t.ids()).toEqual(["v-ig"]);
    // Never paid, never reserved: just held an hour so it is not re-read every tick.
    expect(t.claim("solo-tt")).toBe("settled");
    expect(t.ttl.get(memberVideoWarmClaimKey("solo-tt"))).toBe(HOLD_SEC);
    expect(t.day()).toBe(1);
  });
});

describe("Instagram", () => {
  const igOnly = (n = 1) => {
    community();
    for (let i = 0; i < n; i++) world.rows.push(ig(`ig-${i}`, { postedAt: new Date(NOW - (i + 1) * 60_000) }));
  };

  it("re-reads the row, makes one Looter2 call, then a direct-fetch warm job with the fresh CDN url", async () => {
    igOnly();
    const t = tick();
    expect(await t.run()).toMatchObject({ enqueuedInstagram: 1, looter2Calls: 1 });
    expect(t.scrapeInstagram).toHaveBeenCalledWith("https://www.instagram.com/reel/ig0/");
    expect(t.jobs()).toEqual([
      {
        videoId: "ig-0",
        source: "PLATFORM_POST",
        sourceUrl: FRESH,
        strategy: "direct-fetch",
        memberWarmToken: expect.stringMatching(TOKEN),
        memberWarmFailedTtlSec: MEMBER_VIDEO_WARM_FAILED_TTL_SEC,
      },
    ]);
  });

  it("mirrored by a coach's click mid-tick: no Looter2 call (the slot and claim are simply not reused)", async () => {
    igOnly();
    const t = tick({ readState: async () => ({ mirroredVideoKey: "k", videoMirrorAttemptedAt: null }) });
    expect(await t.run()).toMatchObject({ changedUnderUs: 1, looter2Calls: 0 });
    expect(t.scrapeInstagram).not.toHaveBeenCalled();
  });

  it("a re-read that throws makes no Looter2 call", async () => {
    igOnly();
    const t = tick({ readState: async () => Promise.reject(new Error("db blip")) });
    expect(await t.run()).toMatchObject({ changedUnderUs: 1, looter2Calls: 0 });
    expect(t.scrapeInstagram).not.toHaveBeenCalled();
  });

  it("a REAL scrape failure marks the claim failed (so a sibling is tried next), and is not re-scraped every tick", async () => {
    igOnly();
    const t = tick();
    t.scrapeInstagram.mockResolvedValueOnce({ kind: "failed" });
    expect(await t.run()).toMatchObject({ scrapeFailed: 1, looter2Calls: 1 });
    expect(t.claim("ig-0")).toBe("failed");
    expect(t.ttl.get(memberVideoWarmClaimKey("ig-0"))).toBe(MEMBER_VIDEO_WARM_FAILED_TTL_SEC);
    expect(await t.run()).toMatchObject({ looter2Calls: 0 });
    expect(t.scrapeInstagram).toHaveBeenCalledTimes(1);
  });

  it("a Looter2 REFUSAL (budget, breaker, indeterminate) stops Instagram for the tick: one call, not one per slot", async () => {
    igOnly(5);
    const t = tick();
    t.scrapeInstagram.mockResolvedValue({ kind: "refused" });
    expect(await t.run()).toMatchObject({ looter2Refused: 1, looter2Calls: 1, deferredBudget: 4, enqueuedInstagram: 0 });
    expect(t.scrapeInstagram).toHaveBeenCalledTimes(1);
    expect(t.day()).toBe(1);
    for (let i = 1; i < 5; i++) expect(t.claim(`ig-${i}`)).toBe("settled"); // an hour's hold, no slot
  });

  it(`at most ${MAX_LOOTER2_PER_TICK} Looter2 calls per tick; the rest wait, unreserved and unclaimed`, async () => {
    igOnly(MAX_LOOTER2_PER_TICK + 5);
    const t = tick();
    expect(await t.run()).toMatchObject({ looter2Calls: MAX_LOOTER2_PER_TICK, deferredPerTickCap: 5 });
    expect(t.day()).toBe(MAX_LOOTER2_PER_TICK);
    expect(t.claim(`ig-${MAX_LOOTER2_PER_TICK + 4}`)).toBe("settled"); // held an hour, never reserved
    expect(t.ttl.get(memberVideoWarmClaimKey(`ig-${MAX_LOOTER2_PER_TICK + 4}`))).toBe(HOLD_SEC);
  });
});

// ─── Ripple-published videos ────────────────────────────────────────────────

describe("a Ripple-published video gets a mirror before the clip sweep deletes its clip", () => {
  /** One Ripple post (sp-1) out to TikTok, Instagram and Facebook; `publishedDaysAgo` is the sweep's clock. */
  function published(publishedDaysAgo: number, postedDaysAgo = publishedDaysAgo) {
    community();
    const clip: Clip = { storagePath: "videos/creator-1/sp1.mp4", clipsDeletedAt: null };
    const publishedAt = new Date(NOW - publishedDaysAgo * DAY);
    const postedAt = NOW - postedDaysAgo * DAY;
    world.rows.push(
      row("v-tt", { postedAt: new Date(postedAt + 60_000), scheduledPostTarget: via("sp-1", clip, publishedAt) }),
      ig("v-ig", { postedAt: new Date(postedAt), scheduledPostTarget: via("sp-1", clip, publishedAt) }),
      fb("v-fb", { postedAt: new Date(postedAt), viewCount: 9000, facebookCrosspostTarget: via("sp-1", clip, publishedAt) }),
    );
    return clip;
  }

  it("published 5.5 days ago: a free server-side copy of the clip becomes the mirror, and Facebook plays it after the sweep", async () => {
    const clip = published(5.5);
    const t = tick();
    expect(await t.run()).toMatchObject({ clipCopied: 1, enqueuedTikTok: 0, looter2Calls: 0 });
    expect(h.storage.copyStorageObject).toHaveBeenCalledTimes(1);
    expect(h.storage.copyStorageObject).toHaveBeenCalledWith("videos/creator-1/sp1.mp4", "inspiration/videos/PLATFORM_POST/v-tt.mp4");
    expect(byId("v-tt").mirroredVideoKey).toBe("inspiration/videos/PLATFORM_POST/v-tt.mp4");
    expect(t.day()).toBeUndefined(); // free: not counted against the cap

    clip.clipsDeletedAt = new Date(NOW + 1.5 * DAY); // day 7: the sweep deletes the clip
    const fbPost = await asPost(byId("v-fb"));
    const g = gate("org-c", "COMMUNITY");
    const res = await playOrgPost(fbPost, { userId: "coach-1", probe: true, retry: false }, {
      presign: async (k) => `https://s3.example/${k}?sig=1`,
      siblings: () => findSiblingCopiesForPlayback(g, "creator-1", fbPost),
    });
    expect(await res.json()).toEqual({
      state: "playable",
      reason: "mirror",
      url: "https://s3.example/inspiration/videos/PLATFORM_POST/v-tt.mp4?sig=1",
      playedPostId: "v-tt",
    });
  });

  it("uses the SWEEP's clock (PostTarget.publishedAt), not PlatformPost.postedAt", async () => {
    published(3, 6); // posted 6 days ago, but its target was published only 3 days ago
    const t = tick();
    expect(await t.run()).toMatchObject({ clipCopied: 0, settled: 1 });
    expect(h.storage.copyStorageObject).not.toHaveBeenCalled();
    expect(t.ttl.get(memberVideoWarmClaimKey("v-tt"))).toBe(MEMBER_VIDEO_WARM_COOLDOWN_SEC);
  });

  it("held exactly until the copy is due, never later", async () => {
    published(4.5);
    const t = tick();
    await t.run();
    expect(t.claim("v-tt")).toBe("settled");
    expect(t.ttl.get(memberVideoWarmClaimKey("v-tt"))).toBe(12 * 60 * 60);
  });

  it("a video posted ONLY to Facebook and YouTube still gets its free clip copy", async () => {
    community();
    const clip: Clip = { storagePath: "videos/creator-1/sp2.mp4", clipsDeletedAt: null };
    const publishedAt = new Date(NOW - 5.5 * DAY);
    world.rows.push(
      fb("only-fb", { postedAt: new Date(NOW - 5 * DAY), facebookCrosspostTarget: via("sp-2", clip, publishedAt) }),
      yt("only-yt", { postedAt: new Date(NOW - 5.1 * DAY), scheduledPostTarget: via("sp-2", clip, publishedAt) }),
    );
    const t = tick();
    expect(await t.run()).toMatchObject({ clipCopied: 1 });
    expect(h.storage.copyStorageObject).toHaveBeenCalledWith("videos/creator-1/sp2.mp4", "inspiration/videos/PLATFORM_POST/only-fb.mp4");
    expect(byId("only-fb").mirroredVideoKey).toBe("inspiration/videos/PLATFORM_POST/only-fb.mp4");
  });

  it("a clip copy that FAILS holds the CLIP for 24h: no copy of the same video retries it (and eats the copy budget)", async () => {
    published(5.5);
    h.storage.copyStorageObject.mockRejectedValue(new Error("NoSuchKey"));
    const t = tick();
    expect(await t.run()).toMatchObject({ clipCopyFailed: 1, clipCopied: 0 });
    const held = memberVideoWarmClipFailedKey("videos/creator-1/sp1.mp4");
    expect(t.store.get(held)).toBe(String(NOW + 24 * HOUR)); // the hold's end time
    expect(t.ttl.get(held)).toBe(MEMBER_VIDEO_WARM_COOLDOWN_SEC);
    expect(t.claim("v-tt")).toBeUndefined(); // the owner itself is not marked: a paid warm stays possible
    h.storage.copyStorageObject.mockClear();
    for (const later of [15 * 60 * 1000, 2 * HOUR, 23 * HOUR]) {
      t.clock.now = NOW + later;
      await t.run();
    }
    expect(h.storage.copyStorageObject).not.toHaveBeenCalled();
    t.clock.now = NOW + 24 * HOUR + 60_000;
    h.storage.copyStorageObject.mockResolvedValue(undefined);
    expect(await t.run()).toMatchObject({ clipCopied: 1 });
  });
});

// ─── A failed copy, its sibling, and the budget gates ───────────────────────

describe("a FAILED copy falls back to its sibling, and is paid for at most once per window", () => {
  const worker = (t: ReturnType<typeof tick>) => ({
    db: { ...h.prisma, trendVideo: {}, publicCreatorVideo: {}, trendingFormatExampleVideo: {} } as unknown as VideoMirrorDb,
    readDb: { ...h.prisma, trendVideo: {}, publicCreatorVideo: {}, trendingFormatExampleVideo: {} } as unknown as VideoMirrorReadDb,
    checkWarmBudget: async () => ({ allowed: true }),
    mirrorTikTok: async () => ({ status: "failed", reason: "fetch-failed", detail: "204" }) as const,
    mirrorDirect: async () => ({ status: "failed", reason: "upstream-error", detail: "403" }) as const,
    logger: { warn: () => {}, log: () => {} },
    redis: () => t.redis,
  });
  const fail = async (t: ReturnType<typeof tick>, job: Record<string, unknown>) => {
    const w = worker(t);
    await expect(
      runWarmVideoMirrorJobSettled(
        { ...(job as unknown as Parameters<typeof runWarmVideoMirrorJobSettled>[0]), warm: true, tier: "warm" },
        { attemptsMade: 0, configuredAttempts: 1 },
        w,
        w.redis,
        50,
      ),
    ).rejects.toThrow();
  };

  it("TikTok seed fails -> its OLD Instagram sibling (outside the seed window) is warmed next tick; TikTok is never re-paid in the window", async () => {
    community();
    world.rows.push(
      row("v-tt", { scheduledPostTarget: via("sp-1") }),
      ig("v-ig-old", { postedAt: new Date(NOW - 10 * DAY), scheduledPostTarget: via("sp-1") }),
    );
    const t = tick();
    await t.run();
    expect(t.ids()).toEqual(["v-tt"]);
    await fail(t, t.jobs()[0]);
    expect(t.claim("v-tt")).toBe("failed");

    t.clock.now += 15 * 60 * 1000;
    await t.run();
    expect(t.ids()).toEqual(["v-tt", "v-ig-old"]);
    await fail(t, t.jobs()[1]);

    // Past the old 24h mark, and to the end of the window: neither copy is paid for again.
    for (const later of [25 * HOUR, 3 * DAY, 6.9 * DAY]) {
      t.clock.now = NOW + later;
      await t.run();
    }
    expect(t.ids()).toEqual(["v-tt", "v-ig-old"]);
  });
});

describe("the budget gates fail closed", () => {
  it("a HUNG TikTok gate counts as refused: the Instagram sibling is warmed, a TikTok-only video waits", async () => {
    community();
    world.rows.push(
      row("v-tt", { postedAt: new Date(NOW - 60_000), scheduledPostTarget: via("sp-1") }),
      ig("v-ig", { postedAt: new Date(NOW - 2 * 60_000), scheduledPostTarget: via("sp-1") }),
      row("solo-tt", { postedAt: new Date(NOW - HOUR) }),
    );
    const t = tick({ redisTimeoutMs: 20, tiktokBudgetOk: () => new Promise<boolean>(() => {}) });
    expect(await t.run()).toMatchObject({ enqueuedInstagram: 1, enqueuedTikTok: 0, deferredBudget: 2, redisDown: false });
    expect(t.ids()).toEqual(["v-ig"]);
  });

  it("a THROWING Looter2 gate counts as refused: no Instagram warm, TikTok carries on", async () => {
    community();
    world.rows.push(ig("ig-1", { postedAt: new Date(NOW - 60_000) }), row("tt-1", { postedAt: new Date(NOW - HOUR) }));
    const t = tick({ instagramBudgetOk: async () => Promise.reject(new Error("redis down")) });
    expect(await t.run()).toMatchObject({ enqueuedTikTok: 1, enqueuedInstagram: 0, deferredBudget: 1, looter2Calls: 0 });
    expect(t.scrapeInstagram).not.toHaveBeenCalled();
  });

  it("F3: a refused tier spends NO group reads, so 125 deferred Instagram seeds cannot starve an older TikTok seed", async () => {
    community();
    for (let i = 0; i < 125; i++) world.rows.push(ig(`ig-${i}`, { postedAt: new Date(NOW - (i + 1) * 60_000) }));
    world.rows.push(row("tt-old", { postedAt: new Date(NOW - 3 * DAY) }));
    const t = tick({ instagramBudgetOk: async () => false });
    // The TikTok seed is decided FIRST; the refused Instagram seeds only get the reads that are left.
    expect(await t.run()).toMatchObject({ enqueuedTikTok: 1, deferredBudget: 125, groupReads: 120, deferredReadCap: 6 });
    expect(t.ids()).toEqual(["tt-old"]);
  });

  it("a HUNG Instagram scrape (its budget read stuck on Redis) is timed out and counts as refused", async () => {
    community();
    world.rows.push(ig("ig-1", { postedAt: new Date(NOW - 60_000) }), ig("ig-2", { postedAt: new Date(NOW - 2 * 60_000) }));
    const t = tick({ scrapeTimeoutMs: 20 });
    t.scrapeInstagram.mockImplementation(() => new Promise<InstagramWarmScrape>(() => {}));
    expect(await t.run()).toMatchObject({ looter2Refused: 1, looter2Calls: 1, enqueuedInstagram: 0, deferredBudget: 1 });
  });
});

// ─── The backfill ────────────────────────────────────────────────────────────

describe("MEMBER_VIDEO_WARM_BACKFILL_DAYS (owner 2026-11-05: raise the cap)", () => {
  const seedIds = async (backfillDays: number, take?: number) =>
    (await loadMemberVideoSeeds(new Date(NOW), { backfillDays, take })).map((p) => p.id);
  const uv = (id: string) => ({ unifiedVideoLink: { unifiedVideoId: id } });

  it("parses: unset, invalid or negative -> 0 (off); a non-negative integer as given", () => {
    expect(memberVideoWarmBackfillDays(undefined)).toBe(0);
    expect(memberVideoWarmBackfillDays("")).toBe(0);
    expect(memberVideoWarmBackfillDays("abc")).toBe(0);
    expect(memberVideoWarmBackfillDays("-5")).toBe(0);
    expect(memberVideoWarmBackfillDays("1.5")).toBe(0);
    expect(memberVideoWarmBackfillDays(" 60 ")).toBe(60);
  });

  it("OFF: the seed query is byte-for-byte the pre-backfill one (no pre-filter, no old rows)", async () => {
    h.prisma.platformPost.findMany.mockClear();
    await loadMemberVideoSeeds(new Date(NOW), { backfillDays: 0 });
    expect(h.prisma.platformPost.findMany.mock.calls[0][0].where).toEqual({
      postedAt: { gte: new Date(NOW - 7 * DAY) },
      mediaType: { in: VIDEO_MEDIA_TYPES },
      mirroredVideoKey: null,
      connectedAccount: { disconnectedAt: null, user: { creatorMemberships: { some: {} } } },
    });
    world.rows.push(row("tt-old", { postedAt: new Date(NOW - 30 * DAY) }), row("tt-new"));
    expect(await seedIds(0)).toEqual(["tt-new"]);
  });

  it("ON: old TikTok/Instagram copies inside the backfill window, NEVER old Facebook/YouTube, newest first", async () => {
    world.rows.push(
      fb("fb-new", { postedAt: new Date(NOW - DAY) }),
      row("tt-20", { postedAt: new Date(NOW - 20 * DAY) }),
      ig("ig-30", { postedAt: new Date(NOW - 30 * DAY) }),
      fb("fb-30", { postedAt: new Date(NOW - 30 * DAY) }),
      yt("yt-30", { postedAt: new Date(NOW - 30 * DAY) }),
      row("tt-90", { postedAt: new Date(NOW - 90 * DAY) }),
    );
    expect(await seedIds(60)).toEqual(["fb-new", "tt-20", "ig-30"]);
  });

  it("F7: a huge value is clamped to 3650 days and never makes an Invalid Date", async () => {
    expect(memberVideoWarmBackfillDays("1e9")).toBe(3650);
    expect(memberVideoWarmBackfillDays("99999")).toBe(3650);
    await expect(loadMemberVideoSeeds(new Date(NOW), { backfillDays: 1e9 })).resolves.toEqual([]);
    community();
    world.rows.push(row("tt-1"));
    const t = tick({ backfillDays: 1e9 });
    expect(await t.run()).toMatchObject({ enqueuedTikTok: 1 });
  });

  it("pages on by keyset (postedAt desc, id asc); a later page adds only the keyset condition", async () => {
    world.rows.push(
      row("a", { postedAt: new Date(NOW - 2 * DAY) }),
      row("b", { postedAt: new Date(NOW - 2 * DAY) }),
      row("c", { postedAt: new Date(NOW - 20 * DAY) }),
    );
    const first = await loadMemberVideoSeeds(new Date(NOW), { backfillDays: 60, take: 2 });
    expect(first.map((p) => p.id)).toEqual(["a", "b"]);
    const last = first[first.length - 1];
    h.prisma.platformPost.findMany.mockClear();
    const next = await loadMemberVideoSeeds(new Date(NOW), { backfillDays: 60, take: 2, after: { postedAt: last.postedAt, id: last.id } });
    expect(next.map((p) => p.id)).toEqual(["c"]);
    expect((h.prisma.platformPost.findMany.mock.calls[0][0].where as { AND: unknown[] }).AND[1]).toEqual({
      OR: [{ postedAt: { lt: last.postedAt } }, { postedAt: last.postedAt, id: { gt: "b" } }],
    });
  });

  it("F2: rows that can never be warmed cannot hide the oldest video: the read pages past settled seeds", async () => {
    community();
    for (let i = 0; i < 6; i++) world.rows.push(fb(`dead-${i}`, { postedAt: new Date(NOW - (i + 1) * HOUR) }));
    world.rows.push(row("oldest-tt", { postedAt: new Date(NOW - 40 * DAY) }));
    const t = tick({ backfillDays: 60, seedPageSize: 2 });
    for (let i = 0; i < 6; i++) t.put(memberVideoWarmClaimKey(`dead-${i}`), "settled", MEMBER_VIDEO_WARM_COOLDOWN_SEC);
    expect(await t.run()).toMatchObject({ enqueuedTikTok: 1, cooldown: 6, groupReads: 1 });
    expect(t.ids()).toEqual(["oldest-tt"]);
  });

  it("F2: the paging is bounded per tick (maxSeedPages pages, then the tick stops reading)", async () => {
    community();
    for (let i = 0; i < 10; i++) world.rows.push(fb(`dead-${i}`, { postedAt: new Date(NOW - (i + 1) * HOUR) }));
    const pages = vi.fn((now: Date, page: { take: number; after?: { postedAt: Date; id: string } }) =>
      loadMemberVideoSeeds(now, { backfillDays: 60, ...page }),
    );
    const t = tick({ loadSeeds: pages, seedPageSize: 2, maxSeedPages: 3 });
    for (let i = 0; i < 10; i++) t.put(memberVideoWarmClaimKey(`dead-${i}`), "settled", MEMBER_VIDEO_WARM_COOLDOWN_SEC);
    await t.run();
    expect(pages).toHaveBeenCalledTimes(3);
  });

  it("round 3 #1: a mirror-satisfied video is settled for only a DAY, so a lens that loses the mirror gets a warm", async () => {
    community();
    world.rows.push(
      row("m-tt", { postedAt: new Date(NOW - 21 * DAY), mirroredVideoKey: "inspiration/videos/PLATFORM_POST/m-tt.mp4", ...uv("uv-1") }),
      ig("s-ig", { postedAt: new Date(NOW - 20 * DAY), ...uv("uv-1") }),
    );
    const t = tick({ backfillDays: 60 });
    expect(await t.run()).toMatchObject({ settled: 1, enqueuedInstagram: 0 });
    expect(t.claim("s-ig")).toBe("settled");
    expect(t.ttl.get(memberVideoWarmClaimKey("s-ig"))).toBe(MEMBER_VIDEO_WARM_COOLDOWN_SEC);
    // The mirror's account is disconnected: the lens can no longer reach it. A day later the copy is warmed.
    byId("m-tt").account.disconnectedAt = new Date(NOW + HOUR);
    t.clock.now = NOW + MEMBER_VIDEO_WARM_COOLDOWN_SEC * 1000 + 60_000;
    await t.run();
    expect(t.ids()).toEqual(["s-ig"]);
  });

  it("round 3 #2: refused-tier seeds do not count toward the page bound, so an older allowed seed is still loaded", async () => {
    community();
    for (let i = 0; i < 6; i++) world.rows.push(row(`tt-${i}`, { postedAt: new Date(NOW - (i + 1) * HOUR) }));
    world.rows.push(ig("ig-old", { postedAt: new Date(NOW - 30 * DAY) }));
    const t = tick({ backfillDays: 60, seedPageSize: 2, maxUndecidedSeeds: 2, tiktokBudgetOk: async () => false });
    await t.run();
    expect(t.ids()).toEqual(["ig-old"]);
  });

  it("round 3 #3: a refused-tier seed still gets its FREE clip copy (decided after the allowed seeds)", async () => {
    community();
    const clip: Clip = { storagePath: "videos/creator-1/sp9.mp4", clipsDeletedAt: null };
    world.rows.push(row("only-tt", { postedAt: new Date(NOW - 5.5 * DAY), scheduledPostTarget: via("sp-9", clip, new Date(NOW - 5.5 * DAY)) }));
    const t = tick({ tiktokBudgetOk: async () => false }); // backfill OFF
    expect(await t.run()).toMatchObject({ clipCopied: 1, enqueuedTikTok: 0 });
    expect(byId("only-tt").mirroredVideoKey).toBe("inspiration/videos/PLATFORM_POST/only-tt.mp4");
  });

  it("round 3 #4: a seed waiting on a sibling's pending attempt is held an hour, not re-read every tick", async () => {
    community();
    world.rows.push(
      row("v-tt", { postedAt: new Date(NOW - 60_000), scheduledPostTarget: via("sp-1") }),
      ig("v-ig", { postedAt: new Date(NOW - 2 * 60_000), scheduledPostTarget: via("sp-1") }),
    );
    const t = tick();
    await t.run(); // v-tt is picked (pending); v-ig rides along, covered
    expect(t.ids()).toEqual(["v-tt"]);
    expect(await t.run()).toMatchObject({ pending: 1, groupReads: 1 }); // v-ig sees the pending sibling
    expect(t.claim("v-ig")).toBe("settled");
    expect(t.ttl.get(memberVideoWarmClaimKey("v-ig"))).toBe(HOLD_SEC);
    expect(await t.run()).toMatchObject({ groupReads: 0 });
  });

  describe("round 4 #1: a spent daily cap stops PAID picks only; free clip copies still happen", () => {
    const dueClip = (id: string, sp: string, postedDaysAgo: number) =>
      row(id, {
        postedAt: new Date(NOW - postedDaysAgo * DAY),
        scheduledPostTarget: via(sp, { storagePath: `videos/creator-1/${sp}.mp4`, clipsDeletedAt: null }, new Date(NOW - 5.5 * DAY)),
      });

    it("P1: cap already spent, TikTok refused: the refused seed's due clip is copied, and refused seeds are still held", async () => {
      community();
      world.rows.push(
        ig("paid-ig", { postedAt: new Date(NOW - 60_000) }), // allowed: its paid pick hits the cap
        dueClip("clip-tt", "sp-7", 5.5), // TikTok refused: free-only second pass
        row("solo-tt", { postedAt: new Date(NOW - 6 * DAY) }), // TikTok refused, no clip: held
      );
      const t = tick({ tiktokBudgetOk: async () => false });
      t.put(memberVideoWarmDayKey("2026-11-04"), "300", 48 * 60 * 60);
      for (let i = 0; i < 2; i++) {
        t.clock.now = NOW + i * 15 * 60 * 1000;
        const out = await t.run();
        // The cap seed is held an hour after it hits the cap, so the next tick does not hit it again.
        expect(out).toMatchObject({ enqueuedInstagram: 0, droppedByCap: i === 0 ? 1 : 0, redisDown: false });
        if (i === 0) expect(out.clipCopied).toBe(1);
      }
      expect(byId("clip-tt").mirroredVideoKey).toBe("inspiration/videos/PLATFORM_POST/clip-tt.mp4");
      expect(t.claim("paid-ig")).toBe("settled");
      expect(t.claim("solo-tt")).toBe("settled");
      expect(Number(t.day())).toBe(300);
    });

    it("P1c: an older clip-only ALLOWED seed behind the first paid pick still gets its free clip copy", async () => {
      community();
      world.rows.push(row("paid-tt", { postedAt: new Date(NOW - 60_000) }), dueClip("clip-tt", "sp-8", 5.5));
      const t = tick();
      t.put(memberVideoWarmDayKey("2026-11-04"), "300", 48 * 60 * 60);
      expect(await t.run()).toMatchObject({ clipCopied: 1, enqueuedTikTok: 0, droppedByCap: 1 });
      expect(byId("clip-tt").mirroredVideoKey).toBe("inspiration/videos/PLATFORM_POST/clip-tt.mp4");
    });
  });

  describe("round 5: the seed that stops paid picks still does its free work, and is held at most an hour", () => {
    const clipOf = (sp: string, daysAgo: number | null) =>
      via(sp, { storagePath: `videos/creator-1/${sp}.mp4`, clipsDeletedAt: null }, daysAgo === null ? null : new Date(NOW - daysAgo * DAY));
    // A seed seen by brand org-b (needing a paid pick) and community org-c (clip-only, via a sibling on another deal).
    const twoLensVideo = (seedId: string, clipId: string, clipDaysAgo: number | null, seedAge = 60_000) => {
      world.rows.push(
        row(seedId, { postedAt: new Date(NOW - seedAge), ...uv(`u-${seedId}`) }),
        row(clipId, {
          postedAt: new Date(NOW - 6 * DAY),
          account: acct({ username: "francis2", campaign: { brandId: "org-other" } }),
          ...uv(`u-${seedId}`),
          scheduledPostTarget: clipOf(`sp-${clipId}`, clipDaysAgo),
        }),
      );
    };

    it("A: the seed that hits a spent cap still copies its clip-only lens's due clip, is held an hour, and the counter stays at the cap", async () => {
      community("creator-1", "org-c");
      brand("creator-1", "org-b");
      twoLensVideo("seed", "clipcopy", 5.5);
      const t = tick();
      t.put(memberVideoWarmDayKey("2026-11-04"), "300", 48 * 60 * 60);
      const outs = [];
      for (let i = 0; i < 4; i++) {
        t.clock.now = NOW + i * 15 * 60 * 1000;
        outs.push(await t.run());
      }
      expect(outs[0]).toMatchObject({ clipCopied: 1, droppedByCap: 1, redisDown: false });
      expect(byId("clipcopy").mirroredVideoKey).toBe("inspiration/videos/PLATFORM_POST/clipcopy.mp4");
      expect(t.claim("seed")).toBe("settled");
      expect(t.ttl.get(memberVideoWarmClaimKey("seed"))).toBe(HOLD_SEC);
      // Held: the next ticks never re-read it, so they never hit the spent cap again.
      for (const out of outs.slice(1)) expect(out).toMatchObject({ droppedByCap: 0, groupReads: 0 });
      expect(Number(t.day())).toBe(300);
      expect(t.enqueueWarm).not.toHaveBeenCalled();
      expect(t.scrapeInstagram).not.toHaveBeenCalled();
    });

    it("B: after a queue stop, a seed whose paid pick waits and whose clip is unpublished is held an hour, not a day", async () => {
      community("creator-1", "org-c");
      brand("creator-1", "org-b");
      world.rows.push(...["a", "b", "c"].map((x, i) => row(`q-${x}`, { postedAt: new Date(NOW - (i + 1) * 1000) })));
      twoLensVideo("seed", "clipcopy", null, HOUR);
      const t = tick();
      t.enqueueWarm.mockResolvedValue(false);
      const out = await t.run();
      expect(t.claim("seed")).toBe("settled");
      expect(t.ttl.get(memberVideoWarmClaimKey("seed"))).toBe(HOLD_SEC);
      expect(out).toMatchObject({ enqueueFailed: 3, clipCopied: 0, deferredBudget: 1 });
    });
  });

  it("round 3 #5: the worker marks with the TICK's failed TTL from the job, not its own env (env only for old jobs)", async () => {
    const run = async (extra: Record<string, unknown>) => {
      const r = fakeRedis();
      const token = `p:00000000-0000-4000-8000-00000000000${Object.keys(extra).length}`;
      r.put(memberVideoWarmClaimKey("pp-9"), token, MEMBER_VIDEO_WARM_COOLDOWN_SEC);
      const other = { update: vi.fn(), findUnique: vi.fn() };
      await expect(
        runWarmVideoMirrorJobSettled(
          { videoId: "pp-9", source: "PLATFORM_POST", pageUrl: "https://www.tiktok.com/@u/video/9", strategy: "yt-dlp", warm: true, tier: "warm", memberWarmToken: token, ...extra },
          { attemptsMade: 0, configuredAttempts: 1 },
          {
            db: { trendVideo: other, publicCreatorVideo: other, trendingFormatExampleVideo: other, platformPost: { update: vi.fn() } } as unknown as VideoMirrorDb,
            readDb: {
              trendVideo: other,
              publicCreatorVideo: other,
              trendingFormatExampleVideo: other,
              platformPost: { findUnique: async () => ({ mirroredVideoKey: null, videoMirrorAttemptedAt: null }) },
            } as unknown as VideoMirrorReadDb,
            checkWarmBudget: async () => ({ allowed: true }),
            mirrorTikTok: async () => ({ status: "failed", reason: "fetch-failed", detail: "204" }) as const,
            logger: { warn: () => {}, log: () => {} },
          },
          () => r.redis,
          50,
        ),
      ).rejects.toThrow();
      return r.ttl.get(memberVideoWarmClaimKey("pp-9"));
    };
    // The worker's env has NO backfill; the tick's job says 60 days.
    expect(await run({ memberWarmFailedTtlSec: 60 * DAY / 1000 })).toBe(60 * DAY / 1000);
    expect(await run({})).toBe(MEMBER_VIDEO_WARM_FAILED_TTL_SEC); // an old job: the env
    expect(await run({ memberWarmFailedTtlSec: -5 })).toBe(MEMBER_VIDEO_WARM_FAILED_TTL_SEC); // nonsense: the env
    // Round 4 #4: a carried TTL is clamped to [7 days, 3650 days].
    expect(await run({ memberWarmFailedTtlSec: 3600 })).toBe(MEMBER_VIDEO_WARM_FAILED_TTL_SEC);
    expect(await run({ memberWarmFailedTtlSec: 1e12 })).toBe(3650 * DAY / 1000);
  });

  it("F8: no SQL shortcut trusts a UnifiedVideo link: another user's mirror in the same group never hides a seed", async () => {
    community();
    world.rows.push(
      row("other-tt", {
        postedAt: new Date(NOW - 21 * DAY),
        mirroredVideoKey: "inspiration/videos/PLATFORM_POST/other-tt.mp4",
        account: acct({ userId: "creator-2", username: "someone" }),
        ...uv("uv-x"),
      }),
      ig("mine-ig", { postedAt: new Date(NOW - 20 * DAY), ...uv("uv-x") }),
    );
    const t = tick({ backfillDays: 60 });
    await t.run();
    expect(t.ids()).toEqual(["mine-ig"]);
  });

  it("a large backlog DRAINS in one tick: every video, oldest included, is reached through the pages", async () => {
    community();
    for (const age of [10, 20, 30, 40]) {
      world.rows.push(
        row(`v${age}-tt`, { postedAt: new Date(NOW - age * DAY), ...uv(`uv-${age}`) }),
        ig(`v${age}-ig`, { postedAt: new Date(NOW - age * DAY - 60_000), ...uv(`uv-${age}`) }),
      );
    }
    const t = tick({ backfillDays: 60, seedPageSize: 2 });
    await t.run();
    expect(t.ids()).toEqual(["v10-tt", "v20-tt", "v30-tt", "v40-tt"]);
  });

  it("F1: with the backfill on, a failed mark lasts the backfill window, so a dead copy is paid for ONCE", async () => {
    expect(memberVideoWarmFailedTtlSec(0)).toBe(MEMBER_VIDEO_WARM_FAILED_TTL_SEC);
    expect(memberVideoWarmFailedTtlSec(3)).toBe(MEMBER_VIDEO_WARM_FAILED_TTL_SEC);
    expect(memberVideoWarmFailedTtlSec(60)).toBe(60 * DAY / 1000);
    vi.stubEnv("MEMBER_VIDEO_WARM_BACKFILL_DAYS", "60");
    try {
      community();
      world.rows.push(row("old-tt", { postedAt: new Date(NOW - 30 * DAY) }));
      const t = tick({ backfillDays: 60 });
      await t.run();
      expect(t.ids()).toEqual(["old-tt"]);
      // The warm worker fails the job: its claim turns "failed" for the backfill window (env-driven).
      const job = t.jobs()[0] as unknown as Parameters<typeof runWarmVideoMirrorJobSettled>[0];
      const deps = {
        db: { ...h.prisma, trendVideo: {}, publicCreatorVideo: {}, trendingFormatExampleVideo: {} } as unknown as VideoMirrorDb,
        readDb: { ...h.prisma, trendVideo: {}, publicCreatorVideo: {}, trendingFormatExampleVideo: {} } as unknown as VideoMirrorReadDb,
        checkWarmBudget: async () => ({ allowed: true }),
        mirrorTikTok: async () => ({ status: "failed", reason: "fetch-failed", detail: "204" }) as const,
        logger: { warn: () => {}, log: () => {} },
      };
      await expect(
        runWarmVideoMirrorJobSettled({ ...job, warm: true, tier: "warm" }, { attemptsMade: 0, configuredAttempts: 1 }, deps, () => t.redis, 50),
      ).rejects.toThrow();
      expect(t.ttl.get(memberVideoWarmClaimKey("old-tt"))).toBe(60 * DAY / 1000);
      // Past the old 7-day mark, with the seed still inside the 60-day window: never paid again.
      for (const later of [8 * DAY, 20 * DAY, 29 * DAY]) {
        t.clock.now = NOW + later;
        await t.run();
      }
      expect(t.ids()).toEqual(["old-tt"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a FAILED seed with nothing left to try is held off re-reading, while its key keeps the failed TTL", async () => {
    community();
    world.rows.push(
      row("v-tt", { postedAt: new Date(NOW - HOUR + 60_000), scheduledPostTarget: via("sp-1") }),
      ig("v-ig", { scheduledPostTarget: via("sp-1") }),
    );
    const t = tick();
    t.put(memberVideoWarmClaimKey("v-tt"), "failed", MEMBER_VIDEO_WARM_FAILED_TTL_SEC);
    t.put(memberVideoWarmClaimKey("v-ig"), "failed", (3 * DAY) / 1000);
    expect(await t.run()).toMatchObject({ settled: 1, enqueuedTikTok: 0, enqueuedInstagram: 0 });
    expect(t.claim("v-tt")).toBe(`settled:${NOW + MEMBER_VIDEO_WARM_COOLDOWN_SEC * 1000}`);
    expect(t.ttl.get(memberVideoWarmClaimKey("v-tt"))).toBe(MEMBER_VIDEO_WARM_FAILED_TTL_SEC); // the failed TTL, kept
    expect(await t.run()).toMatchObject({ settled: 1, groupReads: 1 }); // v-ig, whose read v-tt covered last tick
    expect(await t.run()).toMatchObject({ groupReads: 0, cooldown: 2 }); // neither is re-read again
    t.clock.now = NOW + MEMBER_VIDEO_WARM_COOLDOWN_SEC * 1000 + 60_000; // past the re-check time: read again, still never paid
    expect(await t.run()).toMatchObject({ groupReads: 1, enqueuedTikTok: 0, enqueuedInstagram: 0 });
  });

  it("F4: a FAILED seed whose clip copy is not due yet is re-read when it IS due, and the clip is copied", async () => {
    community();
    const clip: Clip = { storagePath: "videos/creator-1/sp1.mp4", clipsDeletedAt: null };
    const publishedAt = new Date(NOW - 4.5 * DAY); // due in 12h: a shorter hold than the 7-day failed mark
    world.rows.push(row("v-tt", { postedAt: new Date(NOW - 4.5 * DAY), scheduledPostTarget: via("sp-1", clip, publishedAt) }));
    const t = tick();
    t.put(memberVideoWarmClaimKey("v-tt"), "failed", MEMBER_VIDEO_WARM_FAILED_TTL_SEC);
    expect(await t.run()).toMatchObject({ settled: 1, clipCopied: 0 });
    const dueAt = publishedAt.getTime() + 5 * DAY;
    expect(t.claim("v-tt")).toBe(`settled:${dueAt}`); // the shorter hold, honoured
    expect(t.ttl.get(memberVideoWarmClaimKey("v-tt"))).toBe(MEMBER_VIDEO_WARM_FAILED_TTL_SEC);
    t.clock.now = dueAt + 60_000;
    expect(await t.run()).toMatchObject({ clipCopied: 1 });
    expect(byId("v-tt").mirroredVideoKey).toBe("inspiration/videos/PLATFORM_POST/v-tt.mp4");
  });
});

// ─── The worker side ────────────────────────────────────────────────────────

describe("runWarmVideoMirrorJobSettled (the warm worker's body)", () => {
  const TOK = "p:00000000-0000-4000-8000-000000000001";
  const job = {
    videoId: "pp-1",
    source: "PLATFORM_POST" as const,
    pageUrl: "https://www.tiktok.com/@francis/video/1",
    strategy: "yt-dlp" as const,
    warm: true,
    tier: "warm" as const,
    memberWarmToken: TOK,
  };
  const COLD = { mirroredVideoKey: null, videoMirrorAttemptedAt: null };
  const FAIL = { checkWarmBudget: async () => ({ allowed: true }), mirrorTikTok: async () => ({ status: "failed", reason: "fetch-failed", detail: "204" }) as const };
  function setup(state: unknown, claim: string | null = TOK) {
    const r = fakeRedis();
    if (claim) r.store.set(memberVideoWarmClaimKey("pp-1"), claim);
    r.store.set(memberVideoWarmDayKey("2026-11-04"), 1);
    const update = vi.fn(async (_a: unknown) => ({}));
    const other = { update: vi.fn(), findUnique: vi.fn() };
    const base = {
      db: { trendVideo: other, publicCreatorVideo: other, trendingFormatExampleVideo: other, platformPost: { update } } as unknown as VideoMirrorDb,
      readDb: {
        trendVideo: other,
        publicCreatorVideo: other,
        trendingFormatExampleVideo: other,
        platformPost: { findUnique: async () => state },
      } as unknown as VideoMirrorReadDb,
      logger: { warn: () => {}, log: () => {} },
    };
    const settle = (over: object = {}, data: object = job) =>
      runWarmVideoMirrorJobSettled(data as typeof job, { attemptsMade: 0, configuredAttempts: 1 }, { ...base, ...over }, () => r.redis, 50);
    return { r, update, settle, claim: () => r.store.get(memberVideoWarmClaimKey("pp-1")), day: () => r.store.get(memberVideoWarmDayKey("2026-11-04")) };
  }

  it("a thrown failure turns THIS job's claim into 'failed' (so a sibling is tried next); row and counter untouched", async () => {
    const t = setup(COLD);
    await expect(t.settle(FAIL)).rejects.toThrow(/fetch-failed/);
    expect(t.claim()).toBe("failed");
    expect(t.r.ttl.get(memberVideoWarmClaimKey("pp-1"))).toBe(MEMBER_VIDEO_WARM_FAILED_TTL_SEC);
    expect(t.day()).toBe(1);
    expect(t.update).not.toHaveBeenCalled();
  });

  it("ONCE per claim: a stalled re-run of the same job acts zero more times", async () => {
    const t = setup(COLD);
    await expect(t.settle(FAIL)).rejects.toThrow();
    await expect(t.settle(FAIL)).rejects.toThrow();
    expect(t.r.evals).toEqual([1, 0]);
    expect(t.claim()).toBe("failed");
  });

  it("a job older than its claim (the post re-claimed by a newer tick) changes nothing", async () => {
    const newer = "p:00000000-0000-4000-8000-000000000002";
    const t = setup(COLD, newer);
    await expect(t.settle(FAIL)).rejects.toThrow();
    expect(t.r.evals).toEqual([0]);
    expect(t.claim()).toBe(newer);
  });

  it("an expired claim is never re-created, and a missing day key is never touched", async () => {
    const t = setup(COLD, null);
    t.r.store.delete(memberVideoWarmDayKey("2026-11-04"));
    await expect(t.settle(FAIL)).rejects.toThrow();
    expect(t.claim()).toBeUndefined();
    expect(t.day()).toBeUndefined();
  });

  it("a skip (nothing spent) settles nothing: the claim just expires; the counter is never touched", async () => {
    const t = setup(COLD);
    expect(await t.settle({ checkWarmBudget: async () => ({ allowed: false }) })).toMatchObject({ status: "skipped-budget" });
    expect(t.claim()).toBe(TOK);
    expect(t.day()).toBe(1);
  });

  it("a job the member tick did not enqueue passes straight through: no Redis touched", async () => {
    const t = setup(COLD);
    const { memberWarmToken: _drop, ...plain } = job;
    await expect(t.settle(FAIL, plain)).rejects.toThrow();
    expect(t.r.evals).toEqual([]);
    expect(t.claim()).toBe(TOK);
  });
});

// ─── The two seams that make the warm worth anything ────────────────────────

describe("end to end over playback's real grouping", () => {
  const warmDeps = () => ({
    db: { ...h.prisma, trendVideo: {}, publicCreatorVideo: {}, trendingFormatExampleVideo: {} } as unknown as VideoMirrorDb,
    readDb: { ...h.prisma, trendVideo: {}, publicCreatorVideo: {}, trendingFormatExampleVideo: {} } as unknown as VideoMirrorReadDb,
    checkWarmBudget: async () => ({ allowed: true }),
    logger: { warn: () => {}, log: () => {} },
  });
  const probe = { userId: "coach-1", probe: true, retry: false };
  const presign = async (k: string) => `https://s3.example/${k}?sig=1`;

  it("tick picks the TikTok copy -> the warm job mirrors it -> the Facebook copy plays it through the REAL sibling read", async () => {
    community();
    const swept: Clip = { storagePath: "videos/creator-1/sp1.mp4", clipsDeletedAt: new Date(NOW - DAY) };
    world.rows.push(
      row("v-tt", { postedAt: new Date(NOW - 6 * DAY), scheduledPostTarget: via("sp-1", swept) }),
      fb("v-fb", { postedAt: new Date(NOW - 6 * DAY), viewCount: 9000, facebookCrosspostTarget: via("sp-1", swept) }),
    );
    const t = tick();
    await t.run();
    const [warm] = t.jobs();
    expect(warm).toMatchObject({ videoId: "v-tt", source: "PLATFORM_POST", strategy: "yt-dlp" });

    const key = "inspiration/videos/PLATFORM_POST/v-tt.mp4";
    const out = await runWarmVideoMirrorJob(
      { ...(warm as unknown as Parameters<typeof runWarmVideoMirrorJob>[0]), warm: true, tier: "warm" },
      { attemptsMade: 0, configuredAttempts: 1 },
      { ...warmDeps(), mirrorTikTok: async () => ({ status: "mirrored", key, bytes: 9, contentType: "video/mp4" }) as const },
    );
    expect(out.status).toBe("mirrored");

    const fbPost = await asPost(byId("v-fb"));
    const g = gate("org-c", "COMMUNITY");
    const res = await playOrgPost(fbPost, probe, { presign, siblings: () => findSiblingCopiesForPlayback(g, "creator-1", fbPost) });
    expect(await res.json()).toEqual({ state: "playable", reason: "mirror", url: await presign(key), playedPostId: "v-tt" });
    expect(h.queue.enqueueVideoMirror).not.toHaveBeenCalled();
  });

  it("a warm FAILURE leaves PlatformPost untouched, and the coach's click still enqueues a live mirror", async () => {
    community();
    world.rows.push(row("v-tt", { platformPostId: "7302000000001" }));
    await expect(
      runWarmVideoMirrorJob(
        {
          videoId: "v-tt",
          source: "PLATFORM_POST",
          pageUrl: "https://www.tiktok.com/@francis/video/7302000000001",
          strategy: "yt-dlp",
          warm: true,
          tier: "warm",
        },
        { attemptsMade: 0, configuredAttempts: 1 },
        { ...warmDeps(), mirrorTikTok: async () => ({ status: "failed", reason: "fetch-failed", detail: "204" }) as const },
      ),
    ).rejects.toThrow(/fetch-failed/);
    expect(byId("v-tt").videoMirrorAttemptedAt).toBeNull();
    expect(byId("v-tt").mirroredVideoKey).toBeNull();

    const res = await playOrgPost(await asPost(byId("v-tt")), probe, { presign });
    expect(await res.json()).toEqual({ state: "preparing", reason: "tiktok-mirror-pending" });
    expect(h.queue.enqueueVideoMirror).toHaveBeenCalledWith(
      expect.objectContaining({ videoId: "v-tt", source: "PLATFORM_POST", strategy: "yt-dlp" }),
    );
  });
});

// ─── The cron and the worker wiring ─────────────────────────────────────────

describe("member-video-warm cron and worker wiring", () => {
  it("is registered every 15 minutes on scrape (the warm pool's role) under its own cron lock", () => {
    const src = readFileSync("worker/index.ts", "utf8");
    expect(src).toMatch(
      /if \(roles\.has\("scrape"\)\) cron\.schedule\("\*\/15 \* \* \* \*", \(\) => \{\s*void safeWithCronLock\("member-video-warm", 14 \* 60 \* 1000, async \(\) => \{\s*console\.log\("\[member-video-warm\]", await runMemberVideoWarmTick\(\)\);\s*\}\);\s*\}, \{ name: "member-video-warm" \}\);/,
    );
    expect(src.match(/name: "member-video-warm"/g)).toHaveLength(1);
    expect(CRON_REGISTRY["member-video-warm"]).toEqual({ schedule: "*/15 * * * *", role: "scrape", maxGapMs: 2_700_000 });
    expect(ROLE_QUEUES.scrape).toContain("inspiration-video-mirror-warm");
  });

  it("the warm worker runs every warm job through the settling wrapper", () => {
    const src = readFileSync("worker/video-mirror.ts", "utf8");
    expect(src.slice(src.indexOf("const videoMirrorWarmWorker"))).toMatch(/return runWarmVideoMirrorJobSettled\(\s*job\.data,/);
    expect(src).not.toMatch(/\brunWarmVideoMirrorJob\(/);
  });
});
