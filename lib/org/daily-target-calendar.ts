/**
 * The coach's daily video target calendar for one creator
 * (GET /api/org/members/[creatorId]/daily-targets, contract C).
 *
 * Owner, 2026-10-23: "it should show on the coaching side if the creator is
 * hitting their video targets every day. It should show a calendar with days
 * and whether they hit their video targets on those days ... out of how many
 * videos they were supposed to post that day, how many they actually did".
 *
 * Owner, 2026-11-04: "the vid target calendar is broken its not counting
 * target vids for all campaigns it needs to do that". So the target and the
 * posted count are both taken over ALL the creator's deals and accounts, and
 * the day is judged pooled: supposed-to vs did.
 *
 * TARGET for a local day: the sum of `dailyVideos` over every deal of the
 * creator active that day, WHETHER OR NOT an account is bound to it.
 *  - THE DEAL SET (`orgDealSetWhere`): the creator's own deal rows, not a
 *    master, not the org-root row ({@link isOrgRootBrandCampaign}), and not a
 *    deal owned by a COMMUNITY org (a community's own program row; owner
 *    2026-08-20: "the community a creator is in is not a deal they are in";
 *    its 1/day is only the schema default). Brand lens: this brand's deals
 *    plus the creator's personal ones; another brand's deal can never match.
 *  - Active on a day: the earnings calendar's `isDealActiveOnDay`
 *    (lib/finances/earnings-calendar.ts) in the creator's zone, the way the
 *    reminders apply it (`createdAt < start`): `dailyVideos > 0` (0 = paused),
 *    the row existed before the day began, and it was not archived before the
 *    day ended. `dailyVideos` and `archivedAt` are current values; the schema
 *    keeps no history of either.
 *
 * POSTED for a local day: every distinct video that went live that day on ANY
 * of the creator's live accounts inside the org's DISPLAY lens
 * (`orgVisibleAccountWhere`), bound to a deal or not. `listDoneVideos`
 * (lib/targets/daily-target.ts) does the counting: synced VIDEO/REELS/REEL
 * rows, one per UnifiedVideo group, cross-rail copies once, dated by the
 * group's most-viewed row; plus published Ripple posts with a target on a
 * lens account that have not synced yet (the same lens, so a post counts the
 * same before and after it syncs; its deal does not matter). Only PUBLISHED / PARTIALLY_PUBLISHED Ripple posts are
 * read: this page shows what went live, so a scheduled-but-unpublished post
 * never counts on any day.
 *
 * STATUS is pooled, for every day up to and including today: "none" when
 * target is 0, else "hit" when posted >= target, "partial" when
 * 0 < posted < target, "missed" when posted is 0. TODAY gets the same
 * statuses, so a day still in progress reads "partial" or "missed" here; the
 * UI relabels today, and the summary leaves today out until it is "hit".
 * Days after today are "future".
 *
 * DAYS: the creator's zone, `resolveTimeZone(User.timezone, newest Drive
 * folder zone)`, exactly as the reminders resolve it. DST days are 23h/25h.
 *
 * NOT THE REMINDERS. lib/targets/daily-target-reminders.ts, the Discord
 * digest and the planner's daily rows keep their own per-deal rules; this
 * page is a report, not a nudge.
 *
 * ONE POSTED COUNTER. The identity block's "n videos in 7d" is
 * `loadPostedInLastDays`: the cells' `posted` over the last 7 local days, from
 * the same scope and padded reads as the cells (`postedByDay`), never a second
 * count over the hero route's own post list.
 *
 * MONEY-FREE AND EMAIL-FREE: the payload carries ids, counts, thumbnails and
 * platforms only. (The read selects the pay-snapshot and override columns
 * because the cross-rail de-dupe ranks on them; none leaves this module.)
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { OrgKind } from "@/lib/brand-auth";
import { orgVisibleAccountWhere } from "@/lib/brand/member-visibility";
import { isOrgRootBrandCampaign } from "@/lib/campaigns/creator-scope";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { clipKey } from "@/lib/finances/cross-rail-dedupe";
import {
  PUBLISHED_POST_STATUSES,
  RIPPLE_SELECT,
  SYNCED_SELECT,
  VIDEO_MEDIA_TYPES,
  listDoneVideos,
  resolveTimeZone,
  zonedClock,
  zonedDayWindow,
  type DoneVideo,
  type SyncedVideoRow,
} from "@/lib/targets/daily-target";

export type TargetDayStatus = "hit" | "partial" | "missed" | "none" | "future";

export interface TargetDayVideo {
  /** The representative (most-viewed) PlatformPost ROW id: what the slideout opens. */
  postId: string;
  thumbnailUrl: string | null;
  /** Every platform this video is on. */
  platforms: string[];
}

