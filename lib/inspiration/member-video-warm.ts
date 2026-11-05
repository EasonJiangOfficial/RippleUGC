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
 * were mirrored; YouTube (3,065) and Facebook (2,966) had none.
 *
 * THE PRINCIPLE: underspend is acceptable; overspend and permanent dead ends
 * are not; fewer states win. So a cap slot is never refunded, and nothing a
 * tick does is ever undone: a slot or a 24h claim that ends up unused is
 * underspend, never a second paid attempt.
 *
 * WHAT ONE TICK DOES (every 15 minutes, scrape role, under its cron lock):
 *  1. SEEDS: every unmirrored video PlatformPost (VIDEO_MEDIA_TYPES, any
 *     platform) posted in the last {@link MEMBER_VIDEO_WARM_WINDOW_DAYS} days,
 *     on a live account of a user on ANY org roster. Newest first. A seed
 *     whose claim is pending or settled is skipped; a FAILED seed still runs,
 *     so its decision can reach a sibling copy (step 4). INTENDED: a Facebook
 *     or YouTube seed can fund a paid warm of a TikTok / Instagram sibling,
 *     even one posted before the window, when that is the only way an org's
 *     lens gets a playable copy (a lens that sees only Facebook must play).
 *  2. PER ORG LENS. For each seed, every roster org whose lens can open it
 *     reads the video's copies through PLAYBACK'S OWN sibling read,
 *     lib/org/post-playback.ts#findSiblingCopiesForPlayback (loadSameVideoRows
 *     + openedVideoGroup under that org's postLensWhere): the full graph, no
 *     date limit, the brand lens and its marked-irrelevant drop included. An
 *     org that sees only a Facebook copy is therefore still checked.
 *  3. A lens is satisfied when one of its copies has bytes (a mirror, or a
 *     live Ripple clip) or a warm attempt in flight. A seed is settled only
 *     when every lens that can see it was checked and is satisfied.
 *  4. Otherwise ONE paid copy, from the copies the needing lenses see: the
 *     copy the most needing lenses see, then TikTok (tiktok-api23, page URL
 *     gated by `isMirrorableTikTokPageUrl`), then Instagram (a Looter2
 *     single-post call on the BULK tier, then a direct-fetch mirror). A
 *     refused TikTok tier falls back to the Instagram copy, and the reverse.
 *     A copy whose paid warm FAILED is passed over for
 *     {@link MEMBER_VIDEO_WARM_FAILED_TTL_SEC} (the whole window), so a failing
 *     TikTok copy falls back to its Instagram sibling and is tried at most
 *     once per window. Facebook and YouTube have no bytes path.
 *  5. RIPPLE-PUBLISHED videos play from their live clip until the clip
 *     retention sweep deletes it (worker/clip-retention-sweep.ts: every target
 *     published more than CLIP_RETENTION_GRACE_DAYS = 7 ago, by
 *     `PostTarget.publishedAt`). Once the copy's own target was published
 *     {@link CLIP_COPY_AFTER_DAYS} days ago (the sweep's clock), the clip
 *     object is copied server side (S3 CopyObject, zero provider calls) to the
 *     PLATFORM_POST mirror key and recorded as that copy's `mirroredVideoKey`.
 *     Any platform's copy can own the clip, Facebook and YouTube included. A
 *     failed copy holds that owner for 24h.
 *  6. Each paid pick goes on the WARM pool (`enqueueVideoMirrorWarm`: warm
 *     queue, `warm: true`, tiktok-api23 "warm" tier, deterministic
 *     `videoMirrorJobId`). Once one copy is mirrored, the playback sibling
 *     fallback plays it for every copy of that video.
 *
 * THE CLAIM: one Redis key per post, {@link memberVideoWarmClaimKey}, which
 * the click path never reads. Three values: a per-enqueue token `p:<uuid>`
 * (an attempt in flight, 24h), "failed" (a paid warm: the whole 7-day window;
 * a clip copy: 24h), "settled" (nothing to do, up to 24h). The warm worker
 * turns ITS token into "failed" when its job fails, by an
 * atomic compare-and-set ({@link MARK_FAILED_IF_TOKEN}); a stale or re-run job
 * whose token is gone changes nothing. A warm failure never stamps
 * `PlatformPost.videoMirrorAttemptedAt` (the click path's 24h lockout). No
 * schema change.
 *
 * SPEND. `MEMBER_VIDEO_WARM_DAILY_MAX` (default 300) paid warms per UTC day,
 * fleet-wide: an atomic Redis INCR on a per-day key, reserved BEFORE the
 * claim, never refunded. FAILS CLOSED: any Redis error or timeout
 * ({@link REDIS_TIMEOUT_MS}) ends the tick. An enqueue Redis did not confirm
 * may still land, so its slot and claim are kept.
 *  - TikTok: up to TIKTOK_RESOLVE_ATTEMPTS = 5 resolve calls per warm (the
 *    warm queue runs `attempts: 1`), so 300 x 5 = 1,500 tiktok-api23 calls
 *    per ENQUEUE day. The expectation is ~3.2 per warm, ~960 at the cap. If
 *    the warm pool is wedged for more than 24h while ticks keep enqueuing,
 *    jobs from several enqueue days can run on one calendar day; each job is
 *    still refused by the warm tier's 45% gate before it spends. RARE
 *    EXCEPTIONS: a job BullMQ re-runs after a stall (maxStalledCount 1) can
 *    spend a second loop, ~10 calls for one slot; and a warm that races a
 *    coach's click for the same video runs its own full loop beside the
 *    click's (the two queues are separate on purpose), so up to 5 calls are
 *    spent twice for that video. Both run on the warm tier, which stops at 45%
 *    of the 6,000/day limit, so no case reaches a click's interactive headroom.
 *  - Instagram: one Looter2 call per warm on the bulk tier (stops at 80%), at
 *    most 300/day and {@link MAX_LOOTER2_PER_TICK} per tick.
 *  - Clip copies cost no provider call and are not counted.
 *
 * BACKFILL (owner, 2026-11-05: "raise the cap"). `MEMBER_VIDEO_WARM_BACKFILL_DAYS`
 * (default 0 = off) adds OLDER seeds: TikTok and Instagram copies only,
 * posted within that many days ({@link loadMemberVideoSeeds}). Old Facebook
 * and YouTube copies are never seeds: they have no bytes path, their clips are
 * long swept, and there are thousands of them. The backlog at launch was
 * 5,125 distinct TikTok/Instagram member videos (43 already mirrored).
 *  - The math, with the cap raised to 800: ~800 x 3.2 = ~2,560 tiktok-api23
 *    calls/day expected (hard ceiling 800 x 5 = 4,000 per enqueue day). That
 *    sits just under the warm tier's ~2,700/day gate (45% of 6,000, a gate on
 *    the day's TOTAL spend), so on a busy day the gate defers the rest; a
 *    deferred job spends nothing and the post is picked again after its
 *    claim lapses. ~5,125 videos drain in roughly a week. Looter2 stays at
 *    most 800/day on the bulk tier and 40 per tick; group reads stay at 120
 *    per tick; Redis still fails closed.
 *  - Draining: the seed read is newest-first with a {@link MAX_SEEDS} take.
 *    With the backfill on, it also drops a copy whose UnifiedVideo group
 *    already holds a mirrored copy that every lens seeing this copy also sees
 *    ({@link MIRRORED_FOR_EVERY_LENS}), so a mirrored video's other copies do
 *    not fill the window and the oldest videos are reached. This is only an
 *    optimization: every remaining seed is still decided from playback's full
 *    grouping.
 *  - A failed old seed keeps the 7-day failed mark, so over a ~1-week
 *    backfill a dead copy is paid for once. Once its video has nothing left
 *    to try, the failed mark becomes "settled" with the SAME remaining TTL:
 *    still passed over, but no longer re-read every tick, so failures cannot
 *    eat the per-tick group-read budget and stall the drain.
 *
 * RETENTION: a member mirror lives at
 * `inspiration/videos/PLATFORM_POST/<postId><ext>` and is never deleted (the
 * 2026-10-25 exception); the clip retention sweep never touches those keys.
 */
import { randomUUID } from "node:crypto";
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

/** A pending or settled claim, and a failed clip copy, live at most this long. */
export const MEMBER_VIDEO_WARM_COOLDOWN_SEC = 24 * 60 * 60;

/**
 * A FAILED paid warm holds its copy for the whole seed window. That is at
 * least the time until any seed that existed at the failure leaves the window
 * (and more than 24h), so a dead copy is paid for at most once per window.
 * Longer than strictly needed for an older seed: underspend only.
 */
export const MEMBER_VIDEO_WARM_FAILED_TTL_SEC = MEMBER_VIDEO_WARM_WINDOW_DAYS * 24 * 60 * 60;

/** Backstop on one Instagram warm scrape (its budget read can hang on Redis): past it, the scrape counts as refused. */
export const SCRAPE_TIMEOUT_MS = 60_000;

/** A live clip is copied once its target was published this long ago (the sweep deletes at 7). */
export const CLIP_COPY_AFTER_DAYS = 5;

/** Paid Instagram calls per tick: keeps a tick short (inside its 45-min gap probe) and smooths spend. */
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

/** ponytail: a fixed read ceiling; ~2k seed rows a week fleet-wide today. Page it if it binds. */
export const MAX_SEEDS = 5_000;

export const memberVideoWarmDayKey = (day: string) => `member-video-warm:day:${day}`;
export const memberVideoWarmClaimKey = (postId: string) => `member-video-warm:claim:${postId}`;

/** A claim as the decision reads it. A token `p:<uuid>` reads as "pending". */
export type MemberVideoWarmClaim = "pending" | "failed" | "settled";

/**
 * Turn a claim that still holds THIS job's token into "failed" (the failed TTL). Atomic,
 * so it acts once per claim: a re-run, or a job older than its claim (whose
 * post another tick has since re-claimed), changes nothing. Never touches the
 * day counter.
 */
export const MARK_FAILED_IF_TOKEN =
  'if redis.call("GET", KEYS[1]) == ARGV[1] then redis.call("SET", KEYS[1], "failed", "EX", tonumber(ARGV[2])) return 1 end return 0';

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

/** `MEMBER_VIDEO_WARM_BACKFILL_DAYS`: a non-negative integer, else 0 (off). */
export function memberVideoWarmBackfillDays(raw: string | undefined = process.env.MEMBER_VIDEO_WARM_BACKFILL_DAYS): number {
  const n = Number(raw?.trim() || NaN);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/**
 * A mirrored copy that EVERY lens seeing a same-video copy also sees, so that
 * copy's decision could only ever be "settle":
 *  - live (`disconnectedAt` null), and on an account every org lens of the
 *    creator shows: unattached, or on a deal with no brand (a brand lens
 *    shows those to every brand; an account on one brand's deal is hidden from
 *    other brands, lib/brand/member-visibility.ts);
 *  - not brand-marked-irrelevant (openedVideoGroup drops those for a brand);
 *  - a video media type (playback drops stills).
 * A UnifiedVideo only ever links one user's posts (every writer checks it), so
 * the mirrored copy is the same creator's, and loadSameVideoRows follows the
 * UnifiedVideo edge to it.
 */
export const MIRRORED_FOR_EVERY_LENS = {
  mirroredVideoKey: { not: null },
  markedIrrelevantAt: null,
  mediaType: { in: VIDEO_MEDIA_TYPES },
  connectedAccount: { disconnectedAt: null, OR: [{ campaignId: null }, { campaign: { brandId: null } }] },
} satisfies Prisma.PlatformPostWhereInput;

/**
 * The seeds: unmirrored video rows of roster members' live accounts, newest
 * first. Always every platform from the last 7 days; with the backfill on,
 * also TikTok/Instagram copies from the last `backfillDays`, minus copies
 * whose UnifiedVideo group already has a {@link MIRRORED_FOR_EVERY_LENS} copy.
 * With the backfill off the query is exactly the pre-backfill one.
 */
export function loadMemberVideoSeeds(
  now: Date,
  opts: { readonly backfillDays?: number; readonly take?: number } = {},
): Promise<MemberVideoSeed[]> {
  const backfillDays = opts.backfillDays ?? memberVideoWarmBackfillDays();
  const since = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const base = {
    mediaType: { in: VIDEO_MEDIA_TYPES },
    mirroredVideoKey: null,
    connectedAccount: { disconnectedAt: null, user: { creatorMemberships: { some: {} } } },
  } satisfies Prisma.PlatformPostWhereInput;
  const where: Prisma.PlatformPostWhereInput =
    backfillDays > 0
      ? {
          ...base,
          OR: [
            { postedAt: { gte: since(MEMBER_VIDEO_WARM_WINDOW_DAYS) } },
            { postedAt: { gte: since(backfillDays) }, platform: { in: ["TIKTOK", "INSTAGRAM"] } },
          ],
          AND: [
            {
              OR: [
                { unifiedVideoLink: null },
                { unifiedVideoLink: { unifiedVideo: { links: { none: { platformPost: MIRRORED_FOR_EVERY_LENS } } } } },
              ],
            },
          ],
        }
      : { postedAt: { gte: since(MEMBER_VIDEO_WARM_WINDOW_DAYS) }, ...base };
  return prisma.platformPost.findMany({
    where,
    orderBy: [{ postedAt: "desc" }, { id: "asc" }],
    take: opts.take ?? MAX_SEEDS,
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
 * of the video drops it from its group (openedVideoGroup).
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
  /** Copy this live clip to this copy's mirror key, once it is due. */
  | { readonly kind: "clip"; readonly post: PostForPlayback; readonly clipPath: string }
  /** A warm attempt for this video is in flight: do nothing, mark nothing. */
  | { readonly kind: "pending" }
  /** A warmable copy exists but its provider tier is refused right now: do nothing, mark nothing. */
  | { readonly kind: "deferred" }
  /** Nothing to do: hold the seed for a day. */
  | { readonly kind: "settle" };

/**
 * PURE. What to do for one video, given each lens's copies, every copy's
 * claim, and which paid tiers may be spent right now (module doc, steps 3-5).
 */
export function decideVideo(
  lenses: readonly LensView[],
  claims: ReadonlyMap<string, MemberVideoWarmClaim>,
  now: number = Date.now(),
  allow: { readonly tiktok: boolean; readonly instagram: boolean } = { tiktok: true, instagram: true },
): WarmDecision {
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
      // Passed over: any warm claim (failed in the last 24h), or the click path's own cooldown.
      if (claims.has(post.id) || !shouldEnqueueVideoMirror(post, now)) continue;
      const url = postUrlOf(post);
      if (post.platform === "TIKTOK" && url && isMirrorableTikTokPageUrl(url)) {
        candidates.push({ post, url, kind: "tiktok", order: candidates.length });
      } else if (post.platform === "INSTAGRAM" && url) {
        candidates.push({ post, url, kind: "instagram", order: candidates.length });
      }
    }
  }
  const best = candidates
    .filter((c) => allow[c.kind])
    .sort(
      (a, b) =>
        seenBy(b.post.id, needing) - seenBy(a.post.id, needing) ||
        (a.kind === b.kind ? 0 : a.kind === "tiktok" ? -1 : 1) ||
        a.order - b.order,
    )[0];
  if (best) {
    return best.kind === "tiktok"
      ? { kind: "tiktok", post: best.post, pageUrl: best.url }
      : { kind: "instagram", post: best.post, postUrl: best.url };
  }

  // The copy whose live clip the most clip-only lenses see; a copy whose clip copy failed sits out a day.
  const owner = clipOnly
    .flatMap((l) => l.copies.map((c) => c.post))
    .filter((p) => liveClipPath(p) && claims.get(p.id) !== "failed")
    .sort((a, b) => seenBy(b.id, clipOnly) - seenBy(a.id, clipOnly))[0];
  if (owner) return { kind: "clip", post: owner, clipPath: liveClipPath(owner)! };

  if (candidates.length > 0) return { kind: "deferred" };
  return pending ? { kind: "pending" } : { kind: "settle" };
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
  /** Seeds held by a claim (in flight, failed or settled in the last 24h). */
  readonly cooldown: number;
  readonly settled: number;
  readonly pending: number;
  /** Seeds the daily cap left for tomorrow. */
  readonly droppedByCap: number;
  /** A provider tier was refused: nothing reserved or claimed, retried next tick. */
  readonly deferredBudget: number;
  /** Over MAX_LOOTER2_PER_TICK: nothing reserved or claimed, retried next tick. */
  readonly deferredPerTickCap: number;
  /** Over MAX_GROUP_READS_PER_TICK: retried next tick. */
  readonly deferredReadCap: number;
  /** Mirrored or locked out by a click between the read and the paid call. */
  readonly changedUnderUs: number;
  readonly scrapeFailed: number;
  /** Looter2 refused or was indeterminate: Instagram stopped for the tick. */
  readonly looter2Refused: number;
  /** Enqueues Redis did not confirm (they may still land, so their slot and claim are kept). */
  readonly enqueueFailed: number;
  /** A Redis error or timeout ended the tick (fail closed). */
  readonly redisDown: boolean;
  readonly looter2Calls: number;
  /** Ceiling on the tiktok-api23 calls this tick queued (TIKTOK_RESOLVE_ATTEMPTS each). */
  readonly tiktokCallsMax: number;
}

/** The narrow Redis surface used here (the real one is `sharedRedis()`). */
export interface MemberVideoWarmRedis {
  set(key: string, value: string, ex: "EX", ttl: number, mode?: "NX"): Promise<unknown>;
  set(key: string, value: string, keep: "KEEPTTL", mode: "XX"): Promise<unknown>;
  mget(...keys: string[]): Promise<(string | null)[]>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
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

/** INCR the day counter (with its TTL) atomically; the post-increment count. Never decremented. */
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

/** {@link MARK_FAILED_IF_TOKEN} for one post: 1 when it acted, 0 when the claim no longer holds the token. */
export async function markClaimFailed(
  redis: MemberVideoWarmRedis,
  postId: string,
  token: string,
  ms: number = REDIS_TIMEOUT_MS,
): Promise<number> {
  return Number(
    await timed(redis.eval(MARK_FAILED_IF_TOKEN, 1, memberVideoWarmClaimKey(postId), token, MEMBER_VIDEO_WARM_FAILED_TTL_SEC), ms),
  );
}

/** Instagram single post on the BULK tier: the fresh CDN url, a real failure, or a refusal. */
export type InstagramWarmScrape =
  | { readonly kind: "ok"; readonly mediaUrl: string }
  /** The post was looked at and has nothing mirrorable. */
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
  readonly scrapeTimeoutMs?: number;
  readonly loadSeeds?: (now: Date) => Promise<readonly MemberVideoSeed[]>;
  readonly loadGates?: (creatorIds: readonly string[]) => Promise<Map<string, OrgMemberGate[]>>;
  readonly seedsInLens?: (gate: OrgMemberGate, creatorId: string, ids: readonly string[]) => Promise<Set<string>>;
  readonly siblings?: typeof findSiblingCopiesForPlayback;
  /** Re-read one post's live mirror state right before a paid call. */
  readonly readState?: (postId: string) => Promise<{ mirroredVideoKey: string | null; videoMirrorAttemptedAt: Date | null } | null>;
  readonly enqueueWarm?: typeof enqueueVideoMirrorWarm;
  readonly scrapeInstagram?: (postUrl: string) => Promise<InstagramWarmScrape>;
  /** The clip's own target's `PostTarget.publishedAt`: the clock the clip retention sweep uses. */
  readonly clipPublishedAt?: (postId: string) => Promise<Date | null>;
  readonly copyObject?: (src: string, dest: string) => Promise<void>;
  /** Record a clip copy on the row, only while it is still unmirrored. */
  readonly recordMirror?: (postId: string, key: string, now: Date) => Promise<void>;
  readonly tiktokBudgetOk?: () => Promise<boolean>;
  readonly instagramBudgetOk?: () => Promise<boolean>;
}

const defaultReadState = (id: string) =>
  prisma.platformPost.findUnique({ where: { id }, select: { mirroredVideoKey: true, videoMirrorAttemptedAt: true } });

/** Same precedence as the clip itself (scheduled target, else the Facebook crosspost leg). */
const defaultClipPublishedAt = async (id: string) => {
  const r = await prisma.platformPost.findUnique({
    where: { id },
    select: {
      scheduledPostTarget: { select: { publishedAt: true } },
      facebookCrosspostTarget: { select: { publishedAt: true } },
    },
  });
  return r?.scheduledPostTarget?.publishedAt ?? r?.facebookCrosspostTarget?.publishedAt ?? null;
};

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
 * ends the tick (fail closed). Per paid pick, in order: reserve a cap slot
 * (INCR) -> claim the post with a fresh token (SET NX) -> for Instagram,
 * re-read the row and scrape -> enqueue. Nothing is given back.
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
  const clipPublishedAt = deps.clipPublishedAt ?? defaultClipPublishedAt;
  const copyObject = deps.copyObject ?? copyStorageObject;
  const recordMirror = deps.recordMirror ?? defaultRecordMirror;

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
      if (v?.startsWith("p:")) out.set(id, "pending");
      else if (v === "failed" || v === "settled") out.set(id, v);
    });
    return out;
  };

  let seedClaims: Map<string, MemberVideoWarmClaim>;
  try {
    seedClaims = await readClaims(allSeeds.map((p) => p.id));
  } catch {
    s.redisDown = true;
    return s;
  }
  // A failed seed stays: its decision passes the failed copy over and can reach a sibling.
  const seeds = allSeeds.filter((p) => seedClaims.get(p.id) !== "pending" && seedClaims.get(p.id) !== "settled");
  s.cooldown = allSeeds.length - seeds.length;
  if (seeds.length === 0) return s;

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
  // The provider tiers, once per tick (each gate fails open on its own).
  // A gate that throws or hangs counts as REFUSED for that platform this tick (fail closed).
  const tiktokOk = await timed((deps.tiktokBudgetOk ?? (async () => (await checkTikTokApi23Budget("warm")).allowed))(), ms).catch(() => false);
  const instagramOk = await timed((deps.instagramBudgetOk ?? (async () => (await checkLooter2Budget("bulk")).allowed))(), ms).catch(() => false);

  const covered = new Set<string>(); // `${orgId}:${postId}`: that org already decided that video this tick
  let instagramStopped = false;
  let clipCopies = 0;
  let enqueueFailStreak = 0;

  for (let i = 0; i < seeds.length; i++) {
    const seed = seeds[i];
    const creatorId = seed.connectedAccount.userId;

    // Every org lens that can open this seed and has not decided this video yet this tick.
    const seeing: OrgMemberGate[] = [];
    for (const gate of gates.get(creatorId) ?? []) {
      if (await visibleTo(gate, seed)) seeing.push(gate);
    }
    const todo = seeing.filter((g) => !covered.has(`${g.orgId}:${seed.id}`));
    if (seeing.length > 0 && todo.length === 0) continue;
    if (s.groupReads + todo.length > MAX_GROUP_READS_PER_TICK) {
      s.deferredReadCap++;
      continue;
    }
    const lenses: LensView[] = [];
    for (const gate of todo) {
      s.groupReads++;
      const sib = await siblings(gate, creatorId, seed);
      const copies = [{ post: seed as PostForPlayback, clip: sib.openedClip }, ...sib.copies].filter(
        (c) => !isStillMediaType(c.post.mediaType),
      );
      for (const c of copies) covered.add(`${gate.orgId}:${c.post.id}`);
      lenses.push({ orgId: gate.orgId, copies });
    }

    let claims: Map<string, MemberVideoWarmClaim>;
    try {
      claims = await readClaims([...new Set([seed.id, ...lenses.flatMap((l) => l.copies.map((c) => c.post.id))])]);
    } catch {
      s.redisDown = true;
      break;
    }
    const instagramAllowed = instagramOk && !instagramStopped && s.looter2Calls < MAX_LOOTER2_PER_TICK;
    // No roster lens can open this seed: there is nobody to warm it for.
    const decision: WarmDecision = lenses.length
      ? decideVideo(lenses, claims, clock(), { tiktok: tiktokOk, instagram: instagramAllowed })
      : { kind: "settle" };

    /** Hold the seed, but only when EVERY lens that can see it decided it here. False = Redis is down. */
    const settle = async (ttlSec: number) => {
      if (todo.length < seeing.length) return true;
      try {
        // A failed seed with nothing left to try becomes "settled" with its REMAINING failed TTL: still
        // passed over exactly as long, but no longer re-read every tick (it would eat the read budget).
        if (seedClaims.has(seed.id)) await timed(redis.set(memberVideoWarmClaimKey(seed.id), "settled", "KEEPTTL", "XX"), ms);
        else await timed(redis.set(memberVideoWarmClaimKey(seed.id), "settled", "EX", ttlSec, "NX"), ms);
      } catch {
        s.redisDown = true;
        return false;
      }
      s.settled++;
      return true;
    };

    if (decision.kind === "pending") {
      s.pending++;
      continue;
    }
    if (decision.kind === "deferred") {
      if (s.looter2Calls >= MAX_LOOTER2_PER_TICK) s.deferredPerTickCap++;
      else s.deferredBudget++;
      continue;
    }
    if (decision.kind === "settle") {
      if (!(await settle(MEMBER_VIDEO_WARM_COOLDOWN_SEC))) break;
      continue;
    }
    if (decision.kind === "clip") {
      // The sweep's clock: due CLIP_COPY_AFTER_DAYS after this copy's target was published.
      const publishedAt = await clipPublishedAt(decision.post.id).catch(() => null);
      const dueAt = publishedAt ? publishedAt.getTime() + CLIP_COPY_AFTER_DAYS * DAY_MS : null;
      if (dueAt === null || clock() < dueAt) {
        // Not published: the sweep never deletes it. Not due: look again exactly when it is, never later.
        const ttl = dueAt === null ? MEMBER_VIDEO_WARM_COOLDOWN_SEC : Math.ceil((dueAt - clock()) / 1000);
        if (!(await settle(Math.min(MEMBER_VIDEO_WARM_COOLDOWN_SEC, Math.max(60, ttl))))) break;
        continue;
      }
      if (clipCopies >= MAX_CLIP_COPIES_PER_TICK) continue;
      clipCopies++;
      const key = clipMirrorKey(decision.post.id, decision.clipPath);
      try {
        await copyObject(decision.clipPath, key);
        await recordMirror(decision.post.id, key, new Date(clock()));
        Object.assign(decision.post, { mirroredVideoKey: key }); // the next lens this tick sees it
        s.clipCopied++;
      } catch {
        // A broken clip sits out a day instead of eating every tick's copy budget.
        s.clipCopyFailed++;
        await timed(redis.set(memberVideoWarmClaimKey(decision.post.id), "failed", "EX", MEMBER_VIDEO_WARM_COOLDOWN_SEC), ms).catch(
          () => {},
        );
      }
      continue;
    }

    // A paid pick: reserve the slot, then claim the post. Neither is ever given back.
    const id = decision.post.id;
    try {
      if ((await reserve(redis, utcDateKey(new Date(clock())), ms)) > cap) {
        s.droppedByCap = seeds.length - i;
        break;
      }
    } catch {
      s.redisDown = true;
      break;
    }
    const token = `p:${randomUUID()}`;
    try {
      const claimed = await timed(redis.set(memberVideoWarmClaimKey(id), token, "EX", MEMBER_VIDEO_WARM_COOLDOWN_SEC, "NX"), ms);
      if (claimed !== "OK") {
        s.cooldown++; // lost a race for the post: the slot is underspend
        continue;
      }
    } catch {
      s.redisDown = true;
      break;
    }

    let accepted: boolean;
    if (decision.kind === "tiktok") {
      accepted = await enqueueWarm({
        videoId: id,
        source: "PLATFORM_POST",
        pageUrl: decision.pageUrl,
        strategy: "yt-dlp",
        memberWarmToken: token,
      });
      if (accepted) {
        s.enqueuedTikTok++;
        s.tiktokCallsMax = s.enqueuedTikTok * TIKTOK_RESOLVE_ATTEMPTS;
      }
    } else {
      // The seed read is minutes old: a click may have mirrored (or locked out) this copy since.
      const state = await readState(id).catch(() => null);
      if (!state || !shouldEnqueueVideoMirror(state, clock())) {
        s.changedUnderUs++;
        continue;
      }
      s.looter2Calls++;
      const scrape: InstagramWarmScrape = await timed(scrapeInstagram(decision.postUrl), deps.scrapeTimeoutMs ?? SCRAPE_TIMEOUT_MS).catch(
        () => ({ kind: "refused" }) as const,
      );
      if (scrape.kind === "refused") {
        // Nothing learned about the post. Stop Instagram for the tick so a refusing
        // provider cannot burn the day's slots; the TikTok side carries on.
        s.looter2Refused++;
        instagramStopped = true;
        continue;
      }
      if (scrape.kind === "failed") {
        // A real answer: this copy has nothing mirrorable. A sibling may be tried next.
        await markClaimFailed(redis, id, token, ms).catch(() => 0);
        s.scrapeFailed++;
        continue;
      }
      accepted = await enqueueWarm({
        videoId: id,
        source: "PLATFORM_POST",
        sourceUrl: scrape.mediaUrl,
        strategy: "direct-fetch",
        memberWarmToken: token,
      });
      if (accepted) s.enqueuedInstagram++;
    }
    if (accepted) {
      enqueueFailStreak = 0;
      continue;
    }
    // Not confirmed is not "not enqueued": the add may still land, so its slot and claim stay.
    s.enqueueFailed++;
    if (++enqueueFailStreak >= MAX_CONSECUTIVE_ENQUEUE_FAILURES) break;
  }
  return s;
}

