/**
 * Payday-morning view refresh — re-syncs creator analytics for every brand
 * whose pay cycle pays TODAY, so payouts close on fresh numbers rather than the
 * last cached sync.
 *
 * "Pays today" = an OPEN pay cycle whose periodEnd lands on today's UTC day
 * (periodEnd is the cycle's pay-date boundary). This is TARGETED — only brands
 * with a cycle due today, only their roster — a deliberate, cost-bounded
 * exception to the global daily auto-view-sync being off. The cap inside
 * syncBrandRoster bounds the fan-out per brand.
 */
import { prisma } from "@/lib/prisma";
import { utcDayStart } from "@/lib/pay-cycle-dates";
import { syncBrandRoster } from "@/lib/brand-roster-sync";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PaydayRefreshResult {
  paydayCycles: number;
  brandsRefreshed: number;
  accountsSynced: number;
  errors: string[];
}

/**
 * Refresh the roster of every brand with an OPEN cycle whose periodEnd is today
 * (UTC). Dedupes brands (a brand can have multiple cycles). Never throws — a
 * per-brand failure is collected and the sweep continues.
 */
export async function refreshTodaysPaydayRosters(
  now: Date,
): Promise<PaydayRefreshResult> {
  const todayStart = utcDayStart(now);
  const tomorrowStart = new Date(todayStart.getTime() + DAY_MS);

  const cycles = await prisma.payCycle.findMany({
    where: {
      status: "OPEN",
      periodEnd: { gte: todayStart, lt: tomorrowStart },
    },
    select: { brandId: true },
  });

  const brandIds = [
    ...new Set(
      cycles
        .map((c) => c.brandId)
        .filter((b): b is string => typeof b === "string" && b.length > 0),
    ),
  ];

  let accountsSynced = 0;
  const errors: string[] = [];

  for (const brandId of brandIds) {
    try {
      const res = await syncBrandRoster(brandId);
      accountsSynced += res.accountsSynced;
      for (const e of res.syncErrors) errors.push(`${brandId}: ${e}`);
    } catch (err) {
      errors.push(
        `${brandId}: ${err instanceof Error ? err.message : "sync failed"}`,
      );
    }
  }

  return {
    paydayCycles: cycles.length,
    brandsRefreshed: brandIds.length,
    accountsSynced,
    errors,
  };
}
