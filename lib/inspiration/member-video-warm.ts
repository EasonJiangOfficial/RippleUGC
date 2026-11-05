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
 *     {@link memberVideoWarmFailedTtlSec} (max(7 days, the backfill window)), so a failing
 *     TikTok copy falls back to its Instagram sibling and is tried at most
 *     once per window. Facebook and YouTube have no bytes path.
 *  5. RIPPLE-PUBLISHED videos play from their live clip until the clip
 *     retention sweep deletes it (worker/clip-retention-sweep.ts: every target
 *     published more than CLIP_RETENTION_GRACE_DAYS = 7 ago, by
 *     `PostTarget.publishedAt`). Once the copy's own target was published
 *     {@link CLIP_COPY_AFTER_DAYS} days ago (the sweep's clock), the clip
 *     object is copied server side (S3 CopyObject, zero provider calls) to the
 *     PLATFORM_POST mirror key and recorded as that copy's `mirroredVideoKey`.
 *     Any platform's copy can own the clip, Facebook and YouTube included,
 *     even one whose paid warm failed. A failed copy holds the CLIP for 24h
 *     ({@link memberVideoWarmClipFailedKey}), whichever copy would own it.
 *  6. Each paid pick goes on the WARM pool (`enqueueVideoMirrorWarm`: warm
 *     queue, `warm: true`, tiktok-api23 "warm" tier, deterministic
 *     `videoMirrorJobId`). Once one copy is mirrored, the playback sibling
 *     fallback plays it for every copy of that video.
 *
 * THE CLAIM: one Redis key per post, {@link memberVideoWarmClaimKey}, which
 * the click path never reads. Its values: a per-enqueue token `p:<uuid>`
 * (an attempt in flight, 24h), "failed" (a paid warm: max(7 days, the backfill
 * window)), "settled" (nothing to do: 24h; a video waiting on a sibling's
 * attempt, or on a paid pick it cannot get now (a refused tier, the spent cap,
 * the stopped queue): at most 1h), and `settled:<ms>` (a failed seed
 * held off re-reading until `<ms>`; the key keeps its failed TTL). The warm worker
 * turns ITS token into "failed" when its job fails, by an
 * atomic compare-and-set ({@link MARK_FAILED_IF_TOKEN}); a stale or re-run job
 * whose token is gone changes nothing. A warm failure never stamps
 * `PlatformPost.videoMirrorAttemptedAt` (the click path's 24h lockout). No
 * schema change.
 *
 * SPEND. `MEMBER_VIDEO_WARM_DAILY_MAX` (default 300) paid warms per UTC day,
 * fleet-wide: a per-day counter, reserved BEFORE the claim by an atomic
 * check-and-INCR ({@link RESERVE_DAY_SLOT}) that never passes the cap, never
 * refunded. A spent cap stops PAID picks only: the tick still does every free
 * decision. FAILS CLOSED: any Redis error or timeout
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
 *  - Draining: the seed read is keyset-paged newest-first
 *    ({@link SEED_PAGE_SIZE} rows a page, up to {@link MAX_SEED_PAGES}), and a
 *    seed held by a pending or settled claim is skipped before any group read,
 *    so rows that can never be warmed (dead, private, no URL, no lens) cannot
 *    fill a fixed window and hide the oldest videos. A video already satisfied
 *    by a mirror in every lens is settled for only a DAY: a lens can lose the
 *    mirror (its account disconnected, moved to one brand's deal, or the mirror
 *    marked irrelevant), and the repeat costs one free group read a day,
 *    inside the per-tick read cap. Every seed is decided from playback's full
 *    grouping, which is scoped to the creator's own accounts; there is no SQL
 *    shortcut that could trust a cross-user link.
 *  - A seed whose own platform's provider tier is refused (at paging, or once
 *    its per-tick bound is reached) does not count toward the
 *    {@link MAX_UNDECIDED_SEEDS} page bound, and is decided AFTER every
 *    allowed-tier seed, within the reads left, for FREE decisions only (a due
 *    clip copy, a settle, a hold): a refused tier can neither starve the other
 *    platform nor block a free clip copy, and is never paid for.
 *  - A seed waiting on a sibling's pending attempt, or on a refused tier, is
 *    held for {@link HOLD_SEC} (1h), so it does not cost a read every tick.
 *  - "Paid for once": a FAILED paid warm holds its copy for
 *    {@link memberVideoWarmFailedTtlSec} = max(7 days, the backfill window),
 *    at least as long as any seed stays a seed. When a failed seed has nothing
 *    left to try it is settled until a re-check time stored in the value
 *    (`settled:<ms>`, {@link MARK_FAILED_SEED_SETTLED}) while the key keeps its
 *    failed TTL: never re-paid, re-read at most at that time, and still
 *    passed over as a paid candidate. Raising the backfill
 *    window later does not lengthen marks already written. The tick carries
 *    its failed TTL in the job (`memberWarmFailedTtlSec`), so a worker whose
 *    env differs still marks for the tick's window. ACCEPTED: a transient
 *    first-attempt failure also takes the long mark (a dead or blocked copy is
 *    the common case), and a mark lost to a Redis error is underspend.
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

/** The floor of {@link memberVideoWarmFailedTtlSec}: the 7-day seed window. */
export const MEMBER_VIDEO_WARM_FAILED_TTL_SEC = MEMBER_VIDEO_WARM_WINDOW_DAYS * 24 * 60 * 60;

/** `MEMBER_VIDEO_WARM_BACKFILL_DAYS` is clamped to this (ten years): a huge value must not make an Invalid Date. */
export const MAX_BACKFILL_DAYS = 3650;

/**
 * How long a FAILED paid warm holds its copy (a settle is never longer than a day):
 * max(7 days, the backfill window). That is at least the time until any seed
 * that existed at the failure leaves the seed window, so a dead copy is paid
 * for at most once while it can be a seed. Longer than needed for an older
 * seed: underspend only.
 */
export function memberVideoWarmFailedTtlSec(backfillDays: number = memberVideoWarmBackfillDays()): number {
  return Math.max(MEMBER_VIDEO_WARM_FAILED_TTL_SEC, Math.min(Math.max(0, backfillDays), MAX_BACKFILL_DAYS) * 24 * 60 * 60);
}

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

/** Seed rows per keyset page. */
export const SEED_PAGE_SIZE = 1_000;

/**
 * ponytail: pages per tick. The extra DB cost is bounded at MAX_SEED_PAGES page
 * reads (<= 20,000 rows) plus as many Redis MGETs per tick; a 60-day backfill
 * window is ~12k rows today, so one tick can page the whole window. If the
 * window outgrows it, persist the keyset cursor across ticks.
 */
export const MAX_SEED_PAGES = 20;

/** Paging stops once a tick holds this many undecided ALLOWED-tier seeds (it can read at most 120 groups anyway). */
export const MAX_UNDECIDED_SEEDS = 500;

/** A seed waiting on a sibling's pending attempt, or on a paid pick it cannot get now, is held at most this long. */
export const HOLD_SEC = 60 * 60;

export const memberVideoWarmDayKey = (day: string) => `member-video-warm:day:${day}`;
export const memberVideoWarmClaimKey = (postId: string) => `member-video-warm:claim:${postId}`;
/** A clip whose server-side copy failed, held for a day (one key per clip, whichever copy owns it). */
export const memberVideoWarmClipFailedKey = (clipPath: string) => `member-video-warm:clip-failed:${clipPath}`;

/**
 * A claim as the decision reads it. A token `p:<uuid>` reads as "pending". A
 * failed seed held off re-reading (`settled:<ms>`) reads as "settled" until
 * `<ms>`, then as "failed" again (the key itself keeps the failed TTL).
 */
export type MemberVideoWarmClaim = "pending" | "failed" | "settled";

/**
 * Settle a FAILED (or already held) seed without shortening its exclusion: the
 * value becomes `settled:<re-check ms>` and the key keeps its remaining TTL.
 * Works on any Redis (PTTL + PX, no KEEPTTL). ARGV[1] = the re-check time.
 */
export const MARK_FAILED_SEED_SETTLED =
  'local v = redis.call("GET", KEYS[1]) if v ~= "failed" and (not v or string.sub(v, 1, 8) ~= "settled:") then return 0 end ' +
  'local t = redis.call("PTTL", KEYS[1]) if t <= 0 then return 0 end ' +
  'redis.call("SET", KEYS[1], "settled:" .. ARGV[1], "PX", t) return 1';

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

/** `MEMBER_VIDEO_WARM_BACKFILL_DAYS`: a non-negative integer clamped to {@link MAX_BACKFILL_DAYS}, else 0 (off). */
export function memberVideoWarmBackfillDays(raw: string | undefined = process.env.MEMBER_VIDEO_WARM_BACKFILL_DAYS): number {
  const n = Number(raw?.trim() || NaN);
  return Number.isInteger(n) && n >= 0 ? Math.min(n, MAX_BACKFILL_DAYS) : 0;
}

/** A keyset position in the seed order (postedAt desc, id asc). */
export interface SeedCursor {
  readonly postedAt: Date;
  readonly id: string;
}

/**
 * One page of seeds: unmirrored video rows of roster members' live accounts,
 * newest first. Always every platform from the last 7 days; with the backfill
 * on, also TikTok/Instagram copies from the last `backfillDays`. `after` pages
 * on from a previous page's last row. With the backfill off and no `after`,
 * the query is exactly the pre-backfill one.
 */
export function loadMemberVideoSeeds(
  now: Date,
  opts: { readonly backfillDays?: number; readonly take?: number; readonly after?: SeedCursor } = {},
): Promise<MemberVideoSeed[]> {
  const backfillDays = Math.min(Math.max(0, opts.backfillDays ?? memberVideoWarmBackfillDays()), MAX_BACKFILL_DAYS);
  const since = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const base = {
    mediaType: { in: VIDEO_MEDIA_TYPES },
    mirroredVideoKey: null,
    connectedAccount: { disconnectedAt: null, user: { creatorMemberships: { some: {} } } },
  } satisfies Prisma.PlatformPostWhereInput;
  const window: Prisma.PlatformPostWhereInput =
    backfillDays > 0
      ? {
          ...base,
          OR: [
            { postedAt: { gte: since(MEMBER_VIDEO_WARM_WINDOW_DAYS) } },
            { postedAt: { gte: since(backfillDays) }, platform: { in: ["TIKTOK", "INSTAGRAM"] } },
          ],
        }
      : { postedAt: { gte: since(MEMBER_VIDEO_WARM_WINDOW_DAYS) }, ...base };
  const after = opts.after;
  const where: Prisma.PlatformPostWhereInput = after
    ? { AND: [window, { OR: [{ postedAt: { lt: after.postedAt } }, { postedAt: after.postedAt, id: { gt: after.id } }] }] }
    : window;
  return prisma.platformPost.findMany({
    where,
    orderBy: [{ postedAt: "desc" }, { id: "asc" }],
    take: opts.take ?? SEED_PAGE_SIZE,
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
  /** Nothing to do: hold the seed for a day (a lens's reach can change, so never longer). */
  | { readonly kind: "settle" };

type PaidDecision = Extract<WarmDecision, { readonly kind: "tiktok" | "instagram" }>;
const isPaid = (d: WarmDecision): d is PaidDecision => d.kind === "tiktok" || d.kind === "instagram";
/** Both paid tiers disallowed: what a free-only decision passes to {@link decideVideo}. */
const NO_PAID = { tiktok: false, instagram: false } as const;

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

  // The copy whose live clip the most clip-only lenses see. A claim does not sit it out: the copy is
  // free and a paid failure says nothing about the clip. A broken CLIP sits out a day instead
  // ({@link memberVideoWarmClipFailedKey}, checked by the tick).
  const owner = clipOnly
    .flatMap((l) => l.copies.map((c) => c.post))
    .filter((p) => liveClipPath(p))
    .sort((a, b) => seenBy(b.id, clipOnly) - seenBy(a.id, clipOnly))[0];
  if (owner) return { kind: "clip", post: owner, clipPath: liveClipPath(owner)! };

  if (candidates.length > 0) return { kind: "deferred" };
  if (pending) return { kind: "pending" };
  return { kind: "settle" };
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
  /** Seeds whose paid pick the daily cap left for tomorrow (free work after the cap is counted as usual). */
  readonly droppedByCap: number;
  /** A provider tier was refused, or the queue stopped paid picks: nothing reserved or claimed; decided free-only once its group is read. */
  readonly deferredBudget: number;
  /** Over MAX_LOOTER2_PER_TICK: nothing reserved or claimed; decided free-only once its group is read. */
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
  mget(...keys: string[]): Promise<(string | null)[]>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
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

/** {@link RESERVE_DAY_SLOT}: true = a slot is reserved, false = the cap is spent. Throws on a Redis error. */
async function reserve(redis: MemberVideoWarmRedis, day: string, cap: number, ms: number): Promise<boolean> {
  const n = Number(await timed(redis.eval(RESERVE_DAY_SLOT, 1, memberVideoWarmDayKey(day), cap, DAY_KEY_TTL_SEC), ms));
  if (!Number.isInteger(n) || n < 0) throw new Error(`unexpected reserve reply: ${n}`);
  return n > 0;
}

/**
 * Reserve one paid slot for the day: INCR (and refresh the TTL) only while the
 * count is under the cap, so the counter never passes it. 0 = the cap is spent;
 * else the count after this slot. ARGV[1] = the cap, ARGV[2] = the TTL. Never decrements.
 */
export const RESERVE_DAY_SLOT =
  'local n = tonumber(redis.call("GET", KEYS[1]) or "0") if n >= tonumber(ARGV[1]) then return 0 end ' +
  'n = redis.call("INCR", KEYS[1]) redis.call("EXPIRE", KEYS[1], tonumber(ARGV[2])) return n';

/** {@link MARK_FAILED_IF_TOKEN} for one post: 1 when it acted, 0 when the claim no longer holds the token. */
export async function markClaimFailed(
  redis: MemberVideoWarmRedis,
  postId: string,
  token: string,
  ms: number = REDIS_TIMEOUT_MS,
  ttlSec: number = memberVideoWarmFailedTtlSec(),
): Promise<number> {
  return Number(await timed(redis.eval(MARK_FAILED_IF_TOKEN, 1, memberVideoWarmClaimKey(postId), token, ttlSec), ms));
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
  /** One keyset page of seeds (default {@link loadMemberVideoSeeds} with the tick's backfill window). */
  readonly loadSeeds?: (now: Date, page: { readonly take: number; readonly after?: SeedCursor }) => Promise<readonly MemberVideoSeed[]>;
  readonly backfillDays?: number;
  readonly seedPageSize?: number;
  readonly maxUndecidedSeeds?: number;
  readonly maxSeedPages?: number;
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

  const backfillDays = Math.min(Math.max(0, deps.backfillDays ?? memberVideoWarmBackfillDays()), MAX_BACKFILL_DAYS);
  const failedTtl = memberVideoWarmFailedTtlSec(backfillDays);
  const loadPage =
    deps.loadSeeds ??
    ((now: Date, page: { readonly take: number; readonly after?: SeedCursor }) => loadMemberVideoSeeds(now, { backfillDays, ...page }));
  const pageSize = deps.seedPageSize ?? SEED_PAGE_SIZE;
  const maxPages = deps.maxSeedPages ?? MAX_SEED_PAGES;

  /** Claim values for these ids. Throws on a Redis error or timeout (the caller fails closed). */
  const readClaims = async (ids: readonly string[]) => {
    const out = new Map<string, MemberVideoWarmClaim>();
    if (ids.length === 0) return out;
    const values = await timed(redis.mget(...ids.map(memberVideoWarmClaimKey)), ms);
    ids.forEach((id, i) => {
      const v = values[i];
      if (v?.startsWith("p:")) out.set(id, "pending");
      else if (v === "failed" || v === "settled") out.set(id, v);
      // A failed seed held off re-reading: "settled" until its re-check time, then "failed" again.
      else if (v?.startsWith("settled:")) out.set(id, Number(v.slice(8)) > clock() ? "settled" : "failed");
    });
    return out;
  };

  // The provider tiers, once per tick (each gate fails open on its own).
  // A gate that throws or hangs counts as REFUSED for that platform this tick (fail closed).
  const tiktokOk = await timed((deps.tiktokBudgetOk ?? (async () => (await checkTikTokApi23Budget("warm")).allowed))(), ms).catch(() => false);
  const instagramOk = await timed((deps.instagramBudgetOk ?? (async () => (await checkLooter2Budget("bulk")).allowed))(), ms).catch(() => false);
  /** A seed whose own platform's tier is refused for this tick (a free decision is all it can get). */
  const tierRefused = (p: MemberVideoSeed) =>
    (p.platform === "TIKTOK" && !tiktokOk) || (p.platform === "INSTAGRAM" && !instagramOk);

  // Keyset-page the seeds, newest first, skipping any held by a pending or settled claim, until the
  // tick holds enough undecided ALLOWED-tier seeds (refused-tier seeds are kept but never counted).
  // A failed seed stays: its decision can reach a sibling.
  const seeds: MemberVideoSeed[] = [];
  const seedClaims = new Map<string, MemberVideoWarmClaim>();
  const maxUndecided = deps.maxUndecidedSeeds ?? MAX_UNDECIDED_SEEDS;
  let allowedCount = 0;
  let after: SeedCursor | undefined;
  for (let page = 0; page < maxPages && allowedCount < maxUndecided; page++) {
    const rows = await loadPage(new Date(clock()), { take: pageSize, after });
    const fresh = rows.filter((p) => shouldEnqueueVideoMirror(p, clock()));
    s.seeds += fresh.length;
    let claims: Map<string, MemberVideoWarmClaim>;
    try {
      claims = await readClaims(fresh.map((p) => p.id));
    } catch {
      s.redisDown = true;
      return s;
    }
    for (const p of fresh) {
      const c = claims.get(p.id);
      if (c === "pending" || c === "settled") {
        s.cooldown++;
        continue;
      }
      if (c) seedClaims.set(p.id, c);
      seeds.push(p);
      if (!tierRefused(p)) allowedCount++;
    }
    if (rows.length < pageSize) break;
    const last = rows[rows.length - 1];
    after = { postedAt: last.postedAt, id: last.id };
  }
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

  const covered = new Set<string>(); // `${orgId}:${postId}`: that org already decided that video this tick
  let instagramStopped = false;
  let clipCopies = 0;
  let enqueueFailStreak = 0;

  /** Why a seed is decided free-only: its tier is refused, or the cap / the queue stopped paid picks. */
  type FreeOnly = false | "refused" | "cap" | "queue";
  /** What made decide() stop: Redis (ends the tick), or the cap / the queue (ends PAID picks only). */
  type Stop = "redis" | "cap" | "queue" | undefined;
  /** A paid pick whose slot is already reserved: claim the post, then (Instagram) scrape, then enqueue. */
  const pay = async (decision: PaidDecision): Promise<Stop> => {
    const id = decision.post.id;
    const token = `p:${randomUUID()}`;
    try {
      const claimed = await timed(redis.set(memberVideoWarmClaimKey(id), token, "EX", MEMBER_VIDEO_WARM_COOLDOWN_SEC, "NX"), ms);
      if (claimed !== "OK") {
        s.cooldown++; // lost a race for the post: the slot is underspend
        return undefined;
      }
    } catch {
      s.redisDown = true;
      return "redis";
    }

    let accepted: boolean;
    if (decision.kind === "tiktok") {
      accepted = await enqueueWarm({
        videoId: id,
        source: "PLATFORM_POST",
        pageUrl: decision.pageUrl,
        strategy: "yt-dlp",
        memberWarmToken: token,
        memberWarmFailedTtlSec: failedTtl,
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
        return undefined;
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
        return undefined;
      }
      if (scrape.kind === "failed") {
        // A real answer: this copy has nothing mirrorable. A sibling may be tried next.
        await markClaimFailed(redis, id, token, ms, failedTtl).catch(() => 0);
        s.scrapeFailed++;
        return undefined;
      }
      accepted = await enqueueWarm({
        videoId: id,
        source: "PLATFORM_POST",
        sourceUrl: scrape.mediaUrl,
        strategy: "direct-fetch",
        memberWarmToken: token,
        memberWarmFailedTtlSec: failedTtl,
      });
      if (accepted) s.enqueuedInstagram++;
    }
    if (accepted) {
      enqueueFailStreak = 0;
      return undefined;
    }
    // Not confirmed is not "not enqueued": the add may still land, so its slot and claim stay.
    s.enqueueFailed++;
    return ++enqueueFailStreak >= MAX_CONSECUTIVE_ENQUEUE_FAILURES ? "queue" : undefined;
  };

  /** Decide one seed. Returns why it stopped: "redis" ends the tick; "cap" / "queue" end PAID picks only. */
  const decide = async (seed: MemberVideoSeed, freeOnly: FreeOnly): Promise<Stop> => {
    const creatorId = seed.connectedAccount.userId;
    const instagramAllowed = instagramOk && !instagramStopped && s.looter2Calls < MAX_LOOTER2_PER_TICK;

    // Every org lens that can open this seed and has not decided this video yet this tick.
    const seeing: OrgMemberGate[] = [];
    for (const gate of gates.get(creatorId) ?? []) {
      if (await visibleTo(gate, seed)) seeing.push(gate);
    }
    const todo = seeing.filter((g) => !covered.has(`${g.orgId}:${seed.id}`));
    if (seeing.length > 0 && todo.length === 0) return undefined;
    if (s.groupReads + todo.length > MAX_GROUP_READS_PER_TICK) {
      s.deferredReadCap++;
      return undefined;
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
      return "redis";
    }
    const now = clock();
    // No roster lens can open this seed: there is nobody to warm it for.
    let decision: WarmDecision = lenses.length
      ? decideVideo(lenses, claims, now, freeOnly ? NO_PAID : { tiktok: tiktokOk, instagram: instagramAllowed })
      : { kind: "settle" };
    let stop: "cap" | undefined;
    if (!freeOnly && isPaid(decision)) {
      // A paid pick: reserve the slot first. It never passes the cap, and it is never given back.
      let reserved: boolean;
      try {
        reserved = await reserve(redis, utcDateKey(new Date(now)), cap, ms);
      } catch {
        s.redisDown = true;
        return "redis";
      }
      if (reserved) return pay(decision);
      // The cap is spent: no paid pick until tomorrow, but this seed's FREE work still happens now.
      stop = "cap";
      decision = decideVideo(lenses, claims, now, NO_PAID);
    }
    const mode: FreeOnly = stop ?? freeOnly;
    // A lens still waits on a paid pick this tick cannot make (a refused tier, the cap, the queue):
    // count the seed once, and never hold it past HOLD_SEC, so that pick is tried again within the hour.
    const paidWaiting = lenses.length > 0 && isPaid(decideVideo(lenses, claims, now));
    if (paidWaiting && mode === "cap") s.droppedByCap++;
    else if (paidWaiting && mode === "queue") s.deferredBudget++;
    const hold = (ttlSec: number) => (paidWaiting ? Math.min(HOLD_SEC, ttlSec) : ttlSec);

    /** Hold the seed for `ttlSec`, but only when EVERY lens that can see it decided it here. False = Redis is down. */
    const settle = async (ttlSec: number, count = true) => {
      if (todo.length < seeing.length) return true;
      try {
        if (seedClaims.has(seed.id)) {
          // A FAILED seed: re-read no sooner than `ttlSec` from now, while its key keeps the failed TTL,
          // so it is never re-paid (it stays passed over as a paid candidate; it can still own a free clip copy).
          await timed(redis.eval(MARK_FAILED_SEED_SETTLED, 1, memberVideoWarmClaimKey(seed.id), clock() + ttlSec * 1000), ms);
        } else {
          await timed(redis.set(memberVideoWarmClaimKey(seed.id), "settled", "EX", ttlSec, "NX"), ms);
        }
      } catch {
        s.redisDown = true;
        return false;
      }
      if (count) s.settled++;
      return true;
    };

    if (decision.kind === "pending") {
      // A sibling's attempt is in flight: hold an hour rather than re-read every tick.
      s.pending++;
      return (await settle(HOLD_SEC, false)) ? stop : "redis";
    }
    if (decision.kind === "deferred") {
      // A paid pick is not possible right now: hold an hour. A free-only seed is counted once: above
      // (the cap, the queue), or when it was set aside (a refused tier).
      if (!mode) {
        if (s.looter2Calls >= MAX_LOOTER2_PER_TICK) s.deferredPerTickCap++;
        else s.deferredBudget++;
      }
      return (await settle(HOLD_SEC, false)) ? stop : "redis";
    }
    if (decision.kind === "settle") {
      // A day, even for a video every lens plays from a mirror: an account can be disconnected or
      // moved to one brand's deal, or the mirror marked irrelevant, and the lens loses the mirror.
      return (await settle(MEMBER_VIDEO_WARM_COOLDOWN_SEC)) ? stop : "redis";
    }
    if (decision.kind === "clip") {
      // The sweep's clock: due CLIP_COPY_AFTER_DAYS after this copy's target was published.
      const publishedAt = await clipPublishedAt(decision.post.id).catch(() => null);
      const dueAt = publishedAt ? publishedAt.getTime() + CLIP_COPY_AFTER_DAYS * DAY_MS : null;
      if (dueAt === null || now < dueAt) {
        // Not published: the sweep never deletes it. Not due: look again exactly when it is, never later.
        const ttl = dueAt === null ? MEMBER_VIDEO_WARM_COOLDOWN_SEC : Math.ceil((dueAt - now) / 1000);
        return (await settle(hold(Math.min(MEMBER_VIDEO_WARM_COOLDOWN_SEC, Math.max(60, ttl))))) ? stop : "redis";
      }
      // A broken clip sits out a day, whichever copy would own it (the copy itself is free).
      let broken: (string | null)[];
      try {
        broken = await timed(redis.mget(memberVideoWarmClipFailedKey(decision.clipPath)), ms);
      } catch {
        s.redisDown = true;
        return "redis";
      }
      if (broken[0]) {
        // Hold the seed exactly until the clip's own hold ends (its value is that time).
        const until = Number(broken[0]) || now + MEMBER_VIDEO_WARM_COOLDOWN_SEC * 1000;
        return (await settle(hold(Math.max(60, Math.ceil((until - now) / 1000))))) ? stop : "redis";
      }
      if (clipCopies >= MAX_CLIP_COPIES_PER_TICK) return stop;
      clipCopies++;
      const key = clipMirrorKey(decision.post.id, decision.clipPath);
      try {
        await copyObject(decision.clipPath, key);
        await recordMirror(decision.post.id, key, new Date(clock()));
        Object.assign(decision.post, { mirroredVideoKey: key }); // the next lens this tick sees it
        s.clipCopied++;
      } catch {
        s.clipCopyFailed++;
        const until = String(clock() + MEMBER_VIDEO_WARM_COOLDOWN_SEC * 1000);
        await timed(redis.set(memberVideoWarmClipFailedKey(decision.clipPath), until, "EX", MEMBER_VIDEO_WARM_COOLDOWN_SEC), ms).catch(
          () => {},
        );
      }
      // The clip-only lenses are done; a lens still waiting on a paid pick is held an hour, not re-read
      // next tick (where the cap seed would only hit the spent cap again).
      if (paidWaiting && !(await settle(HOLD_SEC, false))) return "redis";
      return stop;
    }
    // A paid decision in free-only mode: unreachable with both tiers disallowed; kept as the rule.
    return stop;
  };

  // Allowed-tier seeds first, newest first. A seed whose tier is refused (at paging, or once its
  // per-tick bound is reached) waits for the second pass, which takes only FREE decisions within the
  // reads left, so a refused tier cannot starve the other platform and still gets its clip copies.
  // Once the daily cap (or the queue) stops PAID picks, every remaining seed is still decided, free-only,
  // within the reads left: a spent cap must never block a free clip copy. Only Redis ends the tick.
  const later: MemberVideoSeed[] = [];
  let paidStop: "cap" | "queue" | null = null;
  let redisStop = false;
  for (const seed of [...seeds.filter((p) => !tierRefused(p)), ...seeds.filter(tierRefused)]) {
    const instagramAllowed = instagramOk && !instagramStopped && s.looter2Calls < MAX_LOOTER2_PER_TICK;
    if ((seed.platform === "TIKTOK" && !tiktokOk) || (seed.platform === "INSTAGRAM" && !instagramAllowed)) {
      if (seed.platform === "INSTAGRAM" && instagramOk && !instagramStopped) s.deferredPerTickCap++;
      else s.deferredBudget++;
      later.push(seed);
      continue;
    }
    const stop = await decide(seed, paidStop ?? false);
    if (stop === "redis") {
      redisStop = true;
      break;
    }
    if (stop) paidStop = stop;
  }
  if (!redisStop) {
    for (const seed of later) if ((await decide(seed, "refused")) === "redis") break;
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
  data: VideoMirrorJobPayload & { readonly memberWarmToken?: string; readonly memberWarmFailedTtlSec?: number },
  attempt: { attemptsMade: number; configuredAttempts?: number },
  deps: RunWarmVideoMirrorJobDeps,
  redis: () => MemberVideoWarmRedis = defaultRedis,
  ms: number = REDIS_TIMEOUT_MS,
): Promise<WarmVideoMirrorJobOutcome> {
  const token = data.memberWarmToken;
  if (data.source !== "PLATFORM_POST" || !token?.startsWith("p:")) return runWarmVideoMirrorJob(data, attempt, deps);
  // The TICK's failed TTL rides the job; the worker's own env is only a fallback for older jobs.
  const carried = data.memberWarmFailedTtlSec;
  const ttlSec =
    Number.isInteger(carried) && carried! > 0
      ? Math.min(Math.max(carried!, MEMBER_VIDEO_WARM_FAILED_TTL_SEC), MAX_BACKFILL_DAYS * 24 * 60 * 60)
      : memberVideoWarmFailedTtlSec();
  const failed = () => markClaimFailed(redis(), data.videoId, token, ms, ttlSec).catch(() => 0);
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
