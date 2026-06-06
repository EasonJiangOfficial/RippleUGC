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
          // PlatformPost.viewCount is the source of truth for paid views —
          // it is what /api/finances reads and what the PFM (Performance &
          // Finance) sync keeps fresh. PostTarget.viewCount is only used as a
          // legacy fallback for targets that never minted a PlatformPost row.
          viewCount: true,
          // postedAt lets us pick the bonus-tier table DETERMINISTICALLY (the
          // chronologically-latest video's snapshot = the latest deal) instead
          // of relying on the unordered Map iteration order, which made the
          // bonus non-deterministic when tiers changed mid-cycle.
          postedAt: true,
          // excludeFromEarnings mirrors /api/finances: an excluded video earns
          // $0 and its views must NOT count toward the creator's bonus aggregate.
          excludeFromEarnings: true,
          paymentPerVideoSnapshot: true,
          basePayMinViewsSnapshot: true,
          viewBonusesSnapshot: true,
          viewBonusModeSnapshot: true,
          manualEarningsOverride: true,
          // The cross-platform matcher links the same video's platform posts
          // under one unifiedVideoId. We group by it below so a video posted
          // to IG + TikTok + YouTube is paid ONCE, on its best platform.
          unifiedVideoLink: { select: { unifiedVideoId: true } },
        },
      });

  const platformPostMap = new Map<string, (typeof platformPostRows)[number]>();
  for (const row of platformPostRows) {
    platformPostMap.set(`${row.connectedAccountId}:${row.platformPostId}`, row);
  }

  /**
   * Resolve the pay rate for a SINGLE platform-post row from its snapshot,
   * falling back to the campaign's current rate when the row has no snapshot
   * (legacy posts pre-Apr 2026) or the row is missing. Each row keeps the rate
   * active when it synced, so a mid-cycle rate change applies only to posts
   * after it.
   */
  type PlatformPostRow = (typeof platformPostRows)[number];
  function resolveRowRate(row: PlatformPostRow | undefined): {
    paymentPerVideo: number;
    basePayMinViews: number;
    viewBonuses: ViewBonus[];
    viewBonusMode: string;
  } {
    if (row) {
      const bonuses = (row.viewBonusesSnapshot as ViewBonus[] | null) ?? null;
      const hasSnapshot =
        row.paymentPerVideoSnapshot !== null ||
        (bonuses !== null && bonuses.length > 0);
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

  // Group every published platform row into VIDEO groups, keyed by the
  // cross-platform matcher's unifiedVideoId (so the SAME video on IG + TikTok
  // + YouTube is ONE video), falling back to the scheduled-post id for rows
  // not yet matched. Each group is paid ONCE, on its best (most-viewed)
  // platform. Previously the loop counted each ScheduledPost as a separate
  // video and summed cross-platform views, so a matched cross-platform video
  // paid base pay TWICE and tier-matched on inflated 2x views — the
  // double-payment bug.
  interface VideoRow {
    viewCount: number;
    rate: ReturnType<typeof resolveRowRate>;
    override: Prisma.Decimal | null;
    // True when the linked PlatformPost is flagged excludeFromEarnings — the
    // whole video group is then skipped (no base pay, no override, no views in
    // the bonus aggregate), matching /api/finances which reports it as $0.
    excluded: boolean;
    // Posting time of the linked PlatformPost (null for legacy targets without
    // a snapshot). Used only to pick the cycle's bonus-tier table from the
    // chronologically-latest video — the "latest deal" — deterministically.
    postedAt: Date | null;
  }
  const creatorVideoGroups = new Map<string, Map<string, VideoRow[]>>();
  for (const post of posts) {
    // A ScheduledPost is ONE video; its targets are that video on different
    // platforms, which the matcher links under a single unifiedVideoId (a post
    // never spans two unified videos). Take the first non-null one. A target
    // with no platformPostId (failed publish) contributes 0 views but stays in
    // the post's group, so it never spawns a phantom extra video.
    let unifiedVideoId: string | null = null;
    const postRows: VideoRow[] = [];
    for (const target of post.targets) {
      const row =
        target.platformPostId !== null
          ? platformPostMap.get(
              `${target.connectedAccountId}:${target.platformPostId}`,
            )
          : undefined;
      if (!unifiedVideoId && row?.unifiedVideoLink?.unifiedVideoId) {
        unifiedVideoId = row.unifiedVideoLink.unifiedVideoId;
      }
      postRows.push({
        // Source of truth: PlatformPost.viewCount (kept fresh by the PFM sync
        // and the value /api/finances pays on). It is a non-null `@default(0)`
        // column in prod, so a linked row always carries a number. Fall back to
        // the legacy PostTarget.viewCount only when there is no linked
        // PlatformPost row (or, defensively, when the row carries no count).
        viewCount: row?.viewCount ?? target.viewCount ?? 0,
        rate: resolveRowRate(row),
        override: row?.manualEarningsOverride ?? null,
        excluded: row?.excludeFromEarnings ?? false,
        postedAt: row?.postedAt ?? null,
      });
    }
    // Posts sharing a unifiedVideoId (the same video cross-posted as separate
    // IG/TikTok posts, then matched) collapse into one group; unmatched posts
    // stand alone under their own id.
    const groupKey = unifiedVideoId ? `u:${unifiedVideoId}` : `s:${post.id}`;
    const byKey =
      creatorVideoGroups.get(post.userId) ?? new Map<string, VideoRow[]>();
    const rows = byKey.get(groupKey) ?? [];
    rows.push(...postRows);
    byKey.set(groupKey, rows);
    creatorVideoGroups.set(post.userId, byKey);
  }

  // Delete stale PayCycleEntry rows (architecture P0-3 / P1-9): a creator whose
  // posts all left the period since the last calc won't be in the recomputed
  // set; without this their old entry survives and closePayCycle still pays it.
  const activeCreatorIds = Array.from(creatorVideoGroups.keys());
  await prisma.payCycleEntry.deleteMany({
    where: {
      payCycleId,
      creatorId: { notIn: activeCreatorIds.length > 0 ? activeCreatorIds : ["__none__"] },
    },
  });

  for (const [creatorId, groups] of creatorVideoGroups) {
    let videoCount = 0;
    let qualifiedVideoCount = 0;
    let totalViews = 0;
    // Money accumulators are Prisma.Decimal — exact, no float drift (audit
    // P1-8). overrideSum sums manual per-video overrides; basePaySum sums
    // per-video base pay (each video at its best platform's snapshot rate).
    let overrideSum = new Prisma.Decimal(0);
    let basePaySum = new Prisma.Decimal(0);
    // The cycle's bonus tier table is snapshotted DETERMINISTICALLY from the
    // chronologically-latest video's rate (the "latest deal"). Previously this
    // was last-write-wins over the Map's insertion order, which is the DB-
    // arbitrary order of the unordered scheduledPost.findMany — so a brand
    // editing tiers mid-cycle could make two recomputes of identical data pay
    // different bonuses. We track the latest-postedAt non-excluded group here.
    let bonusTiers: ViewBonus[] = [];
    let bonusMode = "REPLACE";
    let bonusTierAt: Date | null = null;
    let bonusTierSeen = false;

    for (const [, rows] of groups) {
      // The platform with the MOST views drives this video's pay structure
      // (base-pay qualification, tier table, and the views it contributes to
      // the creator's aggregate) — never the sum across platforms.
      const best = rows.reduce((a, b) => (b.viewCount > a.viewCount ? b : a));
      const bestViews = best.viewCount;

      // A video the creator excluded from earnings is paid $0 and its views do
      // NOT count toward the bonus aggregate — mirroring /api/finances, which
      // zeroes totalEarned for excluded videos. We treat the group as excluded
      // when ANY of its platform rows is flagged (same as finances'
      // `posts.some(p => p.excludeFromEarnings)`). Skip it entirely: no
      // videoCount, no views, no override pay, no base pay, no tier-table vote.
      if (rows.some((r) => r.excluded)) {
        continue;
      }

      videoCount += 1;
      totalViews += bestViews;

      // Vote this group's snapshot into the cycle's bonus-tier table only if it
      // is the chronologically-latest one seen so far. Rows with a null
      // postedAt (legacy, no snapshot) only win when nothing dated has been
      // seen yet, so any dated deal deterministically beats them.
      const at = best.postedAt;
      const isLater =
        !bonusTierSeen ||
        (at !== null && (bonusTierAt === null || at.getTime() > bonusTierAt.getTime()));
      if (isLater) {
        bonusTiers = best.rate.viewBonuses;
        bonusMode = best.rate.viewBonusMode;
        bonusTierAt = at;
        bonusTierSeen = true;
      }

      // A manual override on ANY of the video's platform rows sets its pay.
      const override = rows.find((r) => r.override !== null)?.override ?? null;
      if (override !== null) {
        overrideSum = overrideSum.plus(override);
        continue;
      }

      if (bestViews >= best.rate.basePayMinViews) {
        qualifiedVideoCount += 1;
        basePaySum = basePaySum.plus(best.rate.paymentPerVideo);
      }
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

/**
 * Add exactly one calendar month to `from`, entirely in UTC, with end-of-month
 * clamping. The previous implementation used the LOCAL-time `Date(y, m, d)`
 * constructor with LOCAL getters, which (1) shifted the cycle boundary by the
 * server's TZ offset away from the UTC `publishedAt` comparison in
 * `calculatePayCycleEntries`, and (2) overflowed on long months — e.g. Jan 31
 * + 1 month rolled forward to Mar 3, skipping February entirely.
 *
 * Using `Date.UTC` keeps the boundary UTC-derived (matching `periodStart` and
 * the `addWeeks` used by WEEKLY/BIWEEKLY), and clamping the day to the target
 * month's length maps Jan 31 → Feb 28/29 instead of overflowing. The original
 * time-of-day (hours/min/sec/ms) is preserved so the exclusive-upper-bound
 * boundary contract is unchanged.
 */
function addUtcMonth(from: Date): Date {
  const year = from.getUTCFullYear();
  const month = from.getUTCMonth();
  const day = from.getUTCDate();

  const targetYear = month === 11 ? year + 1 : year;
  const targetMonth = (month + 1) % 12;

  // Day 0 of (targetMonth + 1) is the last day of targetMonth — its UTC date
  // gives the number of days in the target month, so we never overflow.
  const daysInTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, daysInTargetMonth);

  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      clampedDay,
      from.getUTCHours(),
      from.getUTCMinutes(),
      from.getUTCSeconds(),
      from.getUTCMilliseconds(),
    ),
  );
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
        periodEnd = addUtcMonth(periodStart);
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
