/**
 * GET /api/creator/referrals — referral link, stats, and attribution list
 * for the session creator.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { isCreatorCapable } from "@/lib/creator/capability";
import {
  getReferralProgramSettings,
  isReferralProgramActive,
} from "@/lib/referral/settings";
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

  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/community
  // leader who opted into a creator account (isCreatorEnabled). The referral code +
  // dashboard are scoped to the session creator's OWN id below. Dedicated VA /
  // non-enabled BRAND stays 403.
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

  const [codeRow, settings, { stats, attributions }] = await Promise.all([
    ensureOrCreateReferralCode(userId!),
    getReferralProgramSettings(),
    getCreatorReferralDashboard(userId!),
  ]);

  const referralLink = codeRow ? buildReferralLink(codeRow.code) : null;

  return NextResponse.json({
    referralLink,
    code: codeRow?.code ?? null,
    // One entry per SELLABLE tier (lib/stripe.ts `SellablePlan`). Lite was
    // missing until the V2 restructure, so the page promised rewards for two
    // of the three plans a referred creator can actually buy.
    rewards: {
      liteCents: settings.referrerRewardLiteCents,
      proCents: settings.referrerRewardProCents,
      maxCents: settings.referrerRewardMaxCents,
    },
    stats,
    attributions,
  });
}
