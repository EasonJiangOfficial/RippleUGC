import { prisma } from "@/lib/prisma";
import type { PayCycle } from "@prisma/client";
import { addWeeks } from "date-fns";

interface ViewBonus {
  views: number;
  bonus: number;
}

export async function createPayCycle(params: {
  campaignId: string;
  brandId: string;
  frequency: "WEEKLY" | "BIWEEKLY" | "MONTHLY";
  periodStart: Date;
  periodEnd: Date;
}): Promise<PayCycle> {
  return prisma.payCycle.create({
    data: {
      campaignId: params.campaignId,
      brandId: params.brandId,
      frequency: params.frequency,
      periodStart: params.periodStart,
      periodEnd: params.periodEnd,
      status: "OPEN",
    },
  });
}

export async function calculatePayCycleEntries(payCycleId: string): Promise<void> {
  const payCycle = await prisma.payCycle.findUnique({
    where: { id: payCycleId },
    include: {
      campaign: {
        select: {
          paymentPerVideo: true,
          basePayMinViews: true,
          viewBonuses: true,
          viewBonusMode: true,
        },
      },
    },
  });

  if (!payCycle) throw new Error("Pay cycle not found");

  const { campaign } = payCycle;
  const paymentPerVideo = campaign.paymentPerVideo ?? 0;
  const basePayMinViews = campaign.basePayMinViews;
  const viewBonuses = (campaign.viewBonuses as ViewBonus[] | null) ?? [];
  const viewBonusMode = campaign.viewBonusMode;

  const posts = await prisma.scheduledPost.findMany({
    where: {
      campaignId: payCycle.campaignId,
      status: "PUBLISHED",
      targets: {
        some: {
          // Upper bound is EXCLUSIVE (lt) to prevent a post published at
          // exactly `periodEnd` from being counted in both this cycle and
          // the next one (which has `periodStart = previousCycle.periodEnd`).
          publishedAt: {
            gte: payCycle.periodStart,
            lt: payCycle.periodEnd,
          },
        },
      },
    },
    include: {
      targets: {
        select: { viewCount: true },
      },
    },
  });

  const creatorMap = new Map<
    string,
    { videoCount: number; qualifiedVideoCount: number; totalViews: number }
  >();

  for (const post of posts) {
    const postViews = post.targets.reduce(
      (sum, t) => sum + (t.viewCount ?? 0),
      0
    );

    const existing = creatorMap.get(post.userId) ?? {
      videoCount: 0,
      qualifiedVideoCount: 0,
      totalViews: 0,
    };

    const qualifies = postViews >= basePayMinViews;

    creatorMap.set(post.userId, {
      videoCount: existing.videoCount + 1,
      qualifiedVideoCount: existing.qualifiedVideoCount + (qualifies ? 1 : 0),
      totalViews: existing.totalViews + postViews,
    });
  }

  let totalAmount = 0;

  for (const [creatorId, stats] of creatorMap) {
    const basePay = paymentPerVideo * stats.qualifiedVideoCount;

    let bonusPay = 0;
    const sortedBonuses = [...viewBonuses].sort((a, b) => b.views - a.views);
    for (const tier of sortedBonuses) {
      if (stats.totalViews >= tier.views) {
        bonusPay = tier.bonus;
        break;
      }
    }

    let totalPay: number;
    if (viewBonusMode === "REPLACE") {
      totalPay = Math.max(basePay, bonusPay);
    } else {
      totalPay = basePay + bonusPay;
    }

    totalAmount += totalPay;

    await prisma.payCycleEntry.upsert({
      where: { payCycleId_creatorId: { payCycleId, creatorId } },
      update: {
        videoCount: stats.videoCount,
        totalViews: stats.totalViews,
        basePay,
        bonusPay,
        totalPay,
      },
      create: {
        payCycleId,
        creatorId,
        videoCount: stats.videoCount,
        totalViews: stats.totalViews,
        basePay,
        bonusPay,
        totalPay,
      },
    });
  }

  await prisma.payCycle.update({
    where: { id: payCycleId },
    data: { totalAmount },
  });
}