export interface TargetDay {
  date: string;
  target: number;
  /** Distinct videos that went live this local day on any of the creator's accounts in the lens. */
  posted: number;
  status: TargetDayStatus;
  platforms: string[];
  /** Synced videos only; a published Ripple post not synced yet counts in `posted` but has no row to show. */
  videos: TargetDayVideo[];
}

export interface DailyTargetCalendarPayload {
  month: string;
  timeZone: string;
  today: string;
  days: TargetDay[];
  /**
   * Days with a target that are over, plus today once it is hit (a day still
   * in progress is never a miss yet).
   */
  summary: { hitDays: number; targetDays: number };
}

/** One deal's terms as the calendar reads them. */
export interface CalendarDeal {
  id: string;
  dailyVideos: number;
  createdAt: Date;
  archivedAt: Date | null;
}

/** `YYYY-MM`, 2000-2099. */
export const MONTH_PATTERN = /^20\d{2}-(0[1-9]|1[0-2])$/;

/** `isDealActiveOnDay` for one local-day window (see the module doc). */
export function dealActiveOn(deal: CalendarDeal, window: { start: Date; end: Date }): boolean {
  return (
    deal.dailyVideos > 0 &&
    deal.createdAt < window.start &&
    (deal.archivedAt === null || deal.archivedAt >= window.end)
  );
}

/** The calendar days of `month` ("YYYY-MM"), "YYYY-MM-01" first. */
export function monthDays(month: string): string[] {
  const [y, m] = month.split("-").map(Number);
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
}

type CalendarRow = SyncedVideoRow & { mediaUrl: string | null };

/**
 * Pure: the done list bucketed by the creator's local day. Every video counts,
 * on a bound account or not. THE posted counter: a day cell's `posted` and the
 * identity block's "n videos in 7d" ({@link postedInLastDays}) both read it,
 * so they can never disagree.
 */
export function postedByDay<S extends SyncedVideoRow>(
  videos: readonly DoneVideo<S>[],
  timeZone: string,
): Map<string, DoneVideo<S>[]> {
  const byDay = new Map<string, DoneVideo<S>[]>();
  for (const v of videos) {
    const day = zonedClock(v.at, timeZone).day;
    byDay.set(day, [...(byDay.get(day) ?? []), v]);
  }
  return byDay;
}

/** The `count` calendar days ending on `today` ("YYYY-MM-DD"), oldest first. */
export function lastLocalDays(today: string, count: number): string[] {
  const [y, m, d] = today.split("-").map(Number);
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(y, m - 1, d - (count - 1 - i))).toISOString().slice(0, 10),
  );
}

/** Pure: contract C from the deals and the done list (exported for tests). */
export function buildDailyTargetCalendar(args: {
  month: string;
  timeZone: string;
  now: Date;
  deals: readonly CalendarDeal[];
  videos: readonly DoneVideo<CalendarRow>[];
}): DailyTargetCalendarPayload {
  const { month, timeZone, deals } = args;
  const today = zonedClock(args.now, timeZone).day;
  const byDay = postedByDay(args.videos, timeZone);

  const days = monthDays(month).map((date): TargetDay => {
    const done = (byDay.get(date) ?? []).sort(
      (a, b) => a.at.getTime() - b.at.getTime() || (a.best?.id ?? "").localeCompare(b.best?.id ?? ""),
    );
    const active = deals.filter((d) => dealActiveOn(d, zonedDayWindow(date, timeZone)));
    const target = active.reduce((s, d) => s + d.dailyVideos, 0);
    // Pooled (owner 2026-11-04): supposed-to vs did, across every deal.
    const posted = done.length;
    const status: TargetDayStatus =
      date > today
        ? "future"
        : target === 0
          ? "none"
          : posted >= target
            ? "hit"
            : posted > 0
              ? "partial"
              : "missed";
    const videos = done.flatMap((v): TargetDayVideo[] =>
      v.best && v.rows
        ? [
            {
              postId: v.best.id,
              thumbnailUrl: selfHealingThumbUrl(v.best.id, "PLATFORM_POST", v.best.mediaUrl),
              platforms: [...new Set(v.rows.map((r) => r.platform))].sort(),
            },
          ]
        : [],
    );
    return {
      date,
      target,
      posted,
      status,
      platforms: [...new Set(videos.flatMap((v) => v.platforms))].sort(),
      videos,
    };
  });

  const counted = days.filter(
    (d) => d.target > 0 && (d.date < today || (d.date === today && d.status === "hit")),
  );
  return {
    month,
    timeZone,
    today,
    days,
    summary: {
      hitDays: counted.filter((d) => d.status === "hit").length,
      targetDays: counted.length,
    },
  };
}

