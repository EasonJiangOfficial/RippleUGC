/**
 * Daily video target — the ONE server answer to "how many videos has this
 * creator done today on this UGC deal?" (owner 2026-10-22: counts as hit =
 * "Posted or scheduled for today").
 *
 * done = videos LIVE on the deal's live connected accounts that local day
 *        (the earnings calendar's notion: synced PlatformPost VIDEO/REELS/REEL,
 *        one per UnifiedVideo group, cross-rail copies dropped, dated and owned
 *        by the group's most-viewed row)
 *      + Ripple posts WITH a video landing that local day that are not synced
 *        yet (SCHEDULED / PUBLISHING by scheduledAt, and only while that is
 *        not more than OVERDUE_GRACE_MS in the past: a post stuck since 09:00
 *        is not "scheduled for today"; PUBLISHED / PARTIALLY_PUBLISHED with no
 *        PlatformPost yet, by publish time).
 * A Ripple post that published and synced counts once (its PlatformPost
 * group); a video cross-posted to several platforms counts once. Empty planner
 * rows, drafts, posts with no target, PENDING_APPROVAL, FAILED, CANCELLED and
 * REJECTED never count. Per deal: over-delivery on one never offsets another.
 *
 * Same grouping limits as the calendar (parity, on purpose): one video
 * uploaded to two accounts of a deal with no UnifiedVideo link and no shared
 * permalink counts twice until unification links it; and only rows posted
 * inside the window are read, so a group whose most-viewed row is from an
 * earlier day is dated by its in-window rows.
 *
 * Readers: lib/targets/daily-target-reminders.ts (the 08/14/19 local sends and
 * the outbox's send-time recheck), lib/community/discord-digest.ts ("X of Y
 * left today") and lib/org/daily-target-calendar.ts (the coach's month
 * calendar, via listDoneVideos).
 */
