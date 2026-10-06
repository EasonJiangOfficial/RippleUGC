/**
 * GET /api/posts/boosted-slot?at=<ISO>&accountIds=a,b&postId=<id>
 *
 * Read-only hint for the composer and planner: Swello's live posting rules
 * (`lib/swello/capabilities.ts`) and whether this slot would be refused, with
 * the next slot it accepts. The same check every boosted write runs under
 * BOOSTED_SLOT_LOCK (`lib/swello/boosted-slot-guard.ts`); this read takes no
 * lock and authorizes nothing.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { getBoostedLimits } from "@/lib/swello/capabilities";
import { checkBoostedSlot } from "@/lib/swello/boosted-slot-guard";
import { boostedConstraintSummary } from "@/lib/scheduling/boosted-window";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const params = new URL(req.url).searchParams;
  const limits = await getBoostedLimits();
  const at = Date.parse(params.get("at") ?? "");
  const requested = (params.get("accountIds") ?? "").split(",").filter(Boolean).slice(0, 20);
  // The session user's own accounts only; another user's id is silently dropped.
  const owned = requested.length
    ? (await prisma.connectedAccount.findMany({ where: { id: { in: requested }, userId: userId! }, select: { id: true } })).map((a) => a.id)
    : [];
  const problem = Number.isFinite(at)
    ? await checkBoostedSlot({ connectedAccountIds: owned, scheduledAt: new Date(at), excludePostId: params.get("postId") || undefined, limits })
    : null;
  return NextResponse.json({ summary: boostedConstraintSummary(limits), problem, source: limits.source });
}