interface CalendarScope {
  lens: Prisma.ConnectedAccountWhereInput;
  timeZone: string;
  deals: CalendarDeal[];
}

/**
 * THE DEAL SET's row predicate (module doc): the creator's own deal rows, not
 * a master, no account required. Community lens: every deal not owned by a
 * COMMUNITY org. Brand lens: this brand's deals plus the creator's personal
 * ones. The org-root row is dropped after the read
 * ({@link isOrgRootBrandCampaign}).
 */
export function orgDealSetWhere(
  gate: { orgId: string; orgKind: OrgKind },
  creatorId: string,
): Prisma.CampaignWhereInput {
  return {
    userId: creatorId,
    isMaster: false,
    OR:
      gate.orgKind === "BRAND"
        ? [{ brandId: null }, { brandId: gate.orgId }]
        : [{ brandId: null }, { brand: { orgType: { not: COMMUNITY_ORG_TYPE } } }],
  };
}

/** The creator's zone, shared by the calendar and per-creator Videos card. */
export async function resolveCreatorTimeZone(creatorId: string): Promise<string> {
  const user = await prisma.user.findUnique({
    where: { id: creatorId },
    select: {
      timezone: true,
      driveWatchFolders: {
        where: { timezone: { not: null } },
        orderBy: { updatedAt: "desc" },
        take: 1,
        select: { timezone: true },
      },
    },
  });
  return resolveTimeZone(user?.timezone, user?.driveWatchFolders[0]?.timezone);
}

/** The creator's zone and THE DEAL SET (module doc), read once per answer. */
async function readCalendarScope(
  gate: { orgId: string; orgKind: OrgKind },
  creatorId: string,
): Promise<CalendarScope> {
  const lens = orgVisibleAccountWhere(creatorId, { id: gate.orgId, orgType: gate.orgKind });
  const [timeZone, dealRows] = await Promise.all([
    resolveCreatorTimeZone(creatorId),
    prisma.campaign.findMany({
      where: orgDealSetWhere(gate, creatorId),
      select: { id: true, userId: true, brandId: true, dailyVideos: true, createdAt: true, archivedAt: true },
    }),
  ]);
  return {
    lens,
    timeZone,
    deals: dealRows.filter((d) => !isOrgRootBrandCampaign(d)),
  };
}

/** The calendar's PlatformPost columns: the synced row, its thumbnail, and its Ripple edges. */
const CALENDAR_ROW_SELECT = {
  ...SYNCED_SELECT,
  mediaUrl: true,
  scheduledPostTarget: { select: { scheduledPostId: true } },
  facebookCrosspostTarget: { select: { scheduledPostId: true } },
} as const;

/** How far apart two rails' copies of one post may be dated (they share postedAt). */
const RAIL_SKEW_MS = 2 * 24 * 60 * 60 * 1000;

/** Past this many merged postedAt spans, one rail scan covers min..max instead. */
const RAIL_MAX_SPANS = 400;

/**
 * Rounds of {@link readDaysDone}'s closure before it stops and warns.
 * ponytail: a fixed 6. A row found in round k asks for its posts in round
 * k+1, so a chain of n edge hops needs about n+1 rounds. Past 6 the video may
 * still be dated by its in-window copies (the warn says so). If the warn
 * fires in production, store a per-video identity at sync time (one id per
 * UnifiedVideo, Ripple post and rail clip) and read it in one query instead.
 */
const CLOSURE_ROUNDS = 6;