export async function closePayCycle(payCycleId: string): Promise<PayCycle> {
  const payCycle = await prisma.payCycle.findUnique({
    where: { id: payCycleId },
  });

  if (!payCycle) throw new Error("Pay cycle not found");
  if (payCycle.status !== "OPEN") throw new Error("Pay cycle is not open");

  await calculatePayCycleEntries(payCycleId);

  // Materialise Payment records for each entry so the brand can trigger
  // payouts from the Payments tab. Pull the creator's saved method when
  // available; fall back to PAYPAL so the record still exists — the Pay
  // Now UI will flag missing info at payout time.
  const entries = await prisma.payCycleEntry.findMany({
    where: { payCycleId },
    select: { creatorId: true, totalPay: true },
  });

  for (const entry of entries) {
    if (entry.totalPay <= 0) continue;

    const info = await prisma.creatorPayoutInfo.findUnique({
      where: {
        creatorId_brandId: {
          creatorId: entry.creatorId,
          brandId: payCycle.brandId,
        },
      },
      select: { method: true },
    });
    const method = info?.method ?? "PAYPAL";

    // Idempotent on re-close: only create when no PENDING/APPROVED payment
    // already exists for this creator + campaign in this cycle's window.
    const existing = await prisma.payment.findFirst({
      where: {
        brandId: payCycle.brandId,
        creatorId: entry.creatorId,
        campaignId: payCycle.campaignId,
        amount: entry.totalPay,
        status: { in: ["PENDING", "APPROVED"] },
        createdAt: { gte: payCycle.periodStart },
      },
      select: { id: true },
    });
    if (existing) continue;

    await prisma.payment.create({
      data: {
        brandId: payCycle.brandId,
        creatorId: entry.creatorId,
        campaignId: payCycle.campaignId,
        amount: entry.totalPay,
        currency: "USD",
        method,
        status: "PENDING",
      },
    });
  }

  return prisma.payCycle.update({
    where: { id: payCycleId },
    data: { status: "CLOSED", closedAt: new Date() },
    include: { entries: { include: { creator: { select: { name: true, image: true } } } } },
  });
}

export async function autoCreatePayCycles(): Promise<void> {
  const campaigns = await prisma.campaign.findMany({
    where: {
      payCycleFrequency: { not: null },
      brandId: { not: null },
    },
    select: {
      id: true,
      brandId: true,
      payCycleFrequency: true,
      payCycles: {
        orderBy: { periodEnd: "desc" },
        take: 1,
        select: { periodEnd: true },
      },
    },
  });

  const now = new Date();

  for (const campaign of campaigns) {
    if (!campaign.brandId || !campaign.payCycleFrequency) continue;

    const lastEnd = campaign.payCycles[0]?.periodEnd;
    if (lastEnd && lastEnd > now) continue;

    // Next cycle starts exactly at the previous cycle's periodEnd. Because
    // calculatePayCycleEntries uses `lt: periodEnd` (exclusive upper bound),
    // the boundary millisecond belongs only to the NEW cycle — no overlap
    // and no gap.
    const periodStart = lastEnd ?? now;
    let periodEnd: Date;

    switch (campaign.payCycleFrequency) {
      case "WEEKLY":
        periodEnd = addWeeks(periodStart, 1);
        break;
      case "BIWEEKLY":
        periodEnd = addWeeks(periodStart, 2);
        break;
      case "MONTHLY":
        periodEnd = new Date(
          periodStart.getFullYear(),
          periodStart.getMonth() + 1,
          periodStart.getDate()
        );
        break;
      default:
        continue;
    }

    await createPayCycle({
      campaignId: campaign.id,
      brandId: campaign.brandId,
      frequency: campaign.payCycleFrequency as "WEEKLY" | "BIWEEKLY" | "MONTHLY",
      periodStart,
      periodEnd,
    });
  }
}
