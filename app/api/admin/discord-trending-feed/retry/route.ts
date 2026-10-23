/**
 * POST /api/admin/discord-trending-feed/retry — the platform-feed "Retry
 * now" action. Admin-only sibling of
 * app/api/brand/messaging/discord/trending-feed/retry/route.ts: same
 * behavior (clears blockedAt/blockedReason/blockedCode, re-enqueues every
 * BLOCKED_PERMISSION delivery), scoped to the ONE brandId: null config row
 * instead of an org's.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { enqueueTrendDelivery } from "@/lib/queue";

export const runtime = "nodejs";

export async function POST(): Promise<NextResponse> {
  const { error } = await requireAdmin("settings.security");
  if (error) return error;

  const config = await prisma.discordTrendingFeedConfig.findFirst({ where: { brandId: null } });
  if (!config) {
    return NextResponse.json({ error: "No platform trending-drops feed configured" }, { status: 404 });
  }

  await prisma.discordTrendingFeedConfig.update({
    where: { id: config.id },
    data: { blockedAt: null, blockedReason: null, blockedCode: null },
  });

  const blocked = await prisma.discordTrendDelivery.findMany({
    where: { feedConfigId: config.id, status: "BLOCKED_PERMISSION" },
    select: { id: true },
  });

  if (blocked.length > 0) {
    await prisma.discordTrendDelivery.updateMany({
      where: { id: { in: blocked.map((d) => d.id) } },
      data: { status: "RETRYABLE", nextAttemptAt: null },
    });
    for (const row of blocked) await enqueueTrendDelivery(row.id);
  }

  return NextResponse.json({ success: true, reenqueued: blocked.length });
}
