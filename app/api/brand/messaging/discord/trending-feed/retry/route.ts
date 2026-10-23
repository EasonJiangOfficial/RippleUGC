/**
 * POST /api/brand/messaging/discord/trending-feed/retry — the "Retry now"
 * action (U9 of tmp/PLAN-discord-trending-drops.md, §9.1).
 *
 * Clears the org's `blockedAt`/`blockedReason`/`blockedCode` circuit breaker (set on a 401
 * — a bad/revoked bot token, plan §7) and re-enqueues every
 * BLOCKED_PERMISSION delivery under this config so the resume picks up
 * exactly where it stopped.
 *
 * OPTIMISTIC by design (plan §15 item 6, explicitly accepted there): this
 * clears the flag and re-enqueues immediately rather than making a real
 * Discord call inside the settings request to verify first. A still-broken
 * permission simply re-blocks on the next delivery attempt — one wasted
 * round-trip, no worse outcome. None of the sibling settings routes make a
 * live Discord call to verify a save either.
 *
 * BRAND only: a community lifts its stop by re-saving its "Inspo channel"
 * (/api/community/inspo-channel), the route with the community write guards.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { enqueueTrendDelivery } from "@/lib/queue";
import { assertCommunityAllowed } from "@/lib/community/gating";

export const runtime = "nodejs";

export async function POST(): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const community = await assertCommunityAllowed(brandId);
  if (community) return community;

  const config = await prisma.discordTrendingFeedConfig.findFirst({ where: { brandId } });
  if (!config) {
    return NextResponse.json({ error: "No trending-drops feed configured" }, { status: 404 });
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
      // Back to RETRYABLE with no delay — nextAction() resumes from the
      // row's existing `failedPhase`, which this update never touches.
      data: { status: "RETRYABLE", nextAttemptAt: null },
    });
    for (const row of blocked) await enqueueTrendDelivery(row.id);
  }

  return NextResponse.json({ success: true, reenqueued: blocked.length });
}
