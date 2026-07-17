/**
 * GET /api/creator/feedback — the "Feedback Received" aggregate for the
 * session creator (redesign Phase 1). MONEY-FREE.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { isCreatorCapable } from "@/lib/creator/capability";
import { getCreatorFeedback } from "@/lib/creator/feedback";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/
  // community leader who opted into a creator account (isCreatorEnabled).
  // Scoped to the session creator's own id below (no client-supplied id is
  // ever accepted) — a dedicated VA / non-enabled BRAND/COMMUNITY stays 403.
  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true, isCreatorEnabled: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (!isCreatorCapable(user)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const items = await getCreatorFeedback(userId!);
  return NextResponse.json({ items });
}
