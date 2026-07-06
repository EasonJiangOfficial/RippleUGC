/**
 * GET /api/creator/referrals — referral link, stats, and attribution list
 * for the session creator.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { isReferralProgramActive } from "@/lib/referral/settings";
import {
  buildReferralLink,
  ensureOrCreateReferralCode,
} from "@/lib/referral/codes";
import { getCreatorReferralDashboard } from "@/lib/referral/creator-stats";

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

export async function GET(_req: NextRequest) {
  if (!(await isReferralProgramActive())) return notFound();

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

  const codeRow = await ensureOrCreateReferralCode(userId!);
  const referralLink = codeRow ? buildReferralLink(codeRow.code) : null;
  const { stats, attributions } = await getCreatorReferralDashboard(userId!);

  return NextResponse.json({
    referralLink,
    code: codeRow?.code ?? null,
    stats,
    attributions,
  });
}
