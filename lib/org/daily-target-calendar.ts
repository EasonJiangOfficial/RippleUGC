/**
 * The coach's daily video target calendar for one creator
 * (GET /api/org/members/[creatorId]/daily-targets, contract C).
 *
 * Owner, 2026-10-23: "it should show on the coaching side if the creator is
 * hitting their video targets every day. It should show a calendar with days
 * and whether they hit their video targets on those days ... out of how many
 * videos they were supposed to post that day, how many they actually did".
 *
 * NOTHING HERE IS A NEW RULE. Each piece is read from where it already lives:
 *  - Done: `listDoneVideos` (lib/targets/daily-target.ts), the list
 *    `tallyDone` counts. Synced VIDEO/REELS/REEL rows, one per UnifiedVideo
 *    group, cross-rail copies dropped, dated and owned by the group's
 *    most-viewed row; plus published Ripple posts that have not synced yet.
 *    ONE difference, on purpose: only PUBLISHED / PARTIALLY_PUBLISHED Ripple
 *    posts are read. The reminders count "scheduled for today" because they
 *    are a nudge; this page shows what went live, so a scheduled-but-
 *    unpublished post never counts on any day.
 *  - Deal active on a day: the earnings calendar's `isDealActiveOnDay`
 *    (lib/finances/earnings-calendar.ts) in the creator's zone, the way the
 *    reminders apply it (`createdAt < start`): `dailyVideos > 0` (0 = paused),
 *    the creator's deal row existed before the day began, and it was not
 *    archived before the day ended. `dailyVideos` and `archivedAt` are current
 *    values; the schema keeps no history of either.
 *  - Per deal, never offset: a day is "hit" only when EVERY active deal met
 *    its own target (tallyDone's and computeMissedEarnings' rule). `posted`
 *    still counts every distinct video that day, so a creator who posts two
 *    videos to deal A and none to deal B reads "2/2" with status "partial".
 *  - Days: the creator's zone, `resolveTimeZone(User.timezone, newest Drive
 *    folder zone)`, exactly as the reminders resolve it. DST days are 23h/25h.
 *
 * THE DEAL SET: the creator's own deal rows (not a master, not the org-root
 * row) with a live account inside the org's DISPLAY lens
 * (`orgVisibleAccountWhere`), i.e. the deals the per-creator routes serve as
 * `campaignOptions`. Brand: this brand's deals plus the creator's personal
 * ones; another brand's deal can never match. Community: every deal.
 *
 * COMMUNITY-OWNED DEALS. lib/targets/daily-target-reminders.ts:98 (and the
 * Discord digest, and the planner's daily rows in lib/posts/ensure-daily-rows.ts)
 * skip a deal whose owning org is a COMMUNITY: those flows nudge the creator to
 * POST, and a community deal was ruled "metrics-only" for posting (2026-06-19).
 * This page is not a nudge; it reads what the deal row says. A community can
 * set `dailyVideos` on its own program deal (PATCH /api/brand/campaign takes
 * it and copies it to every creator's deal row), so a community creator's
 * program deal target IS counted here whenever its row carries one and has a
 * live account. On the brand twin that deal is outside the lens and never
 * counts.
 *
 * ONE POSTED COUNTER. The identity block's "n videos in 7d" is
 * `loadPostedInLastDays`: the cells' `posted` over the last 7 local days, from
 * the same scope and month reads as the cells (`postedByDay`), never a second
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
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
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
  /** Distinct videos that went live this local day on the deals' accounts. */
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
 * Pure: the done list bucketed by the creator's local day, deal set applied.
 * THE posted counter: a day cell's `posted` and the identity block's "n videos
 * in 7d" ({@link postedInLastDays}) both read it, so they can never disagree.
 */
