/**
 * Brand monthly-PAID period math — the NUMERATOR half of the dashboard's
 * cost-per-download metric, mapped to the SAME calendar-month period as the
 * downloads DENOMINATOR (`lib/brand/monthly-downloads.ts`).
 *
 * Why this exists: the brand enters downloads PER CALENDAR MONTH, so
 * cost-per-download is only coherent when the paid total it divides is summed
 * over those SAME calendar months. The dashboard's trend series buckets paid by
 * the TRAILING 30/90 days (by `postedAt` day), which does NOT line up with whole
 * calendar months — dividing trailing-day paid by calendar-month downloads is an
 * incoherent ratio. This module sums paid by CALENDAR MONTH (keyed `year-month`
 * off each post's `postedAt`, UTC) so the numerator and denominator cover the
 * identical period for both the 30d (current month) and 90d (trailing 3 months)
 * windows.
 *
 * Pure + client-safe: no prisma, no Decimal, no server barrel. Every input is an
 * already-serialized plain number; the caller (the brand monthly-downloads route)
 * resolves the brand-scoped posts + current campaign pay rates and hands them in.
 * The pay rules here MIRROR `lib/community/dashboard/trends.ts::buildEarnings`
 * (override-first; one pay per de-duped UnifiedVideo on its best-views post;
 * earnings-excluded posts pay $0; attributed to the post's `postedAt` month) so
 * the cost-per-download paid reconciles with the earnings trend + members table.
 */

import type { MonthKey } from "@/lib/brand/monthly-downloads";

/**
 * Current-campaign pay config for one connected account (plain numbers).
 * `viewBonusMode` is a free-form string (the DB column) — only "ADD" stacks the
 * bonus on base pay; any other value (e.g. "REPLACE"/"MAX") takes the max.
 */
export interface PaidCampaignConfig {
  paymentPerVideo: number;
  basePayMinViews: number;
  viewBonuses: { views: number; bonus: number }[];
  viewBonusMode: string;
}

/**
 * One post's fields needed to attribute calendar-month paid. The pay RATE is
 * resolved from `connectedAccountId` via the account→config map (current rate,
 * never a per-post snapshot); `userId` + `unifiedVideoId` de-dup a cross-posted
 * video so it pays once.
 */
export interface PaidPostRow {
  viewCount: number | null;
  postedAt: Date | null;
  connectedAccountId: string;
  manualEarningsOverride: number | null;
  excludeFromEarnings: boolean;
  userId: string;
  unifiedVideoId: string | null;
}

/** Per-calendar-month paid total. `month` is 1–12. */
export interface PaidByMonth {
  year: number;
  month: number;
  paid: number;
}

