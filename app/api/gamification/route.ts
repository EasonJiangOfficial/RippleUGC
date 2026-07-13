/**
 * GET  /api/gamification — Get user's gamification state (XP, level, tier, streak)
 * POST /api/gamification — Toggle sound setting
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getGamificationData } from "@/lib/gamification";
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const data = await getGamificationData(userId!);
  if (!data) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  return NextResponse.json(data);
}

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await parseJsonBody<{ soundEnabled?: unknown }>(req);

  // Toggle sound
  if (typeof body.soundEnabled === "boolean") {
    await prisma.user.update({
      where: { id: userId! },
      data: { soundEnabled: body.soundEnabled },
    });
    return NextResponse.json({ soundEnabled: body.soundEnabled });
  }

  return NextResponse.json({ error: "Invalid request" }, { status: 400 });
}

export const POST = withJsonErrorBoundary("gamification POST", postHandler);
