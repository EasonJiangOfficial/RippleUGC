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
 *  1. Reads every video PlatformPost (VIDEO_MEDIA_TYPES) posted in the last
 *     {@link MEMBER_VIDEO_WARM_WINDOW_DAYS} days, on a live account
 *     (`disconnectedAt` null) of a user on ANY org roster (a BrandMembership
 *     row exists).
 *  2. Groups each creator's rows into videos with `groupSameVideo`
 *     (lib/org/video-group.ts), the grouping the coach slideout's sibling read
 *     uses (lib/org/post-detail.ts#openedVideoGroup), over the creator's
 *     COMMUNITY lens (every live account).
 *  3. Skips a video that already plays: any copy mirrored, or any copy with a
 *     live Ripple clip (post-playback step 2).
 *  4. Picks ONE copy per video, one per clip as playback does: TikTok first
 *     (the tiktok-api23 mirror job, page URL gated by
 *     `isMirrorableTikTokPageUrl`), else Instagram (a Looter2 re-scrape on the
 *     BULK tier, then a direct-fetch mirror). Facebook and YouTube have no
 *     bytes path, so a video with neither is skipped. Newest first.
 *  5. Enqueues each pick on the WARM pool (`enqueueVideoMirrorWarm`: warm
 *     queue, `warm: true`, tiktok-api23 "warm" tier, the deterministic
 *     `videoMirrorJobId`). Once one copy is mirrored, the playback sibling
 *     fallback plays it for every copy of that video.
 *
 * SPEND. `MEMBER_VIDEO_WARM_DAILY_MAX` (default 300) videos per UTC day,
 * fleet-wide, as an atomic Redis INCR on a per-day key. FAILS CLOSED: any
 * Redis error ends the tick with nothing more enqueued. Worst case at the cap:
 * TikTok ~3.2 tiktok-api23 calls per video (warm-mirror.ts
 * #EXPECTED_CALLS_PER_TIKTOK_WARM) = ~960 calls/day, on the warm tier that
 * stops at 45% of the 6,000/day limit; or one Looter2 call per Instagram video
 * = 300 calls/day, on the bulk tier that stops at 80% of its daily limit. A
 * warm can therefore never spend the headroom a coach's click (interactive
 * tier) needs. A provider tier that is already refused defers the whole
 * platform for the tick: nothing is claimed or counted, so it is retried.
 *
 * THE CLICK PATH STAYS LIVE. A warm failure never stamps
 * `PlatformPost.videoMirrorAttemptedAt` (the click path's 24h lockout):
 * lib/inspiration/video-mirror.ts#recordVideoMirrorOutcome writes nothing for
 * a warm PLATFORM_POST failure. The warm's own 24h retry cooldown is the Redis
 * claim key {@link memberVideoWarmClaimKey}, which the click path never reads.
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
import { utcDateKey } from "@/lib/date-utc";
import { getPlatformVideoUrl } from "@/lib/platform-display";
import { VIDEO_MEDIA_TYPES } from "@/lib/targets/daily-target";
import { groupSameVideo } from "@/lib/org/video-group";
import { fetchInstagramPostViaRapidApi } from "@/lib/scrape/instagram-inspiration";
import { checkLooter2Budget } from "@/lib/scrape/looter2-budget";
import { checkTikTokApi23Budget } from "@/lib/scrape/tiktok-api23-budget";
import {
  isMirrorableSourceUrl,
  isMirrorableTikTokPageUrl,
  shouldEnqueueVideoMirror,
} from "@/lib/inspiration/video-mirror";
import { EXPECTED_CALLS_PER_TIKTOK_WARM } from "@/lib/inspiration/warm-mirror";

/** How far back a member video is warmed. */
export const MEMBER_VIDEO_WARM_WINDOW_DAYS = 7;

/** Default videos per UTC day, fleet-wide, when the env knob is unset or invalid. */
export const MEMBER_VIDEO_WARM_DEFAULT_DAILY_MAX = 300;

/** One warm attempt per post per this long (the warm's own cooldown, in Redis). */
export const MEMBER_VIDEO_WARM_COOLDOWN_SEC = 24 * 60 * 60;

/** The day counter outlives the UTC day it counts. */
const DAY_KEY_TTL_SEC = 48 * 60 * 60;

/** ponytail: a fixed read ceiling; ~2k video rows a week fleet-wide today. Page it if it binds. */
const MAX_ROWS = 5_000;

export const memberVideoWarmDayKey = (day: string) => `member-video-warm:day:${day}`;
export const memberVideoWarmClaimKey = (postId: string) => `member-video-warm:claim:${postId}`;

/** `MEMBER_VIDEO_WARM_DAILY_MAX`: a non-negative integer (0 turns warming off), else the default. */
export function memberVideoWarmDailyMax(raw: string | undefined = process.env.MEMBER_VIDEO_WARM_DAILY_MAX): number {
  const n = Number(raw?.trim() || NaN);
  return Number.isInteger(n) && n >= 0 ? n : MEMBER_VIDEO_WARM_DEFAULT_DAILY_MAX;
}

const CLIP = { select: { video: { select: { storagePath: true, clipsDeletedAt: true } } } } as const;

/** Named columns only: no money, no email, no token, no `mediaUrl` (a thumbnail). */
export const MEMBER_VIDEO_SELECT = {
  id: true,
  platform: true,
  platformPostId: true,
  permalinkUrl: true,
  viewCount: true,
  likeCount: true,
  commentCount: true,
  shareCount: true,
  savedCount: true,
  postedAt: true,
  mirroredVideoKey: true,
  videoMirrorAttemptedAt: true,
  unifiedVideoLink: { select: { unifiedVideoId: true } },
  scheduledPostTarget: { select: { scheduledPostId: true, scheduledPost: CLIP } },
  facebookCrosspostTarget: { select: { scheduledPostId: true, scheduledPost: CLIP } },
  connectedAccount: { select: { userId: true, username: true } },
} satisfies Prisma.PlatformPostSelect;

export type MemberVideoRow = Prisma.PlatformPostGetPayload<{ select: typeof MEMBER_VIDEO_SELECT }>;

/** The selector's read: video rows of roster members' live accounts, newest first. */
export function loadMemberVideoRows(now: Date): Promise<MemberVideoRow[]> {
  return prisma.platformPost.findMany({
    where: {
      postedAt: { gte: new Date(now.getTime() - MEMBER_VIDEO_WARM_WINDOW_DAYS * 24 * 60 * 60 * 1000) },
      mediaType: { in: VIDEO_MEDIA_TYPES },
      connectedAccount: { disconnectedAt: null, user: { creatorMemberships: { some: {} } } },
    },
    orderBy: [{ postedAt: "desc" }, { id: "asc" }],
    take: MAX_ROWS,
    select: MEMBER_VIDEO_SELECT,
  });
}

/** Post-playback step 2: a published Ripple clip that has not been swept. */
function hasLiveClip(r: MemberVideoRow): boolean {
  const video = r.scheduledPostTarget?.scheduledPost?.video ?? r.facebookCrosspostTarget?.scheduledPost?.video;
  return !!video?.storagePath && video.clipsDeletedAt == null;
}

/** One copy to warm, with the URL its strategy needs. */
export type MemberVideoWarmPick =
  | { readonly kind: "tiktok"; readonly post: MemberVideoRow; readonly pageUrl: string }
  | { readonly kind: "instagram"; readonly post: MemberVideoRow; readonly postUrl: string };

/** The URL playback would use for this copy (lib/org/post-playback.ts#platformPostPlaybackRow). */
const postUrlOf = (r: MemberVideoRow) =>
  getPlatformVideoUrl(String(r.platform), r.platformPostId, r.connectedAccount.username, r.permalinkUrl);

function pickCopy(clips: readonly MemberVideoRow[], now: number): MemberVideoWarmPick | null {
  // Not inside the click path's own 24h failure cooldown: the warm would only re-pay for it.
  const open = clips.filter((c) => shouldEnqueueVideoMirror(c, now));
  for (const post of open) {
    const pageUrl = post.platform === "TIKTOK" ? postUrlOf(post) : null;
    if (pageUrl && isMirrorableTikTokPageUrl(pageUrl)) return { kind: "tiktok", post, pageUrl };
  }
  for (const post of open) {
    const postUrl = post.platform === "INSTAGRAM" ? postUrlOf(post) : null;
    if (postUrl) return { kind: "instagram", post, postUrl };
  }
  return null;
}

/**
 * PURE. One pick per video that has no playable copy yet, newest first.
 * `groupSameVideo` is the slideout's own grouping; the row mapping below is
 * lib/org/post-detail.ts#toGroupInput's.
 */
export function pickMemberVideoWarms(rows: readonly MemberVideoRow[], now: number = Date.now()): MemberVideoWarmPick[] {
  const byCreator = new Map<string, MemberVideoRow[]>();
  for (const r of rows) {
    const list = byCreator.get(r.connectedAccount.userId);
    if (list) list.push(r);
    else byCreator.set(r.connectedAccount.userId, [r]);
  }
  const picks: MemberVideoWarmPick[] = [];
  for (const list of byCreator.values()) {
    const byId = new Map(list.map((r) => [r.id, r]));
    const groups = groupSameVideo(
      list.map((r) => ({
        ...r,
        campaignId: null,
        unifiedVideoId: r.unifiedVideoLink?.unifiedVideoId ?? null,
        scheduledPostId:
          r.scheduledPostTarget?.scheduledPostId ?? r.facebookCrosspostTarget?.scheduledPostId ?? null,
      })),
    );
    for (const g of groups) {
      const members = g.memberIds.map((id) => byId.get(id)!);
      if (members.some((m) => m.mirroredVideoKey || hasLiveClip(m))) continue;
      const pick = pickCopy(
        g.clips.map((c) => byId.get(c.id)!),
        now,
      );
      if (pick) picks.push(pick);
    }
  }
  return picks.sort(
    (a, b) => b.post.postedAt.getTime() - a.post.postedAt.getTime() || (a.post.id < b.post.id ? -1 : 1),
  );
}

/** Counts only, for the tick's one log line. */
export interface MemberVideoWarmSummary {
  readonly cap: number;
  readonly picked: number;
  readonly enqueuedTikTok: number;
  readonly enqueuedInstagram: number;
  /** Already claimed inside the warm cooldown (in flight or failed in the last 24h). */
  readonly cooldown: number;
  /** Picks the daily cap left for tomorrow. */
  readonly droppedByCap: number;
  /** Picks whose provider tier was already refused: nothing claimed, retried next tick. */
  readonly deferredBudget: number;
  /** Mirrored or locked out by a click between the read and the paid call. */
  readonly changedUnderUs: number;
  readonly scrapeFailed: number;
  readonly enqueueFailed: number;
  /** A Redis error ended the tick (fail closed). */
  readonly redisDown: boolean;
  /** Upper bound on tiktok-api23 calls this tick queued. */
  readonly projectedTikTokCalls: number;
  readonly looter2Calls: number;
}

/** The narrow Redis surface the tick uses (the real one is `sharedRedis()`). */
export interface MemberVideoWarmRedis {
  set(key: string, value: string, ex: "EX", ttl: number, nx: "NX"): Promise<unknown>;
  del(key: string): Promise<unknown>;
  multi(): { incr(key: string): unknown; expire(key: string, ttl: number): unknown; exec(): Promise<unknown> };
}

export interface MemberVideoWarmDeps {
  readonly now?: () => number;
  readonly cap?: number;
  readonly redis?: MemberVideoWarmRedis;
  readonly loadRows?: (now: Date) => Promise<readonly MemberVideoRow[]>;
  /** Re-read one post's live mirror state right before a paid call. */
  readonly readState?: (postId: string) => Promise<{ mirroredVideoKey: string | null; videoMirrorAttemptedAt: Date | null } | null>;
  readonly enqueueWarm?: typeof enqueueVideoMirrorWarm;
  /** Looter2 single post on the BULK tier: the fresh CDN url, or null. */
  readonly scrapeInstagram?: (postUrl: string) => Promise<string | null>;
  readonly tiktokBudgetOk?: () => Promise<boolean>;
  readonly instagramBudgetOk?: () => Promise<boolean>;
}

const defaultScrapeInstagram = async (postUrl: string) =>
  (await fetchInstagramPostViaRapidApi(postUrl, { tier: "bulk" }))?.mediaUrl ?? null;

const defaultReadState = (id: string) =>
  prisma.platformPost.findUnique({ where: { id }, select: { mirroredVideoKey: true, videoMirrorAttemptedAt: true } });

/** INCR the day counter (with its TTL) atomically; the post-increment count. */
async function reserve(redis: MemberVideoWarmRedis, day: string): Promise<number> {
  const key = memberVideoWarmDayKey(day);
  const m = redis.multi();
  m.incr(key);
  m.expire(key, DAY_KEY_TTL_SEC);
  const res = (await m.exec()) as [Error | null, unknown][] | null;
  const [err, count] = res?.[0] ?? [new Error("multi aborted"), null];
  if (err) throw err;
  return Number(count);
}

/**
 * One tick. Never throws for a single post's failure; a Redis error ends the
 * tick (fail closed). Per pick, in order: claim the post (SET NX, the 24h warm
 * cooldown) -> reserve a cap slot (INCR) -> for Instagram, re-read the row and
 * scrape -> enqueue. See the PR body / module doc for the race answers.
 */
export async function runMemberVideoWarmTick(deps: MemberVideoWarmDeps = {}): Promise<MemberVideoWarmSummary> {
  const clock = deps.now ?? Date.now;
  const cap = deps.cap ?? memberVideoWarmDailyMax();
  const redis = deps.redis ?? (sharedRedis() as unknown as MemberVideoWarmRedis);
  const enqueueWarm = deps.enqueueWarm ?? enqueueVideoMirrorWarm;
  const scrapeInstagram = deps.scrapeInstagram ?? defaultScrapeInstagram;
  const readState = deps.readState ?? defaultReadState;
  const budgetOk = {
    tiktok: deps.tiktokBudgetOk ?? (async () => (await checkTikTokApi23Budget("warm")).allowed),
    instagram: deps.instagramBudgetOk ?? (async () => (await checkLooter2Budget("bulk")).allowed),
  };

  const picks = cap > 0 ? pickMemberVideoWarms(await (deps.loadRows ?? loadMemberVideoRows)(new Date(clock())), clock()) : [];
  const s = {
    cap,
    picked: picks.length,
    enqueuedTikTok: 0,
    enqueuedInstagram: 0,
    cooldown: 0,
    droppedByCap: 0,
    deferredBudget: 0,
    changedUnderUs: 0,
    scrapeFailed: 0,
    enqueueFailed: 0,
    redisDown: false,
    projectedTikTokCalls: 0,
    looter2Calls: 0,
  };
  const budget = new Map<MemberVideoWarmPick["kind"], boolean>();
  const release = (id: string) => redis.del(memberVideoWarmClaimKey(id)).catch(() => {});

  for (let i = 0; i < picks.length; i++) {
    const pick = picks[i];
    const id = pick.post.id;

    // A refused provider tier defers the platform for this tick, BEFORE any
    // claim or slot: a budget refusal must never cost a post its next 24h.
    if (!budget.has(pick.kind)) {
      budget.set(pick.kind, await budgetOk[pick.kind]().catch(() => true)); // the tier gates fail open themselves
    }
    if (!budget.get(pick.kind)) {
      s.deferredBudget++;
      continue;
    }

    try {
      if ((await redis.set(memberVideoWarmClaimKey(id), "1", "EX", MEMBER_VIDEO_WARM_COOLDOWN_SEC, "NX")) !== "OK") {
        s.cooldown++;
        continue;
      }
      if ((await reserve(redis, utcDateKey(new Date(clock())))) > cap) {
        await release(id);
        s.droppedByCap = picks.length - i;
        break;
      }
    } catch {
      // FAIL CLOSED: no claim or slot can be trusted, so nothing more is enqueued.
      s.redisDown = true;
      break;
    }

    let accepted: boolean;
    if (pick.kind === "tiktok") {
      accepted = await enqueueWarm({ videoId: id, source: "PLATFORM_POST", pageUrl: pick.pageUrl, strategy: "yt-dlp" });
      if (accepted) {
        s.enqueuedTikTok++;
        s.projectedTikTokCalls = Math.ceil(s.enqueuedTikTok * EXPECTED_CALLS_PER_TIKTOK_WARM);
      }
    } else {
      // The read above is minutes old: a click may have mirrored (or locked
      // out) this copy since. Re-read before the paid call.
      const state = await readState(id).catch(() => null);
      if (!state || !shouldEnqueueVideoMirror(state, clock())) {
        s.changedUnderUs++;
        continue;
      }
      s.looter2Calls++;
      const sourceUrl = await scrapeInstagram(pick.postUrl).catch(() => null);
      if (!sourceUrl || !isMirrorableSourceUrl(sourceUrl)) {
        // The claim stays: this post is not re-scraped for 24h.
        s.scrapeFailed++;
        continue;
      }
      accepted = await enqueueWarm({ videoId: id, source: "PLATFORM_POST", sourceUrl, strategy: "direct-fetch" });
      if (accepted) s.enqueuedInstagram++;
    }
    if (!accepted) {
      // Redis did not confirm the job: free the claim so the next tick retries.
      s.enqueueFailed++;
      await release(id);
    }
  }
  return s;
}

