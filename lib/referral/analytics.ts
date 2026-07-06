/**
 * Admin referral program analytics — aggregates, attribution list, top referrers.
 */
import { prisma } from "@/lib/prisma";
import type { ReferralAttributionStatus } from "@prisma/client";
import { REFERRAL_ATTRIBUTION_STATUS_LABELS } from "@/lib/referral/types";

const SIGNUP_STATUSES: ReferralAttributionStatus[] = ["SIGNED_UP", "CONVERTED"];

export interface ReferralProgramSummary {
  clicks: number;
  signups: number;
  conversions: number;
  /** Percentage of signups that converted (0–100). */
  conversionRate: number;
  totalPaidOutCents: number;
}

export interface AdminReferralAttributionDto {
  id: string;
  referrerId: string;
  referrerEmail: string;
  referrerName: string | null;
  referredEmail: string | null;
  referredName: string | null;
  status: ReferralAttributionStatus;
  statusLabel: string;
  clickedAt: string;
  signedUpAt: string | null;
  convertedAt: string | null;
  commissionCents: number;
  invalidReason: string | null;
}

export interface TopReferrerDto {
  referrerId: string;
  referrerEmail: string;
  referrerName: string | null;
  clicks: number;
  signups: number;
  conversions: number;
  earningsCents: number;
}

export interface ListReferralAttributionsParams {
  page: number;
  limit: number;
  status?: ReferralAttributionStatus;
  referrerId?: string;
}

export interface ListReferralAttributionsResult {
  items: AdminReferralAttributionDto[];
  total: number;
  page: number;
  limit: number;
}

function commissionTotal(
  commissions: { amountCents: number; status: string }[],
): number {
  return commissions
    .filter((c) => c.status === "APPROVED" || c.status === "PAID")
    .reduce((sum, c) => sum + c.amountCents, 0);
}

export async function getReferralProgramSummary(): Promise<ReferralProgramSummary> {
  const [clicks, signups, conversions, paidAgg] = await Promise.all([
    prisma.referralAttribution.count(),
    prisma.referralAttribution.count({
      where: { status: { in: SIGNUP_STATUSES } },
    }),
    prisma.referralAttribution.count({
      where: { status: "CONVERTED" },
    }),
    prisma.referralCommission.aggregate({
      where: { status: "PAID" },
      _sum: { amountCents: true },
    }),
  ]);

  const conversionRate =
    signups > 0 ? Math.round((conversions / signups) * 1000) / 10 : 0;

  return {
    clicks,
    signups,
    conversions,
    conversionRate,
    totalPaidOutCents: paidAgg._sum.amountCents ?? 0,
  };
}