import type { PostStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { clipKey, dropCrossRailCopies } from "@/lib/finances/cross-rail-dedupe";

export { zonedClock, zonedDayWindow } from "@/lib/drive/schedule-time";

/** Where nothing else names the creator's zone (most of the cohort is US East). */
export const DEFAULT_TIME_ZONE = "America/New_York";

/** Video media types, the same set the calendar and the pay cycle count. */
export const VIDEO_MEDIA_TYPES = ["VIDEO", "REELS", "REEL"];

const RIPPLE_STATUSES: PostStatus[] = ["SCHEDULED", "PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED"];
/** Published Ripple posts only (the coach calendar counts what went live, never what is scheduled). */
export const PUBLISHED_POST_STATUSES: PostStatus[] = ["PUBLISHED", "PARTIALLY_PUBLISHED"];
const PUBLISHED_STATUSES: ReadonlySet<PostStatus> = new Set(PUBLISHED_POST_STATUSES);

/**
 * How long a SCHEDULED / PUBLISHING post may sit past its time and still
 * count. ponytail: one flat hour; read publish-recovery's state if stuck
 * posts need a sharper line.
 */
export const OVERDUE_GRACE_MS = 60 * 60 * 1000;

/** True for a zone name this runtime can format in (IANA names and aliases). */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** User.timezone, else the most recent Drive folder's zone, else America/New_York. */
export function resolveTimeZone(userTz: string | null | undefined, folderTz?: string | null): string {
  if (isValidTimeZone(userTz)) return userTz;
  if (isValidTimeZone(folderTz)) return folderTz;
  return DEFAULT_TIME_ZONE;
}

/** One deal and the [start, end) of the local day being counted. */
export interface DealWindow {
  id: string;
  start: Date;
  end: Date;
}

export const SYNCED_SELECT = {
  id: true,
  platform: true,
  platformPostId: true,
  permalinkUrl: true,
  connectedAccountId: true,
  viewCount: true,
  postedAt: true,
  excludeFromEarnings: true,
  markedIrrelevantAt: true,
  manualEarningsOverride: true,
  paymentPerVideoSnapshot: true,
  unifiedVideoLink: { select: { unifiedVideoId: true } },
  connectedAccount: { select: { campaignId: true } },
} as const;

export interface SyncedVideoRow {
  id: string;
  platform: string;
  platformPostId: string;
  permalinkUrl: string | null;
  connectedAccountId: string;
  viewCount: number;
  postedAt: Date;
  excludeFromEarnings: boolean;
  markedIrrelevantAt: Date | null;
  manualEarningsOverride: unknown;
  paymentPerVideoSnapshot: unknown;
  unifiedVideoLink: { unifiedVideoId: string } | null;
  connectedAccount: { campaignId: string | null };
}

/** The ScheduledPost columns {@link RipplePostRow} reads. */
export const RIPPLE_SELECT = {
  campaignId: true,
  status: true,
  scheduledAt: true,
  targets: {
    select: {
      connectedAccountId: true,
      platformPostId: true,
      publishedAt: true,
      platformPost: { select: { id: true } },
      facebookCrosspostPlatformPost: { select: { id: true } },
    },
  },
} as const;

export interface RipplePostRow {
  campaignId: string | null;
  status: PostStatus;
  scheduledAt: Date;
  targets: {
    connectedAccountId: string;
    platformPostId: string | null;
    publishedAt: Date | null;
    platformPost: { id: string } | null;
    facebookCrosspostPlatformPost: { id: string } | null;
  }[];
}

/**
 * One counted video: the deal it counts toward, the instant that dates it, and
 * its synced rows with the most-viewed one first-class (`best`). `rows` and
 * `best` are null for a Ripple post that is not synced yet.
 */
export interface DoneVideo<S extends SyncedVideoRow = SyncedVideoRow> {
  dealId: string | null;
  at: Date;
  rows: S[] | null;
  best: S | null;
}

/**
 * Pure: every video the two reads hold, each ONCE, dated and owned the way
 * {@link tallyDone} counts it (no day window applied). Shared with the coach
 * calendar (lib/org/daily-target-calendar.ts), which buckets the same list by
 * local day, so its counts and its thumbnails can never disagree with this.
 */
export function listDoneVideos<S extends SyncedVideoRow>(
  synced: readonly S[],
  ripple: readonly RipplePostRow[],
  now: Date,
): DoneVideo<S>[] {
  const overdueBefore = now.getTime() - OVERDUE_GRACE_MS;
  const out: DoneVideo<S>[] = [];

  // Synced videos, grouped the calendar's way. Every row id (a dropped rail
  // copy included) and every (account, platform id) pair points at its group.
  const kept = dropCrossRailCopies([...synced]);
  const groups = new Map<string, S[]>();
  const groupOfRow = new Map<string, string>();
  const groupOfClip = new Map<string, string>();
  for (const row of kept) {
    const g = row.unifiedVideoLink?.unifiedVideoId ?? `row:${row.id}`;
    groups.set(g, [...(groups.get(g) ?? []), row]);
    groupOfRow.set(row.id, g);
    const clip = clipKey(row.platform, row.permalinkUrl);
    if (clip) groupOfClip.set(clip, g);
  }
  for (const row of synced) {
    if (groupOfRow.has(row.id)) continue;
    const clip = clipKey(row.platform, row.permalinkUrl);
    const g = clip ? groupOfClip.get(clip) : undefined;
    if (g) groupOfRow.set(row.id, g);
  }
  const groupOfPlatformId = new Map<string, string>();
  for (const row of synced) {
    const g = groupOfRow.get(row.id);
    if (g) groupOfPlatformId.set(`${row.connectedAccountId}|${row.platformPostId}`, g);
  }

  // One Ripple post whose targets synced into two unlinked groups is ONE video.
  const parent = new Map<string, string>();
  const root = (g: string): string => {
    while (parent.has(g)) g = parent.get(g)!;
    return g;
  };

  for (const post of ripple) {
    const linked = new Set<string>();
    let synced = false;
    for (const t of post.targets) {
      for (const pp of [t.platformPost, t.facebookCrosspostPlatformPost]) {
        if (!pp) continue;
        synced = true;
        const g = groupOfRow.get(pp.id);
        if (g) linked.add(root(g));
      }
      const g = t.platformPostId ? groupOfPlatformId.get(`${t.connectedAccountId}|${t.platformPostId}`) : undefined;
      if (g) {
        synced = true;
        linked.add(root(g));
      }
    }
    if (linked.size > 0) {
      const [first, ...rest] = [...linked];
      for (const g of rest) if (g !== first) parent.set(g, first);
      continue;
    }
    // Synced but not in today's synced set (another day, a disconnected
    // account): the PlatformPost is the truth, and it is not today's.
    if (synced) continue;
    const publishedAt = post.targets
      .map((t) => t.publishedAt)
      .filter((d): d is Date => d instanceof Date)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    const published = PUBLISHED_STATUSES.has(post.status);
    // Not published yet and long past its time: stuck, not "scheduled for today".
    if (!published && post.scheduledAt.getTime() < overdueBefore) continue;
    const at = published ? (publishedAt ?? post.scheduledAt) : post.scheduledAt;
    out.push({ dealId: post.campaignId, at, rows: null, best: null });
  }

  // Each merged group once, on its most-viewed row's deal and date.
  const merged = new Map<string, S[]>();
  for (const [g, rows] of groups) {
    const r = root(g);
    merged.set(r, [...(merged.get(r) ?? []), ...rows]);
  }
  for (const rows of merged.values()) {
    const best = rows.reduce((a, b) =>
      b.viewCount > a.viewCount || (b.viewCount === a.viewCount && b.id > a.id) ? b : a,
    );
    out.push({ dealId: best.connectedAccount.campaignId, at: best.postedAt, rows, best });
  }
  return out;
}

/** Pure: done per deal from the two reads, as of `now` (exported for tests). */
export function tallyDone(
  deals: readonly DealWindow[],
  synced: readonly SyncedVideoRow[],
  ripple: readonly RipplePostRow[],
  now: Date,
): Map<string, number> {
  const windows = new Map(deals.map((d) => [d.id, d]));
  const out = new Map(deals.map((d) => [d.id, 0]));
  for (const v of listDoneVideos(synced, ripple, now)) {
    const w = v.dealId ? windows.get(v.dealId) : undefined;
    if (w && v.at >= w.start && v.at < w.end) out.set(w.id, out.get(w.id)! + 1);
  }
  return out;
}

/**
 * Videos done per deal as of `now`, each in its own local-day window. Two
 * reads for any number of deals and creators (the windows may differ per
 * creator's zone).
 */
export async function countDoneByDeal(deals: readonly DealWindow[], now: Date): Promise<Map<string, number>> {
  if (deals.length === 0) return new Map();
  const ids = [...new Set(deals.map((d) => d.id))];
  const from = new Date(Math.min(...deals.map((d) => d.start.getTime())));
  const to = new Date(Math.max(...deals.map((d) => d.end.getTime())));
  const [synced, ripple] = await Promise.all([
    prisma.platformPost.findMany({
      where: {
        mediaType: { in: VIDEO_MEDIA_TYPES },
        postedAt: { gte: from, lt: to },
        connectedAccount: { disconnectedAt: null, campaignId: { in: ids } },
      },
      select: SYNCED_SELECT,
    }),
    prisma.scheduledPost.findMany({
      where: {
        campaignId: { in: ids },
        videoId: { not: null },
        status: { in: RIPPLE_STATUSES },
        targets: { some: {} },
        OR: [
          { scheduledAt: { gte: from, lt: to } },
          { targets: { some: { publishedAt: { gte: from, lt: to } } } },
        ],
      },
      select: RIPPLE_SELECT,
    }),
  ]);
  return tallyDone(deals, synced, ripple, now);
}