/**
 * The warm worker's body for EVERY warm job (worker/video-mirror.ts). A job
 * the member-video tick enqueued carries `memberWarmToken`. When that job
 * fails (thrown, or a terminal malformed payload), its claim turns "failed"
 * so a sibling copy is tried next, by {@link MARK_FAILED_IF_TOKEN}: once per
 * claim, and only while the claim still holds this job's token. Nothing else
 * is settled and the day counter is never touched: a skip just lets the claim
 * expire (underspend).
 */
export async function runWarmVideoMirrorJobSettled(
  data: VideoMirrorJobPayload & { readonly memberWarmToken?: string },
  attempt: { attemptsMade: number; configuredAttempts?: number },
  deps: RunWarmVideoMirrorJobDeps,
  redis: () => MemberVideoWarmRedis = defaultRedis,
  ms: number = REDIS_TIMEOUT_MS,
): Promise<WarmVideoMirrorJobOutcome> {
  const token = data.memberWarmToken;
  if (data.source !== "PLATFORM_POST" || !token?.startsWith("p:")) return runWarmVideoMirrorJob(data, attempt, deps);
  const failed = () => markClaimFailed(redis(), data.videoId, token, ms).catch(() => 0);
  let out: WarmVideoMirrorJobOutcome;
  try {
    out = await runWarmVideoMirrorJob(data, attempt, deps);
  } catch (err) {
    await failed();
    throw err;
  }
  if (out.status === "skipped") await failed();
  return out;
}
