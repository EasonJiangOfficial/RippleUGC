/**
 * SERVER-ONLY brand monthly-paid aggregation — resolves this brand's accrued
 * spend (paid) per CALENDAR MONTH from Prisma, so the cost-per-download metric's
 * numerator covers the SAME calendar months as its downloads denominator.
 *
 * Brand-scoped end-to-end: every campaign + post query is filtered to the
 * brand's OWN paying campaigns (`Campaign.brandId === brandId`, posts via
 * `connectedAccount.campaign.brandId`). A creator shared with another brand only
 * ever contributes THIS brand's spend — never another brand's pay.
 *
 * The pay basis MIRRORS the earnings trend / hero / members table (current
 * campaign rate, override-first, one pay per de-duped UnifiedVideo on its
 * best-views post, earnings-excluded posts pay $0) — the de-dup + attribution
 * live in the pure `paidByMonth` helper; this module only sources the rows.
 *
 * Imports prisma, so it is NEVER pulled into a client bundle (the pure period
 * math + types live in `lib/brand/monthly-paid.ts`).
 */
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import {
  paidByMonth as paidByMonthPure,
  type PaidByMonth,
  type PaidCampaignConfig,
  type PaidPostRow,
} from "@/lib/brand/monthly-paid";
import type { MonthKey } from "@/lib/brand/monthly-downloads";

/** Parse a JSON view-bonus config into a typed tier list (defensive). */
function parseViewBonuses(raw: unknown): { views: number; bonus: number }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (t): t is { views: number; bonus: number } =>
        !!t &&
        typeof (t as { views?: unknown }).views === "number" &&
        typeof (t as { bonus?: unknown }).bonus === "number",
    )
    .map((t) => ({ views: t.views, bonus: t.bonus }));
}

/**
 * The earliest UTC instant covered by a month set — the first day of the
 * oldest `{year, month}`. Used to lower-bound the post query so only posts that
 * could fall in the requested months are fetched.
 */
function startOfOldestMonth(months: readonly MonthKey[]): Date {
  let oldest = months[0];
  for (const m of months) {
    if (m.year < oldest.year || (m.year === oldest.year && m.month < oldest.month)) {
      oldest = m;
    }
  }
  // month is 1–12; Date.UTC month arg is 0-based.
  return new Date(Date.UTC(oldest.year, oldest.month - 1, 1, 0, 0, 0, 0));
}

/**
 * Sum this brand's accrued paid PER CALENDAR MONTH for the given month set,
 * brand-scoped. Returns one {@link PaidByMonth} per month that has paid; the
 * caller (the monthly-downloads route → cost-per-download tile) sums the months
 * the active window covers via `sumPaidForMonths`.
 *
 * @param brandId  the brand `User` id — scopes campaigns + posts to this brand.
 * @param months   the calendar months to bound the query (typically the union of
 *                 30d + 90d windows); empty → `[]` (no work).
 */
export async function aggregatePaidByMonth(
  brandId: string,
  months: readonly MonthKey[],
): Promise<PaidByMonth[]> {
  if (months.length === 0) return [];

  // CURRENT campaign config per connected account — only THIS brand's paying
  // campaigns (brand-scope). Posts on accounts outside these campaigns earn $0.
  const campaigns = await prisma.campaign.findMany({
    where: {
      brandId,
      paymentPerVideo: { not: null },
    },
    select: {
      paymentPerVideo: true,
      basePayMinViews: true,
      viewBonuses: true,
      viewBonusMode: true,
      connectedAccounts: { select: { id: true } },
    },
  });

  const accountToCampaign = new Map<string, PaidCampaignConfig>();
  for (const c of campaigns) {
    const config: PaidCampaignConfig = {
      paymentPerVideo: toNum(c.paymentPerVideo),
      basePayMinViews: c.basePayMinViews,
      viewBonuses: parseViewBonuses(c.viewBonuses),
      viewBonusMode: c.viewBonusMode,
    };
    for (const acc of c.connectedAccounts ?? []) {
      accountToCampaign.set(acc.id, config);
    }
  }

  const since = startOfOldestMonth(months);

  // Posts on this brand's own campaigns, currently connected, posted on/after
  // the oldest requested month. Mirrors the earnings trend fetch's account
  // filter (`disconnectedAt: null`) + brand scope (`campaign.brandId`).
  const posts = await prisma.platformPost.findMany({
    where: {
      postedAt: { gte: since },
      connectedAccount: {
        disconnectedAt: null,
        campaign: { brandId },
      },
      // "Mark Irrelevant" (brand lens): a disowned post never contributes to
      // the brand's paid numerator (cost-per-download / CPM math).
      markedIrrelevantAt: null,
    },
    select: {
      viewCount: true,
      postedAt: true,
      connectedAccountId: true,
      manualEarningsOverride: true,
      excludeFromEarnings: true,
      connectedAccount: { select: { userId: true } },
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    },
  });

  const rows: PaidPostRow[] = posts.map((p) => ({
    viewCount: p.viewCount,
    postedAt: p.postedAt,
    connectedAccountId: p.connectedAccountId,
    manualEarningsOverride:
      p.manualEarningsOverride == null ? null : toNum(p.manualEarningsOverride),
    excludeFromEarnings: p.excludeFromEarnings,
    userId: p.connectedAccount.userId,
    unifiedVideoId: p.unifiedVideoLink?.unifiedVideoId ?? null,
  }));

  return paidByMonthPure(rows, accountToCampaign);
}
