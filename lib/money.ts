/**
 * Money helpers — audit P1-8.
 *
 * Monetary columns (Campaign.paymentPerVideo, PlatformPost.*Snapshot /
 * manualEarningsOverride, Payment.amount, PayCycle.totalAmount,
 * PayCycleEntry.basePay/bonusPay/totalPay, SiteSettings.brandSeatPriceUsd)
 * are Postgres `decimal(12,2)`. Prisma surfaces them as `Prisma.Decimal`
 * (Decimal.js) — exact, no float drift. NEVER do `+ - * /` or `=== !==` on
 * raw Decimal values.
 *
 * Rules of thumb:
 *  - Reading a money value out of the DB for display / for plain-number
 *    earnings math: convert at the boundary with `toNum()`.
 *  - Persisting a computed amount or comparing two stored amounts for
 *    equality: stay in Decimal (use `Prisma.Decimal` arithmetic and
 *    `.equals()`), see lib/pay-cycle-service.ts.
 *  - API responses MUST serialize Decimals to numbers (`toNum`) — a raw
 *    Decimal JSON-stringifies to a quoted string and breaks clients.
 */
import { Prisma } from "@prisma/client";

export { Prisma };

/** A value that may be a Prisma.Decimal, a plain number, or null/undefined. */
export type MaybeDecimal = Prisma.Decimal | number | null | undefined;

/**
 * Convert a (possibly Decimal) money value to a plain JS number.
 * `null`/`undefined` collapse to 0 — callers that must distinguish "no value"
 * from "zero" should use `toNumOrNull`.
 */
export function toNum(value: MaybeDecimal): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "number") return value;
  return value.toNumber();
}

/** Like `toNum` but preserves null/undefined as `null`. */
export function toNumOrNull(value: MaybeDecimal): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  return value.toNumber();
}

/** Build a Prisma.Decimal from a number/string for persisting money. */
export function toDecimal(value: number | string | Prisma.Decimal): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

/**
 * Round a plain-number money value to whole cents.
 *
 * When money is collapsed to JS numbers for display-side aggregation (e.g.
 * the finances dashboard sums earnings with `+`/`reduce`), binary float drift
 * can surface values like `0.30000000000000004`. Apply this at the boundary
 * before returning summary totals so the UI shows clean cent-precise numbers.
 */
export function roundCents(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
