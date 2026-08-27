/**
 * GET /api/va/creators/[id]/stats — the assigned-creator head + money-free
 * counts for `/va/[creatorId]`.
 *
 * ASSIGNMENT-SCOPED (IDOR): `id` must be in the acting VA's `creatorIds`, else
 * 404 (never 403 — no enumeration).
 *
 * TOMBSTONE (2026-08-08): the `creator` head used to come from the sibling
 * `GET /api/va/creators/[id]/warmup` route (which also returned that creator's
 * daily `WarmupTask` rows). That route went with the in-app warmup product, so
 * the head moved here — the page already called this endpoint.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireVa } from "@/lib/va/auth";
import { getVaCreatorStats } from "@/lib/va/creator-stats";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  if (!creatorIds.includes(id)) {
    return NextResponse.json({ error: "Creator not found" }, { status: 404 });
  }

  const [creator, stats] = await Promise.all([
    prisma.user.findUnique({
      where: { id },
      select: { id: true, name: true, email: true },
    }),
    // Scoped to the ACTING VA — the counts are per (va, creator), not global.
    getVaCreatorStats(vaUserId!, id),
  ]);

  if (!creator) {
    return NextResponse.json({ error: "Creator not found" }, { status: 404 });
  }

  return NextResponse.json({ creator, stats });
}