export function postedByDay<S extends SyncedVideoRow>(
  videos: readonly DoneVideo<S>[],
  deals: readonly { id: string }[],
  timeZone: string,
): Map<string, DoneVideo<S>[]> {
  const dealIds = new Set(deals.map((d) => d.id));
  const byDay = new Map<string, DoneVideo<S>[]>();
  for (const v of videos) {
    if (!v.dealId || !dealIds.has(v.dealId)) continue;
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
  const byDay = postedByDay(args.videos, deals, timeZone);

  const days = monthDays(month).map((date): TargetDay => {
    const done = (byDay.get(date) ?? []).sort(
      (a, b) => a.at.getTime() - b.at.getTime() || (a.best?.id ?? "").localeCompare(b.best?.id ?? ""),
    );
    const active = deals.filter((d) => dealActiveOn(d, zonedDayWindow(date, timeZone)));
    const target = active.reduce((s, d) => s + d.dailyVideos, 0);
    const perDeal = new Map<string, number>();
    for (const v of done) perDeal.set(v.dealId!, (perDeal.get(v.dealId!) ?? 0) + 1);
    // Per deal: over-delivery on one deal never covers another's miss.
    const credited = active.reduce((s, d) => s + Math.min(perDeal.get(d.id) ?? 0, d.dailyVideos), 0);
    const status: TargetDayStatus =
      date > today
        ? "future"
        : target === 0
          ? "none"
          : credited >= target
            ? "hit"
            : credited > 0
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
      posted: done.length,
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
 * a master, with a live account inside the org's display lens. The org-root
 * row is dropped after the read ({@link isOrgRootBrandCampaign}). Exported so
 * the coach's deal edit (lib/org/member-deal-edit.ts) narrows THIS set and
 * never re-derives it.
 */
export function orgDealSetWhere(
  gate: { orgId: string; orgKind: OrgKind },
  creatorId: string,
): Prisma.CampaignWhereInput {
  const lens = orgVisibleAccountWhere(creatorId, { id: gate.orgId, orgType: gate.orgKind });
  return { userId: creatorId, isMaster: false, connectedAccounts: { some: lens } };
}

/** The creator's zone and THE DEAL SET (module doc), read once per answer. */
async function readCalendarScope(
  gate: { orgId: string; orgKind: OrgKind },
  creatorId: string,
): Promise<CalendarScope> {
  const lens = orgVisibleAccountWhere(creatorId, { id: gate.orgId, orgType: gate.orgKind });
  const [user, dealRows] = await Promise.all([
    prisma.user.findUnique({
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
    }),
    prisma.campaign.findMany({
      where: orgDealSetWhere(gate, creatorId),
      select: { id: true, userId: true, brandId: true, dailyVideos: true, createdAt: true, archivedAt: true },
    }),
  ]);
  return {
    lens,
    timeZone: resolveTimeZone(user?.timezone, user?.driveWatchFolders[0]?.timezone),
    deals: dealRows.filter((d) => !isOrgRootBrandCampaign(d)),
  };
}

/**
 * One month's done list, read the way the calendar has always read it (the
 * month's local-day window, so a video is dated by its in-window rows).
 */
async function readMonthDone(
  scope: CalendarScope,
  month: string,
  now: Date,
): Promise<DoneVideo<CalendarRow>[]> {
  const { lens, timeZone, deals } = scope;
  const days = monthDays(month);
  const from = zonedDayWindow(days[0], timeZone).start;
  const to = zonedDayWindow(days[days.length - 1], timeZone).end;
  const ids = deals.map((d) => d.id);
  if (ids.length === 0) return [];

  const [synced, ripple] = await Promise.all([
    prisma.platformPost.findMany({
      where: {
        mediaType: { in: VIDEO_MEDIA_TYPES },
        postedAt: { gte: from, lt: to },
        connectedAccount: { ...lens, campaignId: { in: ids } } satisfies Prisma.ConnectedAccountWhereInput,
      },
      select: { ...SYNCED_SELECT, mediaUrl: true },
    }),
    prisma.scheduledPost.findMany({
      where: {
        campaignId: { in: ids },
        videoId: { not: null },
        status: { in: PUBLISHED_POST_STATUSES },
        targets: { some: {} },
        OR: [
          { scheduledAt: { gte: from, lt: to } },
          { targets: { some: { publishedAt: { gte: from, lt: to } } } },
        ],
      },
      select: RIPPLE_SELECT,
    }),
  ]);
  return listDoneVideos(synced, ripple, now);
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
    videos: await readMonthDone(scope, theMonth, now),
  });
}

/**
 * Pure: the `posted` figures of the calendar cells for `days`, summed. Each
 * entry pairs a day list with the done list of the month it belongs to, the
 * read that day's cell is built from.
 */
export function postedInLastDays<S extends SyncedVideoRow>(
  months: readonly { days: readonly string[]; videos: readonly DoneVideo<S>[] }[],
  deals: readonly { id: string }[],
  timeZone: string,
): number {
  let n = 0;
  for (const { days, videos } of months) {
    const byDay = postedByDay(videos, deals, timeZone);
    for (const day of days) n += byDay.get(day)?.length ?? 0;
  }
  return n;
}

/**
 * The identity block's "n videos in 7d" (contract E `videosLast7d`): the
 * calendar's `posted` over the creator's last `count` local days, today
 * included, from the SAME reads the calendar builds those cells from (one per
 * month the days touch). So it always equals the sum of those cells: same
 * deal set, same de-dupe (one per UnifiedVideo, cross-rail copies once), same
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
  const byMonth = new Map<string, string[]>();
  for (const d of days) byMonth.set(d.slice(0, 7), [...(byMonth.get(d.slice(0, 7)) ?? []), d]);
  const months = await Promise.all(
    [...byMonth].map(async ([month, monthDaysInRange]) => ({
      days: monthDaysInRange,
      videos: await readMonthDone(scope, month, now),
    })),
  );
  return postedInLastDays(months, scope.deals, scope.timeZone);
}