/** The [start, end] spans of `times` +- `skew`, sorted, overlaps merged; one span past `max`. */
export function mergedSpans(times: readonly Date[], skew: number, max = RAIL_MAX_SPANS): { gte: Date; lte: Date }[] {
  const sorted = times.map((t) => t.getTime()).sort((a, b) => a - b);
  const out: { gte: number; lte: number }[] = [];
  for (const t of sorted) {
    const last = out[out.length - 1];
    if (last && t - skew <= last.lte) last.lte = Math.max(last.lte, t + skew);
    else out.push({ gte: t - skew, lte: t + skew });
  }
  const spans = out.length > max ? [{ gte: out[0].gte, lte: out[out.length - 1].lte }] : out;
  return spans.map((x) => ({ gte: new Date(x.gte), lte: new Date(x.lte) }));
}

/**
 * The done list for the requested local days, each video dated independently
 * of the read window. One read over those days padded by three days on each
 * side, then a CLOSURE over every edge `listDoneVideos` joins rows on:
 *  - a shared UnifiedVideo;
 *  - one Ripple post (the rows minted by its targets, by relation, by row id
 *    or by account + platform id, and the PUBLISHED post itself);
 *  - one clip on two rails (the same `clipKey`, found by a postedAt-span scan
 *    of the lens accounts holding rows of that platform).
 * Each round asks only for keys not asked before, one batched query per edge
 * type, until a round adds nothing (at most {@link CLOSURE_ROUNDS}; past that
 * it warns and stops). So a video's best copy (and so its date) is taken over
 * its whole group, never over the rows one window happened to return: any two
 * reads (the 7d count, each month's cells) date a video the same way. A video
 * is kept only when that date is a requested day. Exported for tests.
 */
