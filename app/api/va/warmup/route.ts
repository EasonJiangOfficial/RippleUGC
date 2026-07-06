/**
 * GET /api/va/warmup — the acting VA's HUMAN warmup tasks for TODAY.
 *
 * ASSIGNMENT-SCOPED (IDOR guard): every row is filtered by BOTH
 * `vaUserId` (the acting VA), `creatorUserId ∈ requireVa().creatorIds` (the
 * exact creators assigned to this VA within their org), AND today's UTC day
 * index. A VA can never read another VA's tasks, an unassigned creator's tasks,
 * or a different day's tasks.
 *
 * MONEY-FREE: returns only account + warmup-task fields (platform, username,
 * status, notes, timestamps) — never earnings/pay/payout.
 *
 * Read model for the /va/warmup workspace. Mutations live in
 * ./[id]/claim and ./[id]/complete.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireVa } from "@/lib/va/auth";
import { warmupDayIndex } from "@/lib/va/warmup-queue";

export async function GET() {
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  const day = warmupDayIndex();

  // Not-yet-assigned VA → explicit empty set (UI renders an empty state).
  if (creatorIds.length === 0) {
    return NextResponse.json({ day, tasks: [] });
  }

  const tasks = await prisma.warmupTask.findMany({
    where: {
      vaUserId,
      day,
      creatorUserId: { in: creatorIds },
    },
    select: {
      id: true,
      status: true,
      claimedAt: true,
      completedAt: true,
      notes: true,
      creatorUserId: true,
      connectedAccount: {
        select: {
          id: true,
          platform: true,
          username: true,
          followersCount: true,
        },
      },
      creator: { select: { id: true, name: true, email: true } },
    },
    orderBy: [{ creatorUserId: "asc" }, { connectedAccountId: "asc" }],
  });

  return NextResponse.json({
    day,
    tasks: tasks.map((t) => ({
      id: t.id,
      status: t.status,
      claimedAt: t.claimedAt,
      completedAt: t.completedAt,
      notes: t.notes,
      creator: {
        id: t.creator.id,
        name: t.creator.name,
        email: t.creator.email,
      },
      account: {
        id: t.connectedAccount.id,
        platform: t.connectedAccount.platform,
        username: t.connectedAccount.username,
        followersCount: t.connectedAccount.followersCount,
      },
    })),
  });
}
