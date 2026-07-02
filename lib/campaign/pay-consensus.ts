/**
 * Group pay consensus — owner directive 2026-07-01: creators inside one
 * campaign group legitimately run DIFFERENT pay structures (grouping never
 * rewrites theirs). The admin still needs to SEE one representative pay for
 * the group: the shared structure when everyone matches, otherwise the most
 * common one. This module computes that snapshot; it never writes anything.
 *
 * Used by GET /api/admin/campaigns/[id] (live display/default) and by the
 * group route (seeding a freshly-created master so future joiners copy the
 * group's prevailing pay instead of blanks).
 */
import { toNumOrNull, type MaybeDecimal } from "@/lib/money";

/** Prisma `select` for the full pay lane of a campaign row. */
export const PAY_LANE_SELECT = {
  paymentPerVideo: true,
  basePayMinViews: true,
  viewBonuses: true,
  viewBonusMode: true,
  cpmRate: true,
  cpmViewUnit: true,
  cpmCapViews: true,
  cpmTiers: true,
  cpmMode: true,
  cpmMinViews: true,
} as const;

export interface ViewBonus {
  views: number;
  bonus: number;
}
export interface CpmTier {
  views: number;
  ratePerUnit: number;
}

/** Plain-number (Decimal-free, JSON-safe) snapshot of one pay lane. */
export interface PaySnapshot {
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: ViewBonus[] | null;
  viewBonusMode: string;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: CpmTier[] | null;
  cpmMode: string;
  cpmMinViews: number | null;
}

/** A campaign row selected with PAY_LANE_SELECT (Json fields untyped). */
export interface PayLaneRow {
  paymentPerVideo: MaybeDecimal;
  basePayMinViews: number;
  viewBonuses: unknown;
  viewBonusMode: string;
  cpmRate: MaybeDecimal;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: unknown;
  cpmMode: string;
  cpmMinViews: number | null;
}

function normBonuses(raw: unknown): ViewBonus[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const rows = raw
    .filter(
      (b): b is ViewBonus =>
        typeof b === "object" &&
        b !== null &&
        typeof (b as ViewBonus).views === "number" &&
        typeof (b as ViewBonus).bonus === "number",
    )
    .map((b) => ({ views: b.views, bonus: b.bonus }));
  if (rows.length === 0) return null;
  return [...rows].sort((a, b) => a.views - b.views);
}

function normTiers(raw: unknown): CpmTier[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const rows = raw
    .filter(
      (t): t is CpmTier =>
        typeof t === "object" &&
        t !== null &&
        typeof (t as CpmTier).views === "number" &&
        typeof (t as CpmTier).ratePerUnit === "number",
    )
    .map((t) => ({ views: t.views, ratePerUnit: t.ratePerUnit }));
  if (rows.length === 0) return null;
  return [...rows].sort((a, b) => a.views - b.views);
}

/** Decimal→number, array-sorted canonical form of one row's pay lane. */
export function paySnapshot(row: PayLaneRow): PaySnapshot {
  return {
    paymentPerVideo: toNumOrNull(row.paymentPerVideo),
    basePayMinViews: row.basePayMinViews,
    viewBonuses: normBonuses(row.viewBonuses),
    viewBonusMode: row.viewBonusMode,
    cpmRate: toNumOrNull(row.cpmRate),
    cpmViewUnit: row.cpmViewUnit,
    cpmCapViews: row.cpmCapViews,
    cpmTiers: normTiers(row.cpmTiers),
    cpmMode: row.cpmMode,
    cpmMinViews: row.cpmMinViews,
  };
}

export interface PayConsensus {
  /** Creators counted (active rows in the group). */
  total: number;
  /** How many share the returned structure. */
  matching: number;
  /** True when every creator's pay lane is identical. */
  uniform: boolean;
  /** The shared structure, or the most common one when they differ. */
  pay: PaySnapshot;
}

/**
 * Uniform → that structure; mixed → the mode (ties broken by canonical
 * signature so the result is deterministic). Empty input → null.
 */
export function payConsensus(rows: readonly PayLaneRow[]): PayConsensus | null {
  if (rows.length === 0) return null;
  const counts = new Map<string, { n: number; pay: PaySnapshot }>();
  for (const row of rows) {
    const snap = paySnapshot(row);
    const sig = JSON.stringify(snap);
    const entry = counts.get(sig);
    if (entry) {
      counts.set(sig, { n: entry.n + 1, pay: entry.pay });
    } else {
      counts.set(sig, { n: 1, pay: snap });
    }
  }
  let bestSig: string | null = null;
  let best: { n: number; pay: PaySnapshot } | null = null;
  for (const [sig, entry] of counts) {
    if (!best || entry.n > best.n || (entry.n === best.n && sig < (bestSig as string))) {
      best = entry;
      bestSig = sig;
    }
  }
  return {
    total: rows.length,
    matching: (best as { n: number; pay: PaySnapshot }).n,
    uniform: counts.size === 1,
    pay: (best as { n: number; pay: PaySnapshot }).pay,
  };
}