export async function readDaysDone(
  scope: CalendarScope,
  days: readonly string[],
  now: Date,
): Promise<DoneVideo<CalendarRow>[]> {
  const { lens, timeZone } = scope;
  if (days.length === 0) return [];
  const from = zonedDayWindow(lastLocalDays(days[0], 4)[0], timeZone).start;
  const [y, m, d] = days[days.length - 1].split("-").map(Number);
  const paddedLast = new Date(Date.UTC(y, m - 1, d + 3)).toISOString().slice(0, 10);
  const to = zonedDayWindow(paddedLast, timeZone).end;
  // Both halves read through the SAME lens, so a post counts the same before
  // and after it syncs. Only lens targets are read, so a target synced on an
  // account outside the lens can never hide or add a video.
  const lensTarget = { connectedAccount: lens } satisfies Prisma.PostTargetWhereInput;
  const rowWhere = (w: Prisma.PlatformPostWhereInput): Prisma.PlatformPostWhereInput => ({
    mediaType: { in: VIDEO_MEDIA_TYPES },
    // Every lens account, bound to a deal or not (owner 2026-11-04).
    connectedAccount: lens,
    ...w,
  });
  const postWhere = (w: Prisma.ScheduledPostWhereInput): Prisma.ScheduledPostWhereInput => ({
    videoId: { not: null },
    status: { in: PUBLISHED_POST_STATUSES },
    targets: { some: lensTarget },
    ...w,
  });
  const postSelect = {
    id: true,
    ...RIPPLE_SELECT,
    targets: { where: lensTarget, select: RIPPLE_SELECT.targets.select },
  } as const;
  const readRows = (w: Prisma.PlatformPostWhereInput) =>
    prisma.platformPost.findMany({ where: rowWhere(w), select: CALENDAR_ROW_SELECT });

  const [synced, ripple] = await Promise.all([
    readRows({ postedAt: { gte: from, lt: to } }),
    prisma.scheduledPost.findMany({
      where: postWhere({
        OR: [
          { scheduledAt: { gte: from, lt: to } },
          { targets: { some: { ...lensTarget, publishedAt: { gte: from, lt: to } } } },
        ],
      }),
      select: postSelect,
    }),
  ]);

  type Row = (typeof synced)[number];
  type Post = (typeof ripple)[number];
  const rows = new Map<string, Row>();
  const posts = new Map<string, Post>();
  const asked = {
    uv: new Set<string>(),
    post: new Set<string>(posts.keys()),
    row: new Set<string>(),
    pair: new Set<string>(),
    postPair: new Set<string>(),
    clip: new Set<string>(),
  };
  // Per PlatformPost.platform, the lens accounts that HOLD video rows of it
  // (a FACEBOOK row can sit on an INSTAGRAM partner account), read once and
  // only when a row has a clip key.
  let railAccounts: Map<string, string[]> | null = null;
  // Every (account, platform id) a held post's targets carry: a row with one
  // of these is already joined to its post, so its own post search is moot.
  const targetPairs = new Set<string>();
  const holdPost = (p: Post) => {
    posts.set(p.id, p);
    asked.post.add(p.id);
    for (const t of p.targets) if (t.platformPostId) targetPairs.add(`${t.connectedAccountId}|${t.platformPostId}`);
  };
  ripple.forEach(holdPost);
  const addRow = (r: Row) => {
    rows.set(r.id, r);
    asked.row.add(r.id);
    const pair = `${r.connectedAccountId}|${r.platformPostId}`;
    asked.pair.add(pair);
    if (targetPairs.has(pair)) asked.postPair.add(pair);
  };
  synced.forEach(addRow);
  /** The keys in `keys` not asked before, now marked asked. */
  const fresh = (seen: Set<string>, keys: Iterable<string | null | undefined>): string[] => {
    const out: string[] = [];
    for (const k of keys) if (k && !seen.has(k)) seen.add(k), out.push(k);
    return out;
  };

  for (let round = 0; ; round++) {
    const held = [...rows.values()];
    const targets = [...posts.values()].flatMap((p) => p.targets);
    const uv = fresh(asked.uv, held.map((r) => r.unifiedVideoLink?.unifiedVideoId));
    const postIds = fresh(
      asked.post,
      held.flatMap((r) => [r.scheduledPostTarget?.scheduledPostId, r.facebookCrosspostTarget?.scheduledPostId]),
    );
    const rowIds = fresh(asked.row, targets.flatMap((t) => [t.platformPost?.id, t.facebookCrosspostPlatformPost?.id]));
    const pairs = fresh(
      asked.pair,
      targets.map((t) => (t.platformPostId ? `${t.connectedAccountId}|${t.platformPostId}` : null)),
    );
    // A legacy post links its rows only by (account, platform id), with no
    // target relation on the row: find it from the row's side too.
    const postPairs = fresh(asked.postPair, held.map((r) => `${r.connectedAccountId}|${r.platformPostId}`));
    const clipped = held.filter((r) => fresh(asked.clip, [clipKey(r.platform, r.permalinkUrl)]).length > 0);
    if (clipped.length > 0 && !railAccounts) {
      railAccounts = new Map();
      const holders = await prisma.platformPost.groupBy({ by: ["platform", "connectedAccountId"], where: rowWhere({}) });
      for (const h of holders) railAccounts.set(h.platform, [...(railAccounts.get(h.platform) ?? []), h.connectedAccountId]);
    }
    // A rail copy is the SAME post on another lens account holding rows of
    // that platform (`dropCrossRailCopies` ignores same-account copies), so it
    // shares the copy's postedAt. One scan per platform with two or more such
    // accounts, over the merged spans of its rows' postedAt +- 2 days, on the
    // (account, platform, postedAt) index and with no text match; the clip
    // key is checked in code. One account per platform: no scan at all.
    const railScans: Prisma.PlatformPostWhereInput[] = [];
    for (const platform of new Set(clipped.map((r) => r.platform))) {
      const accounts = railAccounts?.get(platform) ?? [];
      if (accounts.length < 2) continue;
      const times = clipped.filter((r) => r.platform === platform).map((r) => r.postedAt);
      railScans.push({
        platform,
        connectedAccountId: { in: accounts },
        OR: mergedSpans(times, RAIL_SKEW_MS).map((span) => ({ postedAt: span })),
      });
    }
    if (uv.length + postIds.length + rowIds.length + pairs.length + postPairs.length + railScans.length === 0) break;
    if (round === CLOSURE_ROUNDS) {
      console.warn(`[daily-target-calendar] video closure still growing after ${CLOSURE_ROUNDS} rounds; dates may depend on the window`);
      break;
    }
    const rippleEdges: Prisma.PlatformPostWhereInput[] = [
      ...(postIds.length > 0
        ? [
            { scheduledPostTarget: { scheduledPostId: { in: postIds } } },
            { facebookCrosspostTarget: { scheduledPostId: { in: postIds } } },
          ]
        : []),
      ...(rowIds.length > 0 ? [{ id: { in: rowIds } }] : []),
      ...pairs.map((k) => {
        const i = k.indexOf("|");
        return { connectedAccountId: k.slice(0, i), platformPostId: k.slice(i + 1) };
      }),
    ];
    const none = Promise.resolve([] as Row[]);
    const [byUv, byRipple, byClip, morePosts] = await Promise.all([
      uv.length > 0 ? readRows({ unifiedVideoLink: { unifiedVideoId: { in: uv } } }) : none,
      rippleEdges.length > 0 ? readRows({ OR: rippleEdges }) : none,
      Promise.all(
        railScans.map((w) =>
          prisma.platformPost.findMany({
            where: rowWhere(w),
            select: { id: true, platform: true, permalinkUrl: true },
          }),
        ),
      ).then((scans) => {
        // A rail copy only when its clip key is one we asked for.
        const hits = scans.flat().filter((r) => {
          const k = clipKey(r.platform, r.permalinkUrl);
          return !rows.has(r.id) && k !== null && asked.clip.has(k);
        });
        return hits.length > 0 ? readRows({ id: { in: hits.map((r) => r.id) } }) : [];
      }),
      postIds.length + postPairs.length > 0
        ? prisma.scheduledPost.findMany({
            where: postWhere({
              OR: [
                ...(postIds.length > 0 ? [{ id: { in: postIds } }] : []),
                // A superset (accounts x platform ids), narrowed to exact pairs below.
                ...(postPairs.length > 0
                  ? [{
                      targets: {
                        some: {
                          connectedAccountId: { in: [...new Set(postPairs.map((k) => k.slice(0, k.indexOf("|"))))] },
                          platformPostId: { in: [...new Set(postPairs.map((k) => k.slice(k.indexOf("|") + 1)))] },
                        },
                      },
                    }]
                  : []),
              ],
            }),
            select: postSelect,
          })
        : Promise.resolve([] as Post[]),
    ]);
    // Posts first, so a row joined to a post it just brought skips its own search.
    for (const p of morePosts) {
      const joined =
        asked.post.has(p.id) ||
        p.targets.some((t) => t.platformPostId && asked.postPair.has(`${t.connectedAccountId}|${t.platformPostId}`));
      if (joined) holdPost(p);
    }
    for (const r of [...byUv, ...byRipple, ...byClip]) if (!rows.has(r.id)) addRow(r);
  }

  const requested = new Set(days);
  return listDoneVideos([...rows.values()], [...posts.values()], now).filter((video) =>
    requested.has(zonedClock(video.at, timeZone).day),
  );
}

