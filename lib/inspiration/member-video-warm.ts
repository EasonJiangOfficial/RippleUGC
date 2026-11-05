/**
 * Member videos download BEFORE the click (the `member-video-warm` cron).
 *
 * Owner, 2026-11-04, verbatim: "also the videso never load for when I hit on
 * the vids, if theyre scraped why are they not automatically downloaded".
 * This REPLACES the 2026-10-25 rule that only a video a coach opened is
 * mirrored (lib/org/post-playback.ts).
 *
 * Measured on production, 2026-11-04: a coach click on a TikTok copy answered
 * `preparing reason=tiktok-mirror-pending` for 2-9 polls (6-25 s) before it
 * played, and many clicks were abandoned after 2-4 polls. Of the last 60 days'
 * PlatformPost rows only 28 of 5,647 TikTok and 8 of 5,356 Instagram copies
 * were mirrored; YouTube (3,065) and Facebook (2,966) had none and have no
 * path to bytes at all.
 *
 * WHAT ONE TICK DOES (every 15 minutes, scrape role, under its cron lock):
 *  1. SEEDS: unmirrored TikTok / Instagram video PlatformPosts
 *     (VIDEO_MEDIA_TYPES) posted in the last {@link MEMBER_VIDEO_WARM_WINDOW_DAYS}
 *     days, on a live account (`disconnectedAt` null) of a user on ANY org
 *     roster (a BrandMembership row exists). Newest first.
 *  2. For each seed and each roster org whose lens can see it, the video's
 *     copies come from PLAYBACK'S OWN sibling read,
 *     lib/org/post-playback.ts#findSiblingCopiesForPlayback
 *     (loadSameVideoRows + openedVideoGroup under that org's postLensWhere):
 *     the full same-video graph with no date limit, the brand lens and its
 *     marked-irrelevant drop included. The warm sees exactly the group a
 *     coach's click walks.
 *  3. A lens is satisfied when one of its copies has bytes (a mirror, or a
 *     live Ripple clip) or a warm attempt in flight. A video is skipped only
 *     when every lens that sees it is satisfied.
 *  4. Otherwise ONE copy is warmed, from the copies the needing lenses see:
 *     visible in the most needing lenses first, then TikTok (the tiktok-api23
 *     mirror, page URL gated by `isMirrorableTikTokPageUrl`), then Instagram
 *     (a Looter2 single-post re-scrape on the BULK tier, then a direct-fetch
 *     mirror). Facebook and YouTube have no bytes path. A copy whose warm
 *     FAILED in the last 24h is passed over, so a failing TikTok copy falls
 *     back to its Instagram sibling on a later tick (one attempt at a time).
 *  5. RIPPLE-PUBLISHED videos play from their live clip until the clip
 *     retention sweep deletes it (worker/clip-retention-sweep.ts,
 *     CLIP_RETENTION_GRACE_DAYS = 7 after publishing). Once the post is
 *     {@link CLIP_COPY_AFTER_DAYS} days old the clip object is copied server
 *     side (S3 CopyObject, zero provider calls) to the PLATFORM_POST mirror
 *     key and recorded as that copy's `mirroredVideoKey`.
 *  6. Each paid pick goes on the WARM pool (`enqueueVideoMirrorWarm`: warm
 *     queue, `warm: true`, tiktok-api23 "warm" tier, deterministic
 *     `videoMirrorJobId`). Once one copy is mirrored, the playback sibling
 *     fallback plays it for every copy of that video.
 *
 * SPEND. `MEMBER_VIDEO_WARM_DAILY_MAX` (default 300) paid warms per UTC day,
 * fleet-wide: an atomic Redis INCR on a per-day key. FAILS CLOSED: any Redis
 * error or timeout ({@link REDIS_TIMEOUT_MS}) ends the tick with nothing more
 * enqueued. A slot that spent nothing is refunded (cap hit, row changed,
 * provider refusal, enqueue not confirmed, worker skipped before spending).
 * HARD worst case at the cap: a TikTok warm makes up to
 * TIKTOK_RESOLVE_ATTEMPTS = 5 resolve calls and the warm queue never retries a
 * job, so 300 x 5 = 1,500 tiktok-api23 calls/day. The EXPECTATION is ~3.2 per
 * video, ~960/day at the cap. They run on the warm tier, which stops at 45% of
 * the 6,000/day limit. Instagram is one Looter2 call per warm, at most 300/day,
 * on the bulk tier (stops at 80%), plus at most one refunded refusal per tick
 * (<= 96/day), and never more than {@link MAX_LOOTER2_PER_TICK} in one tick.
 * So a warm never spends the headroom a coach's click (interactive tier)
 * needs. Clip copies cost no provider call and do not count against the cap.
 *
 * THE CLICK PATH STAYS LIVE. A warm failure never stamps
 * `PlatformPost.videoMirrorAttemptedAt` (the click path's 24h lockout):
 * lib/inspiration/video-mirror.ts#recordVideoMirrorOutcome writes nothing for
 * a warm PLATFORM_POST failure. The warm's own state is the Redis claim key
 * {@link memberVideoWarmClaimKey}, which the click path never reads:
 * "pending" (in flight), "failed" (24h), "settled" (nothing to do, up to 24h).
 * No schema change.
 *
 * RETENTION: a member mirror lives at
 * `inspiration/videos/PLATFORM_POST/<postId><ext>` and is never deleted (the
 * 2026-10-25 exception); the clip retention sweep never touches those keys.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { sharedRedis } from "@/lib/rate-limit";
import { enqueueVideoMirrorWarm } from "@/lib/queue";
import { copyStorageObject } from "@/lib/storage";
import { utcDateKey } from "@/lib/date-utc";
import { getPlatformVideoUrl } from "@/lib/platform-display";
import { VIDEO_MEDIA_TYPES } from "@/lib/targets/daily-target";
import { postLensWhere, type OrgMemberGate } from "@/lib/org/post-detail";
import {
  PLAYBACK_SELECT,
  findSiblingCopiesForPlayback,
  isStillMediaType,
  type PostForPlayback,
} from "@/lib/org/post-playback";
import { fetchInstagramPostViaRapidApiDetailed } from "@/lib/scrape/instagram-inspiration";
import { checkLooter2Budget } from "@/lib/scrape/looter2-budget";
import { checkTikTokApi23Budget } from "@/lib/scrape/tiktok-api23-budget";
import {
  isMirrorableSourceUrl,
  isMirrorableTikTokPageUrl,
  runWarmVideoMirrorJob,
  shouldEnqueueVideoMirror,
  videoMirrorObjectKey,
  TIKTOK_RESOLVE_ATTEMPTS,
  type RunWarmVideoMirrorJobDeps,
  type VideoMirrorJobPayload,
  type WarmVideoMirrorJobOutcome,
} from "@/lib/inspiration/video-mirror";

/** How far back a seed may be posted (its group has no date limit). */
export const MEMBER_VIDEO_WARM_WINDOW_DAYS = 7;

