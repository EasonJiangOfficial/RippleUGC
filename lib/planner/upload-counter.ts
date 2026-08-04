/**
 * Pure helper for the Auto Poster's "Videos today" counter (the small bar +
 * count rendered in the page header). Extracted from app/posts/create/page.tsx
 * so the finite-vs-unlimited rendering logic is unit-testable without rendering
 * React.
 *
 * The counter is driven by `GET /api/user/plan` → `uploads: { today, limit }`
 * (see lib/plan.ts getPlanStatus). For ADMIN (and any future unlimited tier)
 * `limit` is `Infinity` in `PLAN_LIMITS`. Two wrinkles this helper must absorb:
 *
 *   1. `JSON.stringify(Infinity) === "null"`, so an unlimited limit arrives at
 *      the client as `null`, NOT `Infinity`. Either form must be treated as
 *      "unlimited".
 *   2. A naive `(today / limit) * 100` against an unlimited limit divides by
 *      Infinity (→ 0, empty bar) or by `null` (→ Infinity, a permanently-full
 *      bar) and `today >= limit` mis-flags red. We must NOT render a
 *      proportional / over-limit (red) bar for an unlimited plan.
 *
 * Mirrors the existing pure-helper pattern in lib/planner/draft-row.ts +
 * lib/planner/grouping.ts — production code and tests call the SAME helper.
 */

/** Raw `uploads` payload shape from GET /api/user/plan. `limit` is `null` for unlimited plans (Infinity serializes to null over JSON). */
export interface UploadLimit {
  readonly today: number;
  /** Finite cap, or `Infinity`/`null` for an unlimited (e.g. ADMIN) plan. */
  readonly limit: number | null;
}

/** Bar fill color tokens used by the counter. */
export type CounterBarColor = "blue" | "amber" | "red";

export interface CounterView {
  /** True when the plan has no daily cap (Infinity or null limit). */
  readonly unlimited: boolean;
  /** True when a finite plan is at or over its cap (drives red text + bar). Always false when unlimited. */
  readonly atOrOverLimit: boolean;
  /**
   * Proportional bar width as a 0–100 percentage for finite plans. `null`
   * when unlimited — callers should NOT render the proportional bar in that
   * case (no divide-by-Infinity, never a maxed-out red bar).
   */
  readonly barWidthPct: number | null;
  /** Bar fill color. `null` when unlimited (no bar to color). */
  readonly barColor: CounterBarColor | null;
  /** Display label, e.g. "8/10" for finite or "8 · Unlimited" for unlimited. */
  readonly label: string;
}

/** True when a daily limit means "no cap" — Infinity, or null/non-finite after JSON round-trip. */
export function isUnlimitedLimit(limit: number | null | undefined): boolean {
  return limit === null || limit === undefined || !Number.isFinite(limit);
}

/**
 * Whether the legacy "Videos today X/10" pill should render at all.
 *
 * A credit-metered plan (PRO/MAX — Hyper Credits, see lib/credits/plans.ts
 * `isCreditMeteredPlan`) posts against a credit balance, not the old daily
 * quota — `uploads.today/limit` isn't even the gate for them anymore, so
 * showing this counter next to a credit-metered creator's balance card is a
 * flat contradiction (two different "how much can I post" numbers on one
 * page). Only render the legacy meter when the plan is NOT credit-metered
 * (LITE/FREE) and a limit was actually returned.
 */
export function shouldShowLegacyUploadMeter(
  creditMetered: boolean,
  uploadLimit: UploadLimit | null,
): uploadLimit is UploadLimit {
  return !creditMetered && uploadLimit !== null;
}

/**
 * Derive everything the counter needs to render from the raw `uploads`
 * payload. Pure — no React, no DOM. Finite-plan behavior (blue → amber at
 * 80% → red at/over the cap, clamped 0–100 bar) is preserved exactly; an
 * unlimited plan renders no proportional bar and is never flagged red.
 */
export function deriveCounterView(uploads: UploadLimit): CounterView {
  const today = Number.isFinite(uploads.today) ? Math.max(0, uploads.today) : 0;

  if (isUnlimitedLimit(uploads.limit)) {
    return {
      unlimited: true,
      atOrOverLimit: false,
      barWidthPct: null,
      barColor: null,
      label: `${today} · Unlimited`,
    };
  }

  // limit is a finite number here (narrowed by isUnlimitedLimit above).
  const limit = uploads.limit as number;
  const atOrOverLimit = limit > 0 && today >= limit;
  // Guard a zero/negative limit (no real plan has one, but don't divide by 0):
  // treat it as a full bar so the UI still reads as "maxed".
  const ratio = limit > 0 ? today / limit : 1;
  const barWidthPct = Math.min(100, Math.max(0, ratio * 100));

  const barColor: CounterBarColor = atOrOverLimit
    ? "red"
    : limit > 0 && today >= limit * 0.8
      ? "amber"
      : "blue";

  return {
    unlimited: false,
    atOrOverLimit,
    barWidthPct,
    barColor,
    label: `${today}/${limit}`,
  };
}
