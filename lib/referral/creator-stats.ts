/**
 * Creator referral dashboard — stats and attribution list assembly.
 */
import { prisma } from "@/lib/prisma";
import type { ReferralAttributionStatus } from "@prisma/client";
import { REFERRAL_ATTRIBUTION_STATUS_LABELS } from "@/lib/referral/types";
import { maskEmail, maskName } from "@/lib/referral/mask";
import { computeAvailableBalance } from "@/lib/referral/balance";

export interface CreatorReferralStats {
  clicks: number;
  signups: number;
  conversions: number;
  earningsCents: number;
  availableCents: number;
}

export interface CreatorReferralAttributionDto {
  id: string;
  referredName: string | null;
  referredEmailMasked: string | null;
  status: ReferralAttributionStatus;
  statusLabel: string;
  clickedAt: string;
  signedUpAt: string | null;
  convertedAt: string | null;
  commissionCents: number;
}

const SIGNUP_STATUSES: ReferralAttributionStatus[] = ["SIGNED_UP", "CONVERTED"];

function commissionTotal(
  commissions: { amountCents: number; status: string }[],
): number {
  return commissions
    .filter((c) => c.status === "APPROVED" || c.status === "PAID")
    .reduce((sum, c) => sum + c.amountCents, 0);
}

export async function getCreatorReferralDashboard(
  referrerId: string,
): Promise<{
  stats: CreatorReferralStats;
  attributions: CreatorReferralAttributionDto[];
}> {
  const [attributions, earningsAgg, availableCents] = await Promise.all([
    prisma.referralAttribution.findMany({
      where: { referrerId },
      include: {
        referred: { select: { name: true, email: true } },
        commissions: { select: { amountCents: true, status: true } },
      },
      orderBy: { clickedAt: "desc" },
    }),
    prisma.referralCommission.aggregate({
      where: {
        referrerId,
        status: { in: ["APPROVED", "PAID"] },
      },
      _sum: { amountCents: true },
    }),
    computeAvailableBalance(referrerId),
  ]);

  const clicks = attributions.length;
  const signups = attributions.filter((a) =>
    SIGNUP_STATUSES.includes(a.status),
  ).length;
  const conversions = attributions.filter(
    (a) => a.status === "CONVERTED",
  ).length;

  const stats: CreatorReferralStats = {
    clicks,
    signups,
    conversions,
    earningsCents: earningsAgg._sum.amountCents ?? 0,
    availableCents,
  };

  const rows: CreatorReferralAttributionDto[] = attributions.map((a) => ({
    id: a.id,
    referredName: a.referred ? maskName(a.referred.name) : null,
    referredEmailMasked: a.referred?.email
      ? maskEmail(a.referred.email)
      : null,
    status: a.status,
    statusLabel: REFERRAL_ATTRIBUTION_STATUS_LABELS[a.status],
    clickedAt: a.clickedAt.toISOString(),
    signedUpAt: a.signedUpAt?.toISOString() ?? null,
    convertedAt: a.convertedAt?.toISOString() ?? null,
    commissionCents: commissionTotal(a.commissions),
  }));

  return { stats, attributions: rows };
}
