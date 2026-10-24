/**
 * "Now" facts for the creator-detail hero (both twins: GET
 * /api/community/creators/[id] and GET /api/brand/creators/[id]) — where is
 * this creator RIGHT NOW: status, tracker, day N, roadmap position, last
 * check-in, videos in the last 7 days, and up to 2 open alert titles.
 *
 * Community lens safe: no email, no money. Every input is already something the
 * org's leader sees elsewhere (roster status/tracker, progress log, roadmap).
 */
import { prisma } from "@/lib/prisma";
import { clipKey } from "@/lib/finances/cross-rail-dedupe";
import { VIDEO_MEDIA_TYPES } from "@/lib/targets/daily-target";
import { getMemberRoadmapProgressForLeader } from "@/lib/community/roadmap";
import { ALERT_VISIBILITY_DAYS } from "@/lib/alerts/creator-trends/queries";
import { latestEntryPerCreatorQuery } from "@/lib/org/progress-log";
import {
  trackerFieldsFromRow,
  type TrackerFieldsPayload,
  type TrackerRowFields,
} from "@/lib/org/tracker";

export interface CreatorNowStatus {
  id: string;
  label: string;
  color: string;
}

export interface CreatorNowFacts {
  status: CreatorNowStatus | null;
  tracker: TrackerFieldsPayload;
  /**
   * Whole days since the join (join day = 0), the SAME figure the roster's
   * "days" column prints (`daysSinceJoined` in components/org/CreatorTracker.tsx).
   * Null when joinedAt is unknown.
   */
  dayN: number | null;
  roadmap: { done: number; total: number; overdue: number } | null;
  /** ISO entryDate of the latest MEMBER-authored progress-log entry, else null. */
  lastCheckIn: string | null;
  /** Distinct videos (one per UnifiedVideo) posted in the last 7 days. */
  videosLast7d: number;
  /**
   * Up to 2 OPEN (not dismissed, inside the Alerts page's 14-day window)
   * creator trend alerts, newest first. Always empty when the org has Alerts
   * turned off (Settings -> Features).
   */
  openAlerts: { id: string; title: string }[];
}

/** The membership columns the hero routes must select for the facts. */
export interface CreatorNowMembership extends Partial<TrackerRowFields> {
  joinedAt?: Date | null;
  status?: CreatorNowStatus | null;
}

export interface CreatorNowPostLike {
  id: string;
  platform: string;
  permalinkUrl: string | null;
  mediaType: string | null;
  postedAt: Date | null;
  unifiedVideoLink?: { unifiedVideoId: string } | null;
}

const DAY_MS = 86_400_000;

/**
 * Distinct VIDEOS posted within `days` of `now`, counted the calendar's way
 * (`listDoneVideos`): VIDEO/REELS/REEL only (photos and carousels are not
 * videos), one per UnifiedVideo group, and a cross-rail copy of the same clip
 * (same `clipKey`) folded into its group.
 */
export function countVideosInWindow(
  posts: readonly CreatorNowPostLike[],
  now: Date,
  days = 7,
): number {
  const since = now.getTime() - days * DAY_MS;
  // Union of the two identities a copy can share: its UnifiedVideo and its clip.
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    while (parent.get(k) !== k) k = parent.get(k)!;
    return k;
  };
  for (const p of posts) {
    if (!p.postedAt || p.postedAt.getTime() < since) continue;
    if (!p.mediaType || !VIDEO_MEDIA_TYPES.includes(p.mediaType)) continue;
    const uv = p.unifiedVideoLink?.unifiedVideoId;
    const clip = clipKey(p.platform, p.permalinkUrl);
    const keys = [uv && `u:${uv}`, clip && `c:${clip}`].filter((k): k is string => !!k);
    if (keys.length === 0) keys.push(`s:${p.id}`);
    for (const k of keys) if (!parent.has(k)) parent.set(k, k);
    const root = find(keys[0]);
    for (const k of keys.slice(1)) parent.set(find(k), root);
  }
  return new Set([...parent.keys()].map(find)).size;
}

/**
 * Whole days since the join, clamped at 0 — the roster's `daysSinceJoined`
 * convention, so the identity "Day N" and the roster "days" never differ.
 * The Unix-epoch sentinel means "unknown".
 */
export function dayNFromJoinedAt(
  joinedAt: Date | null | undefined,
  now: Date,
): number | null {
  if (!joinedAt || joinedAt.getTime() <= 0) return null;
  return Math.max(0, Math.floor((now.getTime() - joinedAt.getTime()) / DAY_MS));
}

/**
 * Load + assemble the facts. `membership` and `posts` are what the route has
 * already read (no duplicate queries); this adds the check-in and roadmap reads.
 * `orgId` is the session-derived org (community or brand id), never a request
 * value — the route's 404 guard has already proven membership.
 */
export async function loadCreatorNowFacts(args: {
  orgId: string;
  creatorId: string;
  membership: CreatorNowMembership | null;
  posts: readonly CreatorNowPostLike[];
  now?: Date;
}): Promise<CreatorNowFacts> {
  const { orgId, creatorId, membership, posts } = args;
  const now = args.now ?? new Date();

  // Latest MEMBER-authored entry only: a LEADER note is the coach's own note,
  // not the creator checking in.
  const q = latestEntryPerCreatorQuery(orgId, [creatorId]);
  const [entries, roadmap, openAlerts] = await Promise.all([
    prisma.progressLogEntry.findMany({
      ...q,
      where: { ...q.where, authorRole: "MEMBER" },
    }),
    getMemberRoadmapProgressForLeader(orgId, creatorId, now),
    // Open = what the Alerts page lists by default (not dismissed, inside the
    // visibility window). `brand.alertsEnabled` is the master toggle: Alerts
    // off -> no rows, so the identity block hides the line.
    prisma.creatorTrendAlert.findMany({
      where: {
        brandId: orgId,
        creatorId,
        dismissedAt: null,
        lastTriggeredAt: {
          gte: new Date(now.getTime() - ALERT_VISIBILITY_DAYS * DAY_MS),
        },
        brand: { alertsEnabled: true },
      },
      select: { id: true, title: true },
      orderBy: [{ lastTriggeredAt: "desc" }, { id: "asc" }],
      take: 2,
    }),
  ]);

  return {
    status: membership?.status ?? null,
    tracker: trackerFieldsFromRow({
      trackerLight: membership?.trackerLight ?? null,
      trackerStartDate: membership?.trackerStartDate ?? null,
      trackerMilestone: membership?.trackerMilestone ?? null,
      trackerNotes: membership?.trackerNotes ?? null,
      trackerPhase: membership?.trackerPhase ?? null,
    }),
    dayN: dayNFromJoinedAt(membership?.joinedAt, now),
    roadmap: roadmap
      ? { done: roadmap.done, total: roadmap.total, overdue: roadmap.overdue }
      : null,
    lastCheckIn: entries[0]?.entryDate.toISOString() ?? null,
    videosLast7d: countVideosInWindow(posts, now),
    openAlerts,
  };
}
