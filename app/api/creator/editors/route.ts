/**
 * GET /api/creator/editors — transparent editor roster for the session creator.
 * Shows each org editor's pending queue + avg edit time. MONEY-FREE.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { getCreatorEditorRoster } from "@/lib/editor/creator-roster";
import { parseWorkspacePeriod } from "@/lib/workspace/period";

export async function GET(req: Request) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (user.role !== "CREATOR") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { since } = parseWorkspacePeriod(
    new URL(req.url).searchParams.get("period"),
  );

  const roster = await getCreatorEditorRoster(userId!, { since });
  return NextResponse.json(roster);
}
