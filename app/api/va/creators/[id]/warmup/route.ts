/**
 * GET /api/va/creators/[id]/warmup — the acting VA's HUMAN warmup tasks for ONE
 * assigned creator, for TODAY. Backs the per-creator click-through view at
 * /va/[creatorId].
 *
 * ASSIGNMENT-SCOPED (IDOR guard): the URL `id` is checked against
 * `requireVa().creatorIds` (the exact creators assigned to this VA within their
 * org) BEFORE any DB read. A creator not assigned to this VA — another VA's
 * creator, an unassigned creator, a bogus id — returns 404 (no existence leak).
 * Every task row is additionally filtered by the acting `vaUserId`,
 * `creatorUserId === id`, AND today's UTC day index, so this endpoint can only
 * ever surface that VA's tasks for that one creator on the current day.
 *
 * MONEY-FREE: selects only account + warmup-task fields (platform, username,
 * followers, status, notes, timestamps) — never earnings/pay/payout, never the
 * connected account's cookies/proxy/fingerprint tokens. Mirrors the money-free
 * shape of GET /api/va/warmup. Read model only — the claim/complete mutations
 * live at /api/va/warmup/[id]/claim and /complete (reused as-is).
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireVa } from "@/lib/va/auth";
import { warmupDayIndex } from "@/lib/va/warmup-queue";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  // IDOR guard — a VA may only view a creator ASSIGNED to them. Anything else
  // is 404 (do not distinguish "not assigned" from "does not exist"). This runs
  // before any DB read, so an unauthorized id costs nothing and leaks nothing.
  if (!creatorIds.includes(id)) {
    return NextResponse.json({ error: "Creator not found" }, { status: 404 });
  }

  const day = warmupDayIndex();

  const [creator, tasks] = await Promise.all([
    prisma.user.findUnique({
      where: { id },
      select: { id: true, name: true, email: true },
    }),
    prisma.warmupTask.findMany({
      where: { vaUserId, day, creatorUserId: id },
      select: {
        id: true,
        status: true,
        claimedAt: true,
        completedAt: true,
        notes: true,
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
      orderBy: { connectedAccountId: "asc" },
    }),
  ]);

  // Defensive: an assigned id whose user row vanished (deleted mid-session).
  if (!creator) {
    return NextResponse.json({ error: "Creator not found" }, { status: 404 });
  }

  return NextResponse.json({
    creator: {
      id: creator.id,
      name: creator.name,
      email: creator.email,
    },
    day,
    // Explicit whitelist mapping — the ONLY fields that leave the server. Even
    // if a future `select` change over-fetched, this map drops anything not
    // listed here (money-safety belt-and-suspenders).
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
