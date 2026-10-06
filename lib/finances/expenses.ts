/**
 * Creator expenses and profit — DISPLAY ONLY. Profit = earnings − expenses,
 * margin = profit ÷ earnings. Never feeds payouts, pay cycles or balances.
 *
 * Dates are calendar days (`YYYY-MM-DD`) end to end: the column is
 * `@db.Date`, the API sends the first ten characters of the ISO string, and
 * all math runs on day numbers. Nothing here parses a day into a local Date,
 * so an expense on Oct 1 is in October in every time zone.
 *
 * A monthly expense costs `amount` per calendar month, spread evenly over
 * that month's days, from `spentOn` to `endsOn` (inclusive, or forever).
 * A window gets the days it covers, so disjoint windows never double count
 * and a full month always costs exactly `amount`.
 */

import { todayLocalISODate } from "@/lib/date-only";

// ponytail: fixed list per the brief; move to a table + admin editor if the
// owner wants to rename or add categories.
export const EXPENSE_CATEGORIES = [
  { value: "EDITOR", label: "Editor" },
  { value: "TOOLS", label: "Tools and software" },
  { value: "ADS", label: "Ads" },
  { value: "EQUIPMENT", label: "Equipment" },
  { value: "SUBSCRIPTION", label: "Subscription" },
  { value: "OTHER", label: "Other" },
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]["value"];
export const EXPENSE_CATEGORY_VALUES = EXPENSE_CATEGORIES.map((c) => c.value) as [
  ExpenseCategory,
  ...ExpenseCategory[],
];

export function expenseCategoryLabel(value: string): string {
  return EXPENSE_CATEGORIES.find((c) => c.value === value)?.label ?? "Other";
}

export interface ExpenseLike {
  amountCents: number;
  /** `YYYY-MM-DD` */
  spentOn: string;
  repeatsMonthly: boolean;
  /** `YYYY-MM-DD`, inclusive; null = forever. Ignored unless repeatsMonthly. */
  endsOn: string | null;
  campaignId: string | null;
}

/** Inclusive `YYYY-MM-DD` bounds; null = open on that side. */
export interface DayWindow {
  from: string | null;
  to: string | null;
}

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` → whole days since 1970-01-01. Throws on a bad day. */
export function dayNumber(day: string): number {
  if (!DAY_RE.test(day)) throw new Error(`Invalid day: ${day}`);
  const [y, m, d] = day.split("-").map(Number);
  const ms = Date.UTC(y, m - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) {
    throw new Error(`Invalid day: ${day}`);
  }
  return ms / 86_400_000;
}

export function isValidDay(day: string): boolean {
  try {
    dayNumber(day);
    return true;
  } catch {
    return false;
  }
}

/**
 * Cents this expense costs inside the window. `today` caps an open-ended
 * monthly expense when the window has no end (All Time).
 */
export function expenseCentsInWindow(e: ExpenseLike, w: DayWindow, today: string): number {
  const from = w.from ? dayNumber(w.from) : -Infinity;
  const to = w.to ? dayNumber(w.to) : Infinity;
  const start = dayNumber(e.spentOn);
  if (!e.repeatsMonthly) return start >= from && start <= to ? e.amountCents : 0;

  const lo = Math.max(start, from);
  const hi = Math.min(e.endsOn ? dayNumber(e.endsOn) : Infinity, to, w.to ? Infinity : dayNumber(today));
  if (lo > hi) return 0;

  let cents = 0;
  const first = new Date(lo * 86_400_000);
  let y = first.getUTCFullYear();
  let m = first.getUTCMonth();
  for (;;) {
    const monthStart = Date.UTC(y, m, 1) / 86_400_000;
    if (monthStart > hi) break;
    const monthEnd = Date.UTC(y, m + 1, 1) / 86_400_000 - 1;
    const days = Math.min(hi, monthEnd) - Math.max(lo, monthStart) + 1;
    cents += (e.amountCents * days) / (monthEnd - monthStart + 1);
    m += 1;
    if (m === 12) {
      m = 0;
      y += 1;
    }
  }
  return Math.round(cents);
}

export interface ExpenseTotals {
  totalCents: number;
  /** Deal-linked costs, keyed by campaign id. */
  byCampaign: Record<string, number>;
  /** Costs with no deal: they lower overall profit, never a deal's. */
  generalCents: number;
}

/**
 * Window totals. With `campaignId` set (the page's deal filter), only that
 * deal's expenses count, so the overall tiles match the filtered earnings.
 */
export function totalExpenses(
  expenses: ExpenseLike[],
  w: DayWindow,
  today: string,
  campaignId: string | null = null,
): ExpenseTotals {
  const out: ExpenseTotals = { totalCents: 0, byCampaign: {}, generalCents: 0 };
  for (const e of expenses) {
    if (campaignId && e.campaignId !== campaignId) continue;
    const c = expenseCentsInWindow(e, w, today);
    if (c === 0) continue;
    out.totalCents += c;
    if (e.campaignId) out.byCampaign[e.campaignId] = (out.byCampaign[e.campaignId] ?? 0) + c;
    else out.generalCents += c;
  }
  return out;
}

/** Dollars (as the finances API sends them) → whole cents. */
export function toCents(dollars: number): number {
  return Math.round(dollars * 100);
}

export interface Profit {
  profitCents: number;
  /** Profit as a % of earnings; null when there are no earnings. */
  marginPct: number | null;
}

export function profitOf(earningsCents: number, expenseCents: number): Profit {
  const profitCents = earningsCents - expenseCents;
  return {
    profitCents,
    marginPct: earningsCents > 0 ? (profitCents / earningsCents) * 100 : null,
  };
}

export function formatMargin(pct: number | null): string {
  if (pct === null) return "-";
  return `${pct.toFixed(Math.abs(pct) >= 100 ? 0 : 1)}%`;
}

export type FinancePeriod = "day" | "week" | "month" | "year" | "all" | "custom";

/**
 * The finances page's selected period as a day window, in the viewer's local
 * zone — the same cutoffs the earnings fetch uses (start of day/week/month/
 * year up to now). Custom ranges use their own days; a missing end is today.
 */
export function periodWindow(
  period: FinancePeriod,
  customStart: string,
  customEnd: string,
  now: Date = new Date(),
): DayWindow {
  const today = todayLocalISODate(now);
  if (period === "all") return { from: null, to: today };
  if (period === "custom") {
    return { from: customStart ? customStart.slice(0, 10) : null, to: customEnd ? customEnd.slice(0, 10) : today };
  }
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (period === "week") start.setDate(start.getDate() - start.getDay());
  if (period === "month") start.setDate(1);
  if (period === "year") start.setMonth(0, 1);
  return { from: todayLocalISODate(start), to: today };
}
