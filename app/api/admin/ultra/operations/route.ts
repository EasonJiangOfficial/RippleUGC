/**
 * GET /api/admin/ultra/operations — admin "Today's operations" panel (Inc 9,
 * plan §299). Per Ultra creator: next post time, assigned VA, and config
 * warnings (no VA / VA without shift profile / READY folder not configured /
 * post interval unset).
 *
 * TOMBSTONE (2026-08-08): this also returned today's `VaWarmupTask` chips and
 * an all-time MISSED warmup count per creator, fetched over a 3-UTC-day
 * SUPERSET window (F1) that `buildOpsRows` clamped to each creator's VA-local
 * calendar day. All of it went with the in-app warmup product.
 *
 * Admin-only (requireAdmin) — plan/billing context is allowed on this surface
 * (the money-free rail covers VA/editor read models, not admin).
 *
 * All derivation lives in lib/ultra/ops-panel.ts (pure, prisma-free); this
 * route only runs the cheapest queries and shapes nothing itself.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { MANAGED_CREATOR_WHERE } from "@/lib/va/managed-creator";
import { prisma } from "@/lib/prisma";
import { buildOpsRows } from "@/lib/ultra/ops-panel";

export async function GET(): Promise<NextResponse> {
  const { error } = await requireAdmin();
  if (error) return error;

  const now = new Date();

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

  const [assignments, upcomingPosts, campaigns] =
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
    campaigns,
  });

  return NextResponse.json({
    generatedAt: now.toISOString(),
    creators: rows,
  });
}
