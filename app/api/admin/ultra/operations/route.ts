/**
 * GET /api/admin/ultra/operations — admin "Today's operations" panel (Inc 9,
 * plan §299). Per Ultra creator: next post time, assigned VA, today's warmup
 * task state, all-time missed count, and config warnings (no VA / VA without
 * shift profile / READY folder not configured / post interval unset).
 *
 * Admin-only (requireAdmin) — plan/billing context is allowed on this surface
 * (the money-free rail covers VA/editor read models, not admin).
 *
 * All derivation lives in lib/ultra/ops-panel.ts (pure, prisma-free); this
 * route only runs the cheapest queries and shapes nothing itself.
 *
 * F1 (per-VA "today"): a creator's "today" is their assigned VA's LOCAL
 * calendar day (VaProfile.timezone), not the UTC day — a Tokyo/Pacific VA whose
 * warmup window straddles UTC midnight would otherwise see the wrong day. This
 * route can't know each creator's local day, so it fetches warmup tasks over a
 * 3-UTC-day SUPERSET ([todayStart − 24h, todayStart + 48h)) that covers every
 * IANA offset (UTC−12…+14), and buildOpsRows clamps each creator's tasks to
 * their VA-local day (UTC fallback when the VA has no profile). The superset is
 * O(roster × 3 days) at pilot scale — cheap, and the module is authoritative.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { MANAGED_CREATOR_WHERE } from "@/lib/va/managed-creator";
import { prisma } from "@/lib/prisma";
import { utcStartOfDay } from "@/lib/date-utc";
import { buildOpsRows } from "@/lib/ultra/ops-panel";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function GET(): Promise<NextResponse> {
  const { error } = await requireAdmin();
  if (error) return error;

  const now = new Date();
  const todayStart = utcStartOfDay(now);
  // 3-UTC-day superset around today so no VA-local "today" is missed regardless
  // of timezone (UTC−12…+14). buildOpsRows does the authoritative per-creator
  // local-day clamp; over-fetching one day on each side is cheap at pilot scale.
  const fetchWindowStart = new Date(todayStart.getTime() - DAY_MS);
  const fetchWindowEnd = new Date(todayStart.getTime() + 2 * DAY_MS);

  // MEMBERSHIP: the runsheet is today's staff work, so it covers exactly the
  // creators a VA is assigned to (spec Q17 deleted the plan tier this filtered
  // on; see lib/va/managed-creator.ts).
  const creators = await prisma.user.findMany({
    where: { ...MANAGED_CREATOR_WHERE, role: "CREATOR" },
    select: { id: true, name: true, email: true },
    orderBy: { email: "asc" },
  });

  if (creators.length === 0) {
    return NextResponse.json({ generatedAt: now.toISOString(), creators: [] });
  }

  const creatorIds = creators.map((c) => c.id);

  const [assignments, upcomingPosts, todayTasks, missedCounts, campaigns] =
    await Promise.all([
      prisma.vaAssignment.findMany({
        where: { creatorUserId: { in: creatorIds } },
        select: {
          creatorUserId: true,
          vaUserId: true,
          va: { select: { name: true, email: true } },
        },
      }),
      prisma.scheduledPost.findMany({
        where: {
          userId: { in: creatorIds },
          status: "SCHEDULED",
          videoId: { not: null },
          scheduledAt: { gte: now },
        },
        orderBy: { scheduledAt: "asc" },
        select: { userId: true, scheduledAt: true, campaignId: true },
      }),
      prisma.vaWarmupTask.findMany({
        where: {
          scheduledPost: { userId: { in: creatorIds } },
          windowStart: { gte: fetchWindowStart, lt: fetchWindowEnd },
        },
        select: {
          kind: true,
          status: true,
          windowStart: true,
          scheduledPost: { select: { userId: true } },
        },
      }),
      // All-time MISSED count per creator — COUNTED IN THE DB (one cheap
      // indexed count per roster creator via the [status, windowEnd] index),
      // never by fetching every historical MISSED row into JS. groupBy can't
      // reach the relation's userId (VaWarmupTask has no creator column), so
      // a per-creator prisma.count is the roster-bounded equivalent — the
      // Ultra roster is pilot-small, and this stays O(roster), not O(rows).
      Promise.all(
        creatorIds.map(async (creatorId) => ({
          userId: creatorId,
          count: await prisma.vaWarmupTask.count({
            where: {
              status: "MISSED",
              scheduledPost: { userId: creatorId },
            },
          }),
        })),
      ),
      prisma.campaign.findMany({
        where: { userId: { in: creatorIds }, archivedAt: null },
        select: {
          id: true,
          name: true,
          userId: true,
          brandId: true,
          dailyVideos: true,
          postIntervalMin: true,
          driveWatchFolder: {
            select: { folderId: true, rawFolderId: true, readyFolderId: true },
          },
        },
      }),
    ]);

  // VaProfile presence for the assigned VAs (depends on the assignment rows).
  const vaIds = [...new Set(assignments.map((a) => a.vaUserId))];
  const vaProfiles =
    vaIds.length > 0
      ? await prisma.vaProfile.findMany({
          where: { vaUserId: { in: vaIds } },
          select: { vaUserId: true, timezone: true },
        })
      : [];

  const rows = buildOpsRows({
    creators,
    assignments,
    vaProfiles,
    now,
    upcomingPosts,
    todayTasks,
    missedCounts,
    campaigns,
  });

  return NextResponse.json({
    generatedAt: now.toISOString(),
    creators: rows,
  });
}