/** UTC `year-month` key for a date (month 1–12). */
export function monthKeyOf(date: Date): MonthKey {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

/**
 * Pay one video at the CURRENT campaign rate: base pay (gated by a min-views
 * floor) plus the highest matching view-bonus tier (ADD = stack on base,
 * otherwise MAX). Mirrors trends.ts::payForVideo / dashboard-earnings::_applyConfig.
 */
function payForVideo(views: number, config: PaidCampaignConfig): number {
  const basePay =
    config.basePayMinViews > 0 && views < config.basePayMinViews
      ? 0
      : config.paymentPerVideo;
  let bonus = 0;
  if (views > 0 && config.viewBonuses.length > 0) {
    const sorted = [...config.viewBonuses].sort((a, b) => a.views - b.views);
    for (const tier of sorted) if (views >= tier.views) bonus = tier.bonus;
  }
  return bonus > 0
    ? config.viewBonusMode === "ADD"
      ? basePay + bonus
      : Math.max(basePay, bonus)
    : basePay;
}

/**
 * Resolve a single post's pay at the CURRENT campaign rate, override-first. A
 * non-null `manualEarningsOverride` IS the pay (bypassing base/min/bonus);
 * otherwise the account's campaign config drives base/min/bonus. A post on an
 * account with no paying campaign (config miss) and no override earns $0.
 */
function resolvePostPay(
  p: PaidPostRow,
  views: number,
  accountToCampaign: Map<string, PaidCampaignConfig>,
): number {
  if (p.manualEarningsOverride != null) return p.manualEarningsOverride;
  const config = accountToCampaign.get(p.connectedAccountId);
  return config ? payForVideo(views, config) : 0;
}

/**
 * Sum accrued current-rate paid per CALENDAR MONTH (by each post's `postedAt`,
 * UTC). Cross-platform posts (one UnifiedVideo per member) pay ONCE — on the
 * highest-view post in the group, attributed to that winning post's MONTH —
 * mirroring `trends.ts::buildEarnings`. OVERRIDE-FIRST: a group with an
 * overridden post pays the override on its winning month. Earnings-excluded
 * posts pay $0. Posts with a null `postedAt` are skipped (cannot be placed in a
 * month). Returns one entry per month that has paid (callers sum across a window).
 */
export function paidByMonth(
  posts: readonly PaidPostRow[],
  accountToCampaign: Map<string, PaidCampaignConfig>,
): PaidByMonth[] {
  interface PayPoint {
    key: string; // `year-month`
    year: number;
    month: number;
    views: number;
    pay: number;
    override: number | null;
  }
  // Per member + unified video, keep only the best-performing post (pay once),
  // remembering which month to attribute the pay to. An override on ANY of the
  // group's rows sticks (override-first). Standalone posts pay each.
  const bestByGroup = new Map<string, PayPoint>(); // `${userId}::${uvId}`
  const standalone: PayPoint[] = [];

  for (const p of posts) {
    if (!p.postedAt) continue;
    if (p.excludeFromEarnings) continue; // excluded videos earn $0
    const views = p.viewCount ?? 0;
    const pay = resolvePostPay(p, views, accountToCampaign);
    const mk = monthKeyOf(p.postedAt);
    const key = `${mk.year}-${mk.month}`;
    const point: Omit<PayPoint, "pay" | "override"> = {
      key,
      year: mk.year,
      month: mk.month,
      views,
    };
    const uvId = p.unifiedVideoId;
    if (uvId) {
      const groupKey = `${p.userId}::${uvId}`;
      const prev = bestByGroup.get(groupKey);
      const override = p.manualEarningsOverride ?? prev?.override ?? null;
      if (!prev || views > prev.views) {
        // Best-views row drives the month + base pay; an override seen on ANY
        // row wins and replaces the base pay (override-first).
        bestByGroup.set(groupKey, {
          ...point,
          pay: override != null ? override : pay,
          override,
        });
      } else if (override != null && prev.override == null) {
        // A non-winning row carried the only override → apply it to the group.
        bestByGroup.set(groupKey, { ...prev, pay: override, override });
      }
    } else {
      standalone.push({ ...point, pay, override: p.manualEarningsOverride });
    }
  }

  const byMonth = new Map<string, PaidByMonth>();
  const add = (pt: PayPoint) => {
    const existing = byMonth.get(pt.key);
    if (existing) {
      byMonth.set(pt.key, { ...existing, paid: existing.paid + pt.pay });
    } else {
      byMonth.set(pt.key, { year: pt.year, month: pt.month, paid: pt.pay });
    }
  };
  for (const pt of bestByGroup.values()) add(pt);
  for (const pt of standalone) add(pt);

  return [...byMonth.values()];
}

/**
 * Sum the paid stored for the months a window covers — the NUMERATOR twin of
 * `sumDownloadsForWindow`. Pass the SAME `months` set (`monthsForWindow(window)`)
 * used for the downloads denominator so cost-per-download = paid(those months) ÷
 * downloads(those same months). Months outside the set are ignored; negative/NaN
 * paid is clamped to 0 defensively. Returns 0 when no in-window month has paid.
 */
export function sumPaidForMonths(
  rows: readonly PaidByMonth[],
  months: readonly MonthKey[],
): number {
  const wanted = new Set(months.map((k) => `${k.year}-${k.month}`));
  let total = 0;
  for (const r of rows) {
    if (!wanted.has(`${r.year}-${r.month}`)) continue;
    const v = Number(r.paid);
    if (Number.isFinite(v) && v > 0) total += v;
  }
  return total;
}