export async function listReferralAttributions(
  params: ListReferralAttributionsParams,
): Promise<ListReferralAttributionsResult> {
  const page = Math.max(1, params.page);
  const limit = Math.min(50, Math.max(1, params.limit));
  const skip = (page - 1) * limit;

  const where = {
    ...(params.status ? { status: params.status } : {}),
    ...(params.referrerId ? { referrerId: params.referrerId } : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.referralAttribution.findMany({
      where,
      include: {
        referrer: { select: { email: true, name: true } },
        referred: { select: { email: true, name: true } },
        commissions: { select: { amountCents: true, status: true } },
      },
      orderBy: { clickedAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.referralAttribution.count({ where }),
  ]);

  const items: AdminReferralAttributionDto[] = rows.map((row) => ({
    id: row.id,
    referrerId: row.referrerId,
    referrerEmail: row.referrer.email,
    referrerName: row.referrer.name,
    referredEmail: row.referred?.email ?? null,
    referredName: row.referred?.name ?? null,
    status: row.status,
    statusLabel: REFERRAL_ATTRIBUTION_STATUS_LABELS[row.status],
    clickedAt: row.clickedAt.toISOString(),
    signedUpAt: row.signedUpAt?.toISOString() ?? null,
    convertedAt: row.convertedAt?.toISOString() ?? null,
    commissionCents: commissionTotal(row.commissions),
    invalidReason: row.invalidReason,
  }));

  return { items, total, page, limit };
}

export async function getTopReferrers(
  limit: number,
): Promise<TopReferrerDto[]> {
  const capped = Math.min(50, Math.max(1, limit));

  const grouped = await prisma.referralAttribution.groupBy({
    by: ["referrerId"],
    _count: { id: true },
    orderBy: { _count: { id: "desc" } },
    take: capped * 5,
  });

  if (grouped.length === 0) {
    return [];
  }

  const referrerIds = grouped.map((g) => g.referrerId);

  const [users, statusCounts, earnings] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: referrerIds } },
      select: { id: true, email: true, name: true },
    }),
    prisma.referralAttribution.groupBy({
      by: ["referrerId", "status"],
      _count: { id: true },
      where: { referrerId: { in: referrerIds } },
    }),
    prisma.referralCommission.groupBy({
      by: ["referrerId"],
      _sum: { amountCents: true },
      where: {
        referrerId: { in: referrerIds },
        status: { in: ["APPROVED", "PAID"] },
      },
    }),
  ]);

  const userById = new Map(users.map((u) => [u.id, u]));

  const statsByReferrer = new Map<
    string,
    { clicks: number; signups: number; conversions: number }
  >();

  for (const id of referrerIds) {
    statsByReferrer.set(id, { clicks: 0, signups: 0, conversions: 0 });
  }

  for (const row of statusCounts) {
    const stats = statsByReferrer.get(row.referrerId);
    if (!stats) continue;
    stats.clicks += row._count.id;
    if (SIGNUP_STATUSES.includes(row.status)) {
      stats.signups += row._count.id;
    }
    if (row.status === "CONVERTED") {
      stats.conversions += row._count.id;
    }
  }

  const earningsByReferrer = new Map(
    earnings.map((e) => [e.referrerId, e._sum.amountCents ?? 0]),
  );

  return referrerIds
    .map((referrerId) => {
      const user = userById.get(referrerId);
      const stats = statsByReferrer.get(referrerId) ?? {
        clicks: 0,
        signups: 0,
        conversions: 0,
      };
      return {
        referrerId,
        referrerEmail: user?.email ?? referrerId,
        referrerName: user?.name ?? null,
        clicks: stats.clicks,
        signups: stats.signups,
        conversions: stats.conversions,
        earningsCents: earningsByReferrer.get(referrerId) ?? 0,
      };
    })
    .sort((a, b) => {
      if (b.conversions !== a.conversions) {
        return b.conversions - a.conversions;
      }
      if (b.signups !== a.signups) {
        return b.signups - a.signups;
      }
      return b.clicks - a.clicks;
    })
    .slice(0, capped);
}

export async function invalidateReferralAttribution(
  attributionId: string,
  reason: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const attribution = await prisma.referralAttribution.findUnique({
    where: { id: attributionId },
    include: { commissions: { select: { status: true } } },
  });

  if (!attribution) {
    return { ok: false, error: "Attribution not found" };
  }

  if (attribution.status === "INVALID") {
    return { ok: false, error: "Attribution is already invalid" };
  }

  const hasPaidCommission = attribution.commissions.some(
    (c) => c.status === "PAID",
  );
  if (hasPaidCommission) {
    return {
      ok: false,
      error: "Cannot invalidate — commission has already been paid out",
    };
  }

  await prisma.$transaction(async (tx) => {
    await tx.referralAttribution.update({
      where: { id: attributionId },
      data: {
        status: "INVALID",
        invalidReason: reason.trim(),
      },
    });

    await tx.referralCommission.updateMany({
      where: {
        attributionId,
        status: { in: ["PENDING", "APPROVED"] },
      },
      data: { status: "REVERSED" },
    });
  });

  return { ok: true };
}