/** Default paid warms per UTC day, fleet-wide, when the env knob is unset or invalid. */
export const MEMBER_VIDEO_WARM_DEFAULT_DAILY_MAX = 300;

/** A failed warm, or a "nothing to do" verdict, holds the post this long (the warm's own cooldown). */
export const MEMBER_VIDEO_WARM_COOLDOWN_SEC = 24 * 60 * 60;

/** A live clip is copied to the mirror key once the post is this old (the sweep deletes it at 7). */
export const CLIP_COPY_AFTER_DAYS = 5;

/** Paid Instagram calls per tick: keeps a tick short (well inside its 45-min gap probe) and smooths spend. */
export const MAX_LOOTER2_PER_TICK = 40;

/** Same-video group reads (seed x org) per tick: bounds the DB work of a cold start. */
export const MAX_GROUP_READS_PER_TICK = 120;

/** Clip copies per tick (free of provider calls, but each is an S3 copy and a row write). */
export const MAX_CLIP_COPIES_PER_TICK = 20;

/** Consecutive unconfirmed enqueues before the tick stops trying the queue. */
export const MAX_CONSECUTIVE_ENQUEUE_FAILURES = 3;

/** Any one Redis command past this fails the tick closed (a half-open Redis must not hang it). */
export const REDIS_TIMEOUT_MS = 2_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The day counter outlives the UTC day it counts. */
const DAY_KEY_TTL_SEC = 48 * 60 * 60;

/** ponytail: a fixed read ceiling; ~1.3k seed rows a week fleet-wide today. Page it if it binds. */
const MAX_SEEDS = 5_000;

export const memberVideoWarmDayKey = (day: string) => `member-video-warm:day:${day}`;
export const memberVideoWarmClaimKey = (postId: string) => `member-video-warm:claim:${postId}`;

/** The claim values. Absent = no attempt and no verdict in the last 24h. */
export type MemberVideoWarmClaim = "pending" | "failed" | "settled";

