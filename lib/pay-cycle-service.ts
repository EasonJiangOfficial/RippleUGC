import { prisma } from "@/lib/prisma";
import { Prisma, type PayCycle } from "@prisma/client";
import { addWeeks } from "date-fns";
import { toNum } from "@/lib/money";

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

  // Campaign is used as a FALLBACK only — for legacy ScheduledPosts whose
  // PostTargets have no linked PlatformPost (and thus no snapshot). Each
  // post / target normally carries its own snapshot from sync time.
  const { campaign } = payCycle;
  // campaign.paymentPerVideo is a Decimal column — collapse to a plain number
  // for the per-video rate (a single rate; accumulation below uses Decimal).
  const fallbackPaymentPerVideo = toNum(campaign.paymentPerVideo);
  const fallbackBasePayMinViews = campaign.basePayMinViews;
  const fallbackViewBonuses = (campaign.viewBonuses as ViewBonus[] | null) ?? [];
  const fallbackViewBonusMode = campaign.viewBonusMode;

  const posts = await prisma.scheduledPost.findMany({
    where: {
      campaignId: payCycle.campaignId,
      // PARTIALLY_PUBLISHED posts (added 2026-05-21) have live targets that
      // earned views — they MUST be paid. Excluding them would underpay the
      // creator for already-live content. Per-target earnings are filtered
      // below by `publishedAt` so failed targets in a partial post still
      // contribute zero (no platformPostId / no viewCount).
      status: { in: ["PUBLISHED", "PARTIALLY_PUBLISHED"] },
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
        select: {
          viewCount: true,
          platformPostId: true,
          connectedAccountId: true,
        },
      },
    },
  });

  // Pull all linked PlatformPost rows (with their snapshots) in ONE query so
  // we can read the per-post pay rate without an N+1.
  const platformPostKeys = posts
    .flatMap((p) => p.targets)
    .filter((t) => t.platformPostId !== null)
    .map((t) => ({
      connectedAccountId: t.connectedAccountId,
      platformPostId: t.platformPostId as string,
    }));

  const platformPostRows = platformPostKeys.length === 0
    ? []
    : await prisma.platformPost.findMany({
        where: {
          OR: platformPostKeys.map((k) => ({
            connectedAccountId: k.connectedAccountId,
            platformPostId: k.platformPostId,
          })),
        },
        select: {
          connectedAccountId: true,
          platformPostId: true,
          paymentPerVideoSnapshot: true,
          basePayMinViewsSnapshot: true,
          viewBonusesSnapshot: true,
          viewBonusModeSnapshot: true,
          manualEarningsOverride: true,
        },
      });

  const platformPostMap = new Map<string, (typeof platformPostRows)[number]>();
  for (const row of platformPostRows) {
    platformPostMap.set(`${row.connectedAccountId}:${row.platformPostId}`, row);
  }

  /**
   * Pick the rate to apply for ONE post. We use the snapshot from any of
   * the post's PlatformPost rows (first one with a non-null snapshot wins),
   * and fall back to the campaign's current rate only when no snapshot
   * exists (legacy posts pre-Apr 2026).
   *
   * Each post gets its own rate — when a brand changes their pay rate
   * mid-cycle, posts before the change keep the old rate and posts after
   * the change get the new rate.
   */
  function resolvePostRate(post: typeof posts[number]): {
    paymentPerVideo: number;
    basePayMinViews: number;
    viewBonuses: ViewBonus[];
    viewBonusMode: string;
  } {
    for (const target of post.targets) {
      if (target.platformPostId === null) continue;
      const row = platformPostMap.get(`${target.connectedAccountId}:${target.platformPostId}`);
      if (!row) continue;
      const bonuses = (row.viewBonusesSnapshot as ViewBonus[] | null) ?? null;
      const hasSnapshot = row.paymentPerVideoSnapshot !== null
        || (bonuses !== null && bonuses.length > 0);
      if (hasSnapshot) {
        return {
          // Decimal snapshot column → plain number for this single rate.
          paymentPerVideo: toNum(row.paymentPerVideoSnapshot),
          basePayMinViews: row.basePayMinViewsSnapshot,
          viewBonuses: bonuses ?? [],
          viewBonusMode: row.viewBonusModeSnapshot,
        };
      }
    }
    return {
      paymentPerVideo: fallbackPaymentPerVideo,
      basePayMinViews: fallbackBasePayMinViews,
      viewBonuses: fallbackViewBonuses,
      viewBonusMode: fallbackViewBonusMode,
    };
  }

  /**
   * Compute the manual-override total for a single post (or null if the
   * post has no override). When a post has any override set on any of its
   * platform-post rows, we use that value as the total pay for the post —
   * bypassing base + bonus calc. Returns a Prisma.Decimal — manualEarnings-
   * Override is a Decimal money column (audit P1-8).
   */
  function pickPostOverride(post: typeof posts[number]): Prisma.Decimal | null {
    for (const target of post.targets) {
      if (target.platformPostId === null) continue;
      const row = platformPostMap.get(`${target.connectedAccountId}:${target.platformPostId}`);
      if (row && row.manualEarningsOverride !== null && row.manualEarningsOverride !== undefined) {
        return row.manualEarningsOverride;
      }
    }
    return null;
  }

  // Group posts by creator so we can pick a rate per creator and aggregate
  // views — preserving the original tier-on-aggregate-views behaviour.
  const postsByCreator = new Map<string, typeof posts>();
  for (const post of posts) {
    const existing = postsByCreator.get(post.userId) ?? [];
    existing.push(post);
    postsByCreator.set(post.userId, existing);
  }

  // Delete stale PayCycleEntry rows (architecture P0-3 / P1-9): if a post was
  // unpublished or moved out of the period since the last calculation, its
  // creator may no longer be in `postsByCreator`. Without this, the old entry
  // survives and closePayCycle still materialises a Payment for it. Keep only
  // entries for creators in the freshly-recomputed set.
  const activeCreatorIds = Array.from(postsByCreator.keys());
  await prisma.payCycleEntry.deleteMany({
    where: {
      payCycleId,
      creatorId: { notIn: activeCreatorIds.length > 0 ? activeCreatorIds : ["__none__"] },
    },
  });

  for (const [creatorId, creatorPosts] of postsByCreator) {
    let videoCount = 0;
    let qualifiedVideoCount = 0;
    let totalViews = 0;
    // Money accumulators are Prisma.Decimal — exact, no float drift (audit
    // P1-8). overrideSum is the sum of manual per-post overrides; basePaySum
    // is accumulated per-post base pay (each post at its own snapshot rate).
    let overrideSum = new Prisma.Decimal(0);
    let basePaySum = new Prisma.Decimal(0);
    // Track the highest-rate viewBonuses seen for the cycle's bonus tier — bonus
    // is computed once per creator on aggregated views, but the tier table
    // comes from the most recent post's snapshot to reflect the latest deal.
    let bonusTiers: ViewBonus[] = [];
    let bonusMode = "REPLACE";

    for (const post of creatorPosts) {
      const postViews = post.targets.reduce(
        (sum, t) => sum + (t.viewCount ?? 0),
        0,
      );
      videoCount += 1;
      totalViews += postViews;

      const override = pickPostOverride(post);
      if (override !== null) {
        overrideSum = overrideSum.plus(override);
        continue;
      }

      // Per-post rate: locks each video to whatever rate was active when it
      // was synced. Posts before a rate change use the old rate.
      const postRate = resolvePostRate(post);
      if (postViews >= postRate.basePayMinViews) {
        qualifiedVideoCount += 1;
        basePaySum = basePaySum.plus(postRate.paymentPerVideo);
      }
      // Use the most recent post's bonus table for the cycle's bonus tier
      // (creators are typically on a single bonus structure at any moment).
      bonusTiers = postRate.viewBonuses;
      bonusMode = postRate.viewBonusMode;
    }

    // Bonus tier matches on aggregated views. Override posts still contribute
    // views to the aggregate but their pay is the override (no double counting).
    let calcBonusPay = new Prisma.Decimal(0);
    const sortedBonuses = [...bonusTiers].sort((a, b) => b.views - a.views);
    for (const tier of sortedBonuses) {
      if (totalViews >= tier.views) {
        calcBonusPay = new Prisma.Decimal(tier.bonus);
        break;
      }
    }

    let calcTotalPay: Prisma.Decimal;
    if (bonusMode === "REPLACE") {
      calcTotalPay = Prisma.Decimal.max(basePaySum, calcBonusPay);
    } else {
      calcTotalPay = basePaySum.plus(calcBonusPay);
    }

    const basePay = basePaySum.plus(overrideSum);
    const bonusPay = calcBonusPay;
    const totalPay = calcTotalPay.plus(overrideSum);

    await prisma.payCycleEntry.upsert({
      where: { payCycleId_creatorId: { payCycleId, creatorId } },
      update: {
        videoCount,
        totalViews,
        basePay,
        bonusPay,
        totalPay,
      },
      create: {
        payCycleId,
        creatorId,
        videoCount,
        totalViews,
        basePay,
        bonusPay,
        totalPay,
      },
    });
  }

  // Recompute totalAmount from the PERSISTED entry set (architecture P1-9),
  // not the in-memory `totalAmount` accumulator. After the stale-row deletion
  // above, the persisted set is the source of truth — the brand-facing
  // payCycle.totalAmount must equal the sum of what closePayCycle will pay.
  const persisted = await prisma.payCycleEntry.aggregate({
    where: { payCycleId },
    _sum: { totalPay: true },
  });
  await prisma.payCycle.update({
    where: { id: payCycleId },
    data: { totalAmount: persisted._sum.totalPay ?? 0 },
  });
}