/**
 * Read and build contract C. `gate` is the session-derived org (the route's
 * `requireOrgMemberGate` already proved the creator is on its roster); `month`
 * is validated by the route, and null means the creator's current local month.
 */
export async function loadDailyTargetCalendar(
  gate: { orgId: string; orgKind: OrgKind },
  creatorId: string,
  month: string | null,
  now: Date = new Date(),
): Promise<DailyTargetCalendarPayload> {
  const scope = await readCalendarScope(gate, creatorId);
  const theMonth = month ?? zonedClock(now, scope.timeZone).day.slice(0, 7);
  return buildDailyTargetCalendar({
    month: theMonth,
    timeZone: scope.timeZone,
    now,
    deals: scope.deals,
    videos: await readDaysDone(scope, monthDays(theMonth), now),
  });
}

/**
 * Pure: the `posted` figures of the calendar cells for `days`, summed. Each
 * entry pairs requested days with their grouped done list. Days outside the
 * requested set never contribute, including the read's padding.
 */
export function postedInLastDays<S extends SyncedVideoRow>(
  months: readonly { days: readonly string[]; videos: readonly DoneVideo<S>[] }[],
  timeZone: string,
): number {
  let n = 0;
  for (const { days, videos } of months) {
    const byDay = postedByDay(videos, timeZone);
    for (const day of days) n += byDay.get(day)?.length ?? 0;
  }
  return n;
}

/**
 * The identity block's "n videos in 7d" (contract E `videosLast7d`): the
 * calendar's `posted` over the creator's last `count` local days, today
 * included, grouped once over those days with the calendar's three-day padding.
 * It uses the same rules as the cells: same
 * lens accounts, same de-dupe (one per UnifiedVideo, cross-rail copies once), same
 * dating, same zone, published Ripple posts not synced yet included.
 */
export async function loadPostedInLastDays(
  gate: { orgId: string; orgKind: OrgKind },
  creatorId: string,
  now: Date = new Date(),
  count = 7,
): Promise<number> {
  const scope = await readCalendarScope(gate, creatorId);
  const days = lastLocalDays(zonedClock(now, scope.timeZone).day, count);
  const videos = await readDaysDone(scope, days, now);
  return postedInLastDays([{ days, videos }], scope.timeZone);
}
