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
 * TODO (post-pilot): the "today" window is the UTC day (utcStartOfDay), not
 * the VA's shift timezone — refine to the VaProfile timezone once the panel
 * graduates from pilot.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { utcStartOfDay } from "@/lib/date-utc";
import { buildOpsRows } from "@/lib/ultra/ops-panel";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function GET(): Promise<NextResponse> {
  const { error } = await requireAdmin();
  if (error) return error;

  const now = new Date();
  const todayStart = utcStartOfDay(now);
  const todayEnd = new Date(todayStart.getTime() + DAY_MS);

  const creators = await prisma.user.findMany({
    where: { plan: "ULTRA", role: "CREATOR" },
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
          windowStart: { gte: todayStart, lt: todayEnd },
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
          select: { vaUserId: true },
        })
      : [];

  const rows = buildOpsRows({
    creators,
    assignments,
    vaProfileVaIds: vaProfiles.map((p) => p.vaUserId),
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
