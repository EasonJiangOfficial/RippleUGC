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
import type { OrgKind } from "@/lib/brand-auth";
import { loadPostedInLastDays } from "@/lib/org/daily-target-calendar";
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
  /**
   * The daily target calendar's `posted` summed over the creator's last 7
   * local days, today included (`loadPostedInLastDays`): the same counter as
   * the cells, so the two can never disagree.
   */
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

const DAY_MS = 86_400_000;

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
 * Load + assemble the facts. `membership` is what the route has already read;
 * this adds the check-in, roadmap, alert and 7-day video reads. `orgId` /
 * `orgKind` are the session-derived org (community or brand), never a request
 * value — the route's 404 guard has already proven membership.
 */
export async function loadCreatorNowFacts(args: {
  orgId: string;
  orgKind: OrgKind;
  creatorId: string;
  membership: CreatorNowMembership | null;
  now?: Date;
}): Promise<CreatorNowFacts> {
  const { orgId, orgKind, creatorId, membership } = args;
  const now = args.now ?? new Date();

  // Latest MEMBER-authored entry only: a LEADER note is the coach's own note,
  // not the creator checking in.
  const q = latestEntryPerCreatorQuery(orgId, [creatorId]);
  const [entries, roadmap, openAlerts, videosLast7d] = await Promise.all([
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
    loadPostedInLastDays({ orgId, orgKind }, creatorId, now),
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
    videosLast7d,
    openAlerts,
  };
}