type ClosedPayCycle = Prisma.PayCycleGetPayload<{
  include: {
    entries: { include: { creator: { select: { name: true; image: true } } } };
  };
}>;

export async function closePayCycle(
  payCycleId: string,
): Promise<ClosedPayCycle> {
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
    // entry.totalPay is a Prisma.Decimal — use Decimal comparison, not `<=`.
    if (entry.totalPay.lte(0)) continue;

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

    // Idempotent on re-close: gate on (payCycleId, creatorId). If a Payment
    // already exists for this cycle, update its amount (which may have shifted
    // because of override edits since the last close) instead of creating a
    // duplicate. Matching on `amount` was unsafe — override edits change the
    // total and would have produced a second Payment row.
    const existing = await prisma.payment.findFirst({
      where: {
        payCycleId,
        creatorId: entry.creatorId,
        status: { in: ["PENDING", "APPROVED"] },
      },
      select: { id: true, amount: true },
    });
    if (existing) {
      // Both amounts are Prisma.Decimal — `.equals()` is an exact value
      // compare. The old `!==` was a reference compare on Float values and
      // could spuriously fire / miss (audit P1-8).
      if (!existing.amount.equals(entry.totalPay)) {
        await prisma.payment.update({
          where: { id: existing.id },
          data: { amount: entry.totalPay },
        });
      }
      continue;
    }

    try {
      await prisma.payment.create({
        data: {
          brandId: payCycle.brandId,
          creatorId: entry.creatorId,
          campaignId: payCycle.campaignId,
          payCycleId,
          amount: entry.totalPay,
          currency: "USD",
          method,
          status: "PENDING",
        },
      });
    } catch (err) {
      // P2002 = a concurrent close (or retry) already inserted the Payment
      // for this (payCycleId, creatorId). The partial unique index added in
      // migration 20260521_pay_cycle_money_safety makes this race a no-op
      // instead of a duplicate-money bug (architecture P0-3). Re-read and
      // reconcile the amount if it drifted, then move on.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        const dup = await prisma.payment.findFirst({
          where: { payCycleId, creatorId: entry.creatorId },
          select: { id: true, amount: true, status: true },
        });
        if (
          dup &&
          !dup.amount.equals(entry.totalPay) &&
          (dup.status === "PENDING" || dup.status === "APPROVED")
        ) {
          await prisma.payment.update({
            where: { id: dup.id },
            data: { amount: entry.totalPay },
          });
        }
        continue;
      }
      throw err;
    }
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

    try {
      await createPayCycle({
        campaignId: campaign.id,
        brandId: campaign.brandId,
        frequency: campaign.payCycleFrequency as "WEEKLY" | "BIWEEKLY" | "MONTHLY",
        periodStart,
        periodEnd,
      });
    } catch (err) {
      // P2002 on the (campaignId, periodStart) unique index added in
      // 20260521_pay_cycle_money_safety — another scheduler run (or the
      // multi-instance cron) already created this cycle (architecture
      // P1-10). Skip silently; the cycle exists, which is the goal.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        continue;
      }
      throw err;
    }
  }
}