/** `MEMBER_VIDEO_WARM_DAILY_MAX`: a non-negative integer (0 turns warming off), else the default. */
export function memberVideoWarmDailyMax(raw: string | undefined = process.env.MEMBER_VIDEO_WARM_DAILY_MAX): number {
  const n = Number(raw?.trim() || NaN);
  return Number.isInteger(n) && n >= 0 ? n : MEMBER_VIDEO_WARM_DEFAULT_DAILY_MAX;
}

/** Playback's own columns, plus the owner. */
export const MEMBER_VIDEO_SEED_SELECT = {
  ...PLAYBACK_SELECT,
  connectedAccount: { select: { username: true, userId: true } },
} satisfies Prisma.PlatformPostSelect;

export type MemberVideoSeed = Prisma.PlatformPostGetPayload<{ select: typeof MEMBER_VIDEO_SEED_SELECT }>;

/** The seeds: unmirrored TikTok / Instagram video rows of roster members' live accounts, newest first. */
export function loadMemberVideoSeeds(now: Date): Promise<MemberVideoSeed[]> {
  return prisma.platformPost.findMany({
    where: {
      postedAt: { gte: new Date(now.getTime() - MEMBER_VIDEO_WARM_WINDOW_DAYS * DAY_MS) },
      platform: { in: ["TIKTOK", "INSTAGRAM"] },
      mediaType: { in: VIDEO_MEDIA_TYPES },
      mirroredVideoKey: null,
      connectedAccount: { disconnectedAt: null, user: { creatorMemberships: { some: {} } } },
    },
    orderBy: [{ postedAt: "desc" }, { id: "asc" }],
    take: MAX_SEEDS,
    select: MEMBER_VIDEO_SEED_SELECT,
  });
}

/** Every roster org of these creators that playback's gate admits (role BRAND, a known kind). */
export async function loadRosterGates(creatorIds: readonly string[]): Promise<Map<string, OrgMemberGate[]>> {
  const rows = await prisma.brandMembership.findMany({
    where: { creatorId: { in: [...creatorIds] } },
    select: { creatorId: true, brandId: true, brand: { select: { role: true, orgType: true } } },
  });
  const out = new Map<string, OrgMemberGate[]>();
  for (const r of rows) {
    const kind = r.brand.orgType;
    if (r.brand.role !== "BRAND" || (kind !== "BRAND" && kind !== "COMMUNITY")) continue;
    const list = out.get(r.creatorId) ?? [];
    list.push({ orgId: r.brandId, orgKind: kind, orgName: "", userId: "" });
    out.set(r.creatorId, list);
  }
  return out;
}

/**
 * The seed ids one org's coach can open: playback's findPostForPlayback lens.
 * A brand-marked-irrelevant seed is left out for that brand: every OTHER copy
 * of the video drops it from its group (openedVideoGroup), so its mirror
 * would only ever play for itself.
 */
