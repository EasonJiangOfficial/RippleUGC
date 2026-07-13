/**
 * POST /api/creator/referrals/link — ensure referral code exists and return link.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { isCreatorCapable } from "@/lib/creator/capability";
import { isReferralProgramActive } from "@/lib/referral/settings";
import {
  buildReferralLink,
  ensureOrCreateReferralCode,
} from "@/lib/referral/codes";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

async function postHandler(_req: NextRequest) {
  if (!(await isReferralProgramActive())) return notFound();

  const { userId, error } = await requireSession();
  if (error) return error;

  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/community
  // leader who opted into a creator account (isCreatorEnabled). The referral code
  // is scoped to the session creator's OWN id below. Dedicated VA / non-enabled
  // BRAND stays 403.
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

  const codeRow = await ensureOrCreateReferralCode(userId!);
  if (!codeRow) {
    return NextResponse.json(
      { error: "Could not create referral code" },
      { status: 500 },
    );
  }

  return NextResponse.json({
    link: buildReferralLink(codeRow.code),
    code: codeRow.code,
  });
}

export const POST = withJsonErrorBoundary("creator/referrals/link POST", postHandler);