export async function seedsInLens(gate: OrgMemberGate, creatorId: string, ids: readonly string[]): Promise<Set<string>> {
  const rows = await prisma.platformPost.findMany({
    where: {
      id: { in: [...ids] },
      connectedAccount: postLensWhere(gate, creatorId),
      ...(gate.orgKind === "BRAND" ? { markedIrrelevantAt: null } : {}),
    },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

/** Post-playback step 2: a published Ripple clip that has not been swept. */
function liveClipPath(p: PostForPlayback): string | null {
  const video = p.scheduledPostTarget?.scheduledPost?.video ?? p.facebookCrosspostTarget?.scheduledPost?.video;
  return video?.storagePath && video.clipsDeletedAt == null ? video.storagePath : null;
}

/** The URL playback would use for this copy (lib/org/post-playback.ts#platformPostPlaybackRow). */
const postUrlOf = (p: PostForPlayback) =>
  getPlatformVideoUrl(String(p.platform), p.platformPostId, p.connectedAccount?.username ?? "", p.permalinkUrl);

/** One lens's view of the video: every copy that org's click reaches, the seed first. */
export interface LensView {
  readonly orgId: string;
  readonly copies: readonly { readonly post: PostForPlayback; readonly clip: string }[];
}

export type WarmDecision =
  | { readonly kind: "tiktok"; readonly post: PostForPlayback; readonly pageUrl: string }
  | { readonly kind: "instagram"; readonly post: PostForPlayback; readonly postUrl: string }
  /** Copy this live clip to this copy's mirror key (free). */
  | { readonly kind: "clip-copy"; readonly post: PostForPlayback; readonly clipPath: string }
  /** A warm attempt for this video is in flight: do nothing, mark nothing. */
  | { readonly kind: "pending" }
  /** Nothing to do for now: hold the seed this many seconds. */
  | { readonly kind: "settle"; readonly ttlSec: number };

/** PURE. What to do for one video, given each lens's copies and every copy's claim (module doc, steps 3-5). */
export function decideVideo(
  lenses: readonly LensView[],
  claims: ReadonlyMap<string, MemberVideoWarmClaim>,
  now: number = Date.now(),
): WarmDecision {
  const SETTLE = { kind: "settle", ttlSec: MEMBER_VIDEO_WARM_COOLDOWN_SEC } as const;
  const needing: LensView[] = [];
  const clipOnly: LensView[] = [];
  let pending = false;
  for (const lens of lenses) {
    const posts = lens.copies.map((c) => c.post);
    if (posts.some((p) => p.mirroredVideoKey)) continue;
    if (posts.some((p) => liveClipPath(p))) clipOnly.push(lens);
    else if (posts.some((p) => claims.get(p.id) === "pending")) pending = true;
    else needing.push(lens);
  }
  const seenBy = (id: string, of: readonly LensView[]) =>
    of.filter((l) => l.copies.some((c) => c.post.id === id)).length;

  if (needing.length > 0) {
    // One candidate per clip (a rail or provider duplicate is the same post), as playback walks them.
    const candidates: { post: PostForPlayback; url: string; kind: "tiktok" | "instagram"; order: number }[] = [];
    const tried = new Set<string>();
    for (const lens of needing) {
      const clips = new Set<string>();
      for (const { post, clip } of lens.copies) {
        if (clips.has(clip)) continue;
        clips.add(clip);
        if (tried.has(post.id)) continue;
        tried.add(post.id);
        // Passed over: any warm claim (a failure in the last 24h), or the click path's own cooldown.
        if (claims.has(post.id) || !shouldEnqueueVideoMirror(post, now)) continue;
        const url = postUrlOf(post);
        if (post.platform === "TIKTOK" && url && isMirrorableTikTokPageUrl(url)) {
          candidates.push({ post, url, kind: "tiktok", order: candidates.length });
        } else if (post.platform === "INSTAGRAM" && url) {
          candidates.push({ post, url, kind: "instagram", order: candidates.length });
        }
      }
    }
    candidates.sort(
      (a, b) =>
        seenBy(b.post.id, needing) - seenBy(a.post.id, needing) ||
        (a.kind === b.kind ? 0 : a.kind === "tiktok" ? -1 : 1) ||
        a.order - b.order,
    );
    const best = candidates[0];
    if (best) {
      return best.kind === "tiktok"
        ? { kind: "tiktok", post: best.post, pageUrl: best.url }
        : { kind: "instagram", post: best.post, postUrl: best.url };
    }
    if (clipOnly.length === 0) return pending ? { kind: "pending" } : SETTLE;
  }

  if (clipOnly.length > 0) {
    const owner = clipOnly
      .flatMap((l) => l.copies.map((c) => c.post))
      .filter((p) => liveClipPath(p))
      .sort((a, b) => seenBy(b.id, clipOnly) - seenBy(a.id, clipOnly))[0];
    const dueAt = owner.postedAt.getTime() + CLIP_COPY_AFTER_DAYS * DAY_MS;
    if (now >= dueAt) return { kind: "clip-copy", post: owner, clipPath: liveClipPath(owner)! };
    // Look again exactly when the copy is due, never later.
    return { kind: "settle", ttlSec: Math.min(MEMBER_VIDEO_WARM_COOLDOWN_SEC, Math.max(60, Math.ceil((dueAt - now) / 1000))) };
  }

  return pending ? { kind: "pending" } : SETTLE;
}

/** Counts only, for the tick's one log line. */
export interface MemberVideoWarmSummary {
  readonly cap: number;
  readonly seeds: number;
  readonly groupReads: number;
  readonly enqueuedTikTok: number;
  readonly enqueuedInstagram: number;
  readonly clipCopied: number;
  readonly clipCopyFailed: number;
  /** Seeds held because they were claimed, failed or settled in the last 24h. */
  readonly cooldown: number;
  readonly settled: number;
  readonly pending: number;
  /** Seeds the daily cap left for tomorrow. */
  readonly droppedByCap: number;
  /** A provider tier was already refused: nothing claimed, retried next tick. */
  readonly deferredBudget: number;
  /** Over MAX_LOOTER2_PER_TICK: nothing claimed, retried next tick. */
  readonly deferredPerTickCap: number;
  /** Over MAX_GROUP_READS_PER_TICK: retried next tick. */
  readonly deferredReadCap: number;
  /** Mirrored or locked out by a click between the read and the paid call. */
  readonly changedUnderUs: number;
  readonly scrapeFailed: number;
  /** Looter2 refused or was indeterminate: slot refunded, Instagram stopped for the tick. */
  readonly looter2Refused: number;
  readonly enqueueFailed: number;
  /** A Redis error or timeout ended the tick (fail closed). */
  readonly redisDown: boolean;
  readonly looter2Calls: number;
  /** Hard ceiling on the tiktok-api23 calls this tick queued (TIKTOK_RESOLVE_ATTEMPTS each). */
  readonly tiktokCallsMax: number;
}

/** The narrow Redis surface used here (the real one is `sharedRedis()`). */
export interface MemberVideoWarmRedis {
  set(key: string, value: string, ex: "EX", ttl: number, mode: "NX" | "XX"): Promise<unknown>;
  mget(...keys: string[]): Promise<(string | null)[]>;
  del(key: string): Promise<unknown>;
  decr(key: string): Promise<unknown>;
  multi(): { incr(key: string): unknown; expire(key: string, ttl: number): unknown; exec(): Promise<unknown> };
}

const defaultRedis = () => sharedRedis() as unknown as MemberVideoWarmRedis;

/** Race one Redis command against a timeout; a late result or rejection is swallowed. */
function timed<T>(p: Promise<T>, ms: number): Promise<T> {
  p.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`redis command timed out after ${ms}ms`)), ms);
    (timer as { unref?: () => void }).unref?.();
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/** INCR the day counter (with its TTL) atomically; the post-increment count. */
async function reserve(redis: MemberVideoWarmRedis, day: string, ms: number): Promise<number> {
  const key = memberVideoWarmDayKey(day);
  const m = redis.multi();
  m.incr(key);
  m.expire(key, DAY_KEY_TTL_SEC);
  const res = (await timed(m.exec(), ms)) as [Error | null, unknown][] | null;
  const [err, count] = res?.[0] ?? [new Error("multi aborted"), null];
  if (err) throw err;
  return Number(count);
}

/** Instagram single post on the BULK tier: the fresh CDN url, a real failure, or a refusal. */
export type InstagramWarmScrape =
  | { readonly kind: "ok"; readonly mediaUrl: string }
  /** The post was looked at and has nothing mirrorable: the claim becomes "failed". */
  | { readonly kind: "failed" }
  /** Budget, 402, 429, an open breaker, or an indeterminate answer: nothing learned. */
  | { readonly kind: "refused" };

export async function scrapeInstagramForWarm(postUrl: string): Promise<InstagramWarmScrape> {
  try {
    const out = await fetchInstagramPostViaRapidApiDetailed(postUrl, { tier: "bulk" });
    if (out.kind === "indeterminate") return { kind: "refused" };
    if (out.kind !== "ok") return { kind: "failed" };
    const url = out.result.mediaUrl;
    return url && isMirrorableSourceUrl(url) ? { kind: "ok", mediaUrl: url } : { kind: "failed" };
  } catch {
    // Looter2BudgetExhaustedError, Looter2PaymentRequiredError, Looter2RateLimitError,
    // Looter2ProviderDegradedError, or anything unexpected: none says the post has no video.
    return { kind: "refused" };
  }
}

export interface MemberVideoWarmDeps {
  readonly now?: () => number;
  readonly cap?: number;
  readonly redis?: MemberVideoWarmRedis;
  readonly redisTimeoutMs?: number;
  readonly loadSeeds?: (now: Date) => Promise<readonly MemberVideoSeed[]>;
  readonly loadGates?: (creatorIds: readonly string[]) => Promise<Map<string, OrgMemberGate[]>>;
  readonly seedsInLens?: (gate: OrgMemberGate, creatorId: string, ids: readonly string[]) => Promise<Set<string>>;
  readonly siblings?: typeof findSiblingCopiesForPlayback;
  /** Re-read one post's live mirror state right before a paid call. */
  readonly readState?: (postId: string) => Promise<{ mirroredVideoKey: string | null; videoMirrorAttemptedAt: Date | null } | null>;
  readonly enqueueWarm?: typeof enqueueVideoMirrorWarm;
  readonly scrapeInstagram?: (postUrl: string) => Promise<InstagramWarmScrape>;
  readonly copyObject?: (src: string, dest: string) => Promise<void>;
  /** Record a clip copy on the row, only while it is still unmirrored. */
  readonly recordMirror?: (postId: string, key: string, now: Date) => Promise<void>;
  readonly tiktokBudgetOk?: () => Promise<boolean>;
  readonly instagramBudgetOk?: () => Promise<boolean>;
}

const defaultReadState = (id: string) =>
  prisma.platformPost.findUnique({ where: { id }, select: { mirroredVideoKey: true, videoMirrorAttemptedAt: true } });

const defaultRecordMirror = async (id: string, key: string, now: Date) => {
  await prisma.platformPost.updateMany({
    where: { id, mirroredVideoKey: null },
    data: { mirroredVideoKey: key, mirroredVideoAt: now },
  });
};

/** The mirror key for a copied clip, keeping the clip's own extension. */
export function clipMirrorKey(postId: string, clipPath: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(clipPath)?.[1]?.toLowerCase();
  const mime = ext === "mov" ? "video/quicktime" : ext === "webm" ? "video/webm" : "video/mp4";
  return videoMirrorObjectKey("PLATFORM_POST", postId, mime);
}

/**
 * One tick. A single post's failure never throws; a Redis error or timeout
 * ends the tick (fail closed). Per paid pick, in order: claim the post
 * ("pending", SET NX) -> reserve a cap slot (INCR) -> for Instagram, re-read
 * the row and scrape -> enqueue. A step that spends nothing gives back what
 * it took. See the PR body for the race answers.
 */
export async function runMemberVideoWarmTick(deps: MemberVideoWarmDeps = {}): Promise<MemberVideoWarmSummary> {
  const clock = deps.now ?? Date.now;
  const cap = deps.cap ?? memberVideoWarmDailyMax();
  const ms = deps.redisTimeoutMs ?? REDIS_TIMEOUT_MS;
  const redis = deps.redis ?? defaultRedis();
  const enqueueWarm = deps.enqueueWarm ?? enqueueVideoMirrorWarm;
  const scrapeInstagram = deps.scrapeInstagram ?? scrapeInstagramForWarm;
  const readState = deps.readState ?? defaultReadState;
  const siblings = deps.siblings ?? findSiblingCopiesForPlayback;
  const inLensOf = deps.seedsInLens ?? seedsInLens;
  const copyObject = deps.copyObject ?? copyStorageObject;
  const recordMirror = deps.recordMirror ?? defaultRecordMirror;
  const budgetOk = {
    tiktok: deps.tiktokBudgetOk ?? (async () => (await checkTikTokApi23Budget("warm")).allowed),
    instagram: deps.instagramBudgetOk ?? (async () => (await checkLooter2Budget("bulk")).allowed),
  };

  const s = {
    cap,
    seeds: 0,
    groupReads: 0,
    enqueuedTikTok: 0,
    enqueuedInstagram: 0,
    clipCopied: 0,
    clipCopyFailed: 0,
    cooldown: 0,
    settled: 0,
    pending: 0,
    droppedByCap: 0,
    deferredBudget: 0,
    deferredPerTickCap: 0,
    deferredReadCap: 0,
    changedUnderUs: 0,
    scrapeFailed: 0,
    looter2Refused: 0,
    enqueueFailed: 0,
    redisDown: false,
    looter2Calls: 0,
    tiktokCallsMax: 0,
  };
  if (cap === 0) return s;

  const allSeeds = (await (deps.loadSeeds ?? loadMemberVideoSeeds)(new Date(clock()))).filter((p) =>
    shouldEnqueueVideoMirror(p, clock()),
  );
  s.seeds = allSeeds.length;
  if (allSeeds.length === 0) return s;

  /** Claim values for these ids. Throws on a Redis error or timeout (the caller fails closed). */
  const readClaims = async (ids: readonly string[]) => {
    const values = await timed(redis.mget(...ids.map(memberVideoWarmClaimKey)), ms);
    const out = new Map<string, MemberVideoWarmClaim>();
    ids.forEach((id, i) => {
      const v = values[i];
      if (v === "pending" || v === "failed" || v === "settled") out.set(id, v);
    });
    return out;
  };
  /** Best effort: a claim that cannot be freed only delays that post's warm. */
  const release = (id: string) => timed(redis.del(memberVideoWarmClaimKey(id)), ms).catch(() => {});
  const refund = (day: string) => timed(redis.decr(memberVideoWarmDayKey(day)), ms).catch(() => {});

  let seedClaims: Map<string, MemberVideoWarmClaim>;
  try {
    seedClaims = await readClaims(allSeeds.map((p) => p.id));
  } catch {
    s.redisDown = true;
    return s;
  }
  const seeds = allSeeds.filter((p) => !seedClaims.has(p.id));
  s.cooldown = allSeeds.length - seeds.length;

  const gates = await (deps.loadGates ?? loadRosterGates)([...new Set(seeds.map((p) => p.connectedAccount.userId))]);
  const visible = new Map<string, Set<string>>(); // `${orgId}:${creatorId}` -> seed ids in that lens
  const visibleTo = async (gate: OrgMemberGate, seed: MemberVideoSeed) => {
    const creatorId = seed.connectedAccount.userId;
    const key = `${gate.orgId}:${creatorId}`;
    if (!visible.has(key)) {
      const ids = seeds.filter((p) => p.connectedAccount.userId === creatorId).map((p) => p.id);
      visible.set(key, await inLensOf(gate, creatorId, ids));
    }
    return visible.get(key)!.has(seed.id);
  };

  const covered = new Set<string>();
  const budget = new Map<"tiktok" | "instagram", boolean>();
  let instagramStopped = false;
  let clipCopies = 0;
  let enqueueFailStreak = 0;

  for (let i = 0; i < seeds.length; i++) {
    const seed = seeds[i];
    if (covered.has(seed.id)) continue;
    const creatorId = seed.connectedAccount.userId;

    // Every lens that can see this seed, through playback's own sibling read.
    const lensGates: OrgMemberGate[] = [];
    for (const gate of gates.get(creatorId) ?? []) {
      if (await visibleTo(gate, seed)) lensGates.push(gate);
    }
    if (s.groupReads + lensGates.length > MAX_GROUP_READS_PER_TICK) {
      s.deferredReadCap++;
      continue;
    }
    const lenses: LensView[] = [];
    for (const gate of lensGates) {
      s.groupReads++;
      const sib = await siblings(gate, creatorId, seed);
      lenses.push({
        orgId: gate.orgId,
        copies: [{ post: seed as PostForPlayback, clip: sib.openedClip }, ...sib.copies].filter(
          (c) => !isStillMediaType(c.post.mediaType),
        ),
      });
    }
    const groupIds = [...new Set([seed.id, ...lenses.flatMap((l) => l.copies.map((c) => c.post.id))])];
    for (const id of groupIds) covered.add(id);

    let claims: Map<string, MemberVideoWarmClaim>;
    try {
      claims = await readClaims(groupIds);
    } catch {
      s.redisDown = true;
      break;
    }
    // No roster lens can open this seed: there is nobody to warm it for.
    const decision: WarmDecision = lenses.length
      ? decideVideo(lenses, claims, clock())
      : { kind: "settle", ttlSec: MEMBER_VIDEO_WARM_COOLDOWN_SEC };

    if (decision.kind === "pending") {
      s.pending++;
      continue;
    }
    if (decision.kind === "settle") {
      try {
        await timed(redis.set(memberVideoWarmClaimKey(seed.id), "settled", "EX", decision.ttlSec, "NX"), ms);
      } catch {
        s.redisDown = true;
        break;
      }
      s.settled++;
      continue;
    }
    if (decision.kind === "clip-copy") {
      if (clipCopies >= MAX_CLIP_COPIES_PER_TICK) continue;
      clipCopies++;
      const key = clipMirrorKey(decision.post.id, decision.clipPath);
      try {
        await copyObject(decision.clipPath, key);
        await recordMirror(decision.post.id, key, new Date(clock()));
        s.clipCopied++;
      } catch {
        s.clipCopyFailed++; // free; the next tick tries again
      }
      continue;
    }

    // A paid pick. A refused tier, or Instagram past its per-tick bound, takes nothing.
    if (decision.kind === "instagram" && instagramStopped) {
      s.deferredBudget++;
      continue;
    }
    if (!budget.has(decision.kind)) {
      budget.set(decision.kind, await budgetOk[decision.kind]().catch(() => true)); // the tier gates fail open themselves
    }
    if (!budget.get(decision.kind)) {
      s.deferredBudget++;
      continue;
    }
    if (decision.kind === "instagram" && s.looter2Calls >= MAX_LOOTER2_PER_TICK) {
      s.deferredPerTickCap++;
      continue;
    }

    const id = decision.post.id;
    const day = utcDateKey(new Date(clock()));
    try {
      const claimed = await timed(
        redis.set(memberVideoWarmClaimKey(id), "pending", "EX", MEMBER_VIDEO_WARM_COOLDOWN_SEC, "NX"),
        ms,
      );
      if (claimed !== "OK") {
        s.cooldown++;
        continue;
      }
    } catch {
      // A timed-out SET may still land: free it, then fail closed.
      await release(id);
      s.redisDown = true;
      break;
    }
    try {
      if ((await reserve(redis, day, ms)) > cap) {
        await refund(day);
        await release(id);
        s.droppedByCap = 1 + seeds.slice(i + 1).filter((p) => !covered.has(p.id)).length;
        break;
      }
    } catch {
      await release(id);
      s.redisDown = true;
      break;
    }
    /** This pick spent nothing: give back the slot and the claim. */
    const undo = async () => {
      await refund(day);
      await release(id);
    };

    let accepted: boolean;
    if (decision.kind === "tiktok") {
      accepted = await enqueueWarm({
        videoId: id,
        source: "PLATFORM_POST",
        pageUrl: decision.pageUrl,
        strategy: "yt-dlp",
        memberWarmDay: day,
      });
      if (accepted) {
        s.enqueuedTikTok++;
        s.tiktokCallsMax = s.enqueuedTikTok * TIKTOK_RESOLVE_ATTEMPTS;
      }
    } else {
      // The seed read is minutes old: a click may have mirrored (or locked out) this copy since.
      const state = await readState(id).catch(() => null);
      if (!state || !shouldEnqueueVideoMirror(state, clock())) {
        await undo();
        s.changedUnderUs++;
        continue;
      }
      s.looter2Calls++;
      const scrape: InstagramWarmScrape = await scrapeInstagram(decision.postUrl).catch(() => ({ kind: "refused" }) as const);
      if (scrape.kind === "refused") {
        // Nothing was learned about the post. Give everything back and stop
        // Instagram for the tick, or the rest of the day's slots would burn
        // in milliseconds on calls that never happen.
        await undo();
        s.looter2Refused++;
        instagramStopped = true;
        continue;
      }
      if (scrape.kind === "failed") {
        // A real answer: this copy has nothing mirrorable. Hold it 24h; a sibling may be tried.
        await timed(redis.set(memberVideoWarmClaimKey(id), "failed", "EX", MEMBER_VIDEO_WARM_COOLDOWN_SEC, "XX"), ms).catch(
          () => {},
        );
        s.scrapeFailed++;
        continue;
      }
      accepted = await enqueueWarm({
        videoId: id,
        source: "PLATFORM_POST",
        sourceUrl: scrape.mediaUrl,
        strategy: "direct-fetch",
        memberWarmDay: day,
      });
      if (accepted) s.enqueuedInstagram++;
    }
    if (accepted) {
      enqueueFailStreak = 0;
      continue;
    }
    // Redis did not confirm the job: give everything back so a later tick retries.
    await undo();
    s.enqueueFailed++;
    if (++enqueueFailStreak >= MAX_CONSECUTIVE_ENQUEUE_FAILURES) break;
  }
  return s;
}

/**
 * The warm worker's body for EVERY warm job (worker/video-mirror.ts). A job
 * the member-video tick enqueued carries `memberWarmDay`; its outcome settles
 * the tick's claim and cap slot:
 *  - skipped-stale / skipped-budget (nothing spent): free the claim, refund the slot;
 *  - skipped (malformed payload, nothing spent): claim "failed", refund the slot;
 *  - a thrown failure (calls were spent): claim "failed", the slot stays used;
 *  - mirrored: nothing (the row now carries its key).
 * Best effort: a settle that cannot reach Redis leaves the claim to expire.
 */
export async function runWarmVideoMirrorJobSettled(
  data: VideoMirrorJobPayload & { readonly memberWarmDay?: string },
  attempt: { attemptsMade: number; configuredAttempts?: number },
  deps: RunWarmVideoMirrorJobDeps,
  redis: () => MemberVideoWarmRedis = defaultRedis,
  ms: number = REDIS_TIMEOUT_MS,
): Promise<WarmVideoMirrorJobOutcome> {
  const day = data.memberWarmDay;
  if (data.source !== "PLATFORM_POST" || !day) return runWarmVideoMirrorJob(data, attempt, deps);
  const key = memberVideoWarmClaimKey(data.videoId);
  const markFailed = () =>
    timed(redis().set(key, "failed", "EX", MEMBER_VIDEO_WARM_COOLDOWN_SEC, "XX"), ms).catch(() => {});
  const refund = () => timed(redis().decr(memberVideoWarmDayKey(day)), ms).catch(() => {});
  let out: WarmVideoMirrorJobOutcome;
  try {
    out = await runWarmVideoMirrorJob(data, attempt, deps);
  } catch (err) {
    await markFailed();
    throw err;
  }
  if (out.status === "skipped-stale" || out.status === "skipped-budget") {
    await refund();
    await timed(redis().del(key), ms).catch(() => {});
  } else if (out.status === "skipped") {
    await refund();
    await markFailed();
  }
  return out;
}
