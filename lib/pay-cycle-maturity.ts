/**
 * Cycle payout maturity window (pay stack 3).
 *
 * Owner ruling: after a pay cycle CLOSES, a brand can choose to keep paying
 * a post toward bonuses/CPM for a further window instead of stopping cold at
 * close. Two independent, per-campaign settings (both nullable = inherit the
 * platform SiteSettings default, mirroring lib/view-freeze.ts's shape):
 *   - `cyclePayoutMode`: "CYCLE_ONLY" (today's behavior) | "MATURITY_WINDOW".
 *   - `maturityWindowDays`: how many days after close the window stays open.
 *
 * These are PURE resolvers only — no DB reads, no side effects. The
 * settlement track that actually opens/settles a maturity window lives in
 * lib/pay-cycle-service.ts (computeMaturitySettlementDelta/
 * settleCycleMaturity) and lib/escrow/cycle-close.ts
 * (evaluateMaturitySettlementGate).
 */

export type CyclePayoutMode = "CYCLE_ONLY" | "MATURITY_WINDOW";

/** Mirror of the SiteSettings.cyclePayoutMode schema default. Platform stays
 * CYCLE_ONLY — a money-behavior seam must never change silently for an
 * existing brand. New brand campaigns opt in individually (lib/brand-campaign.ts). */
export const DEFAULT_CYCLE_PAYOUT_MODE: CyclePayoutMode = "CYCLE_ONLY";

/** Mirror of the SiteSettings.maturityWindowDays schema default. */
export const DEFAULT_MATURITY_WINDOW_DAYS = 14;

function isValidMode(value: unknown): value is CyclePayoutMode {
  return value === "CYCLE_ONLY" || value === "MATURITY_WINDOW";
}

/**
 * Pure resolution: campaign override → site setting → CYCLE_ONLY. An
 * invalid/missing campaign value (null, undefined, anything other than the
 * two known strings) inherits from the site value; an invalid/missing site
 * value falls back to the hardcoded default.
 */
export function resolveCyclePayoutMode(
  campaignMode: string | null | undefined,
  siteMode: string | null | undefined,
): CyclePayoutMode {
  if (isValidMode(campaignMode)) return campaignMode;
  if (isValidMode(siteMode)) return siteMode;
  return DEFAULT_CYCLE_PAYOUT_MODE;
}

/**
 * Pure resolution: campaign override (1-365) → site setting → 14. Mirrors
 * lib/view-freeze.ts resolveViewFreezeDays's exact clamping shape. Invalid or
 * out-of-low-bound campaign values (null, undefined, <1, NaN) inherit; values
 * above 365 clamp to 365 (the admin bound).
 */
export function resolveMaturityWindowDays(
  campaignDays: number | null | undefined,
  siteDays: number | null | undefined,
): number {
  if (
    typeof campaignDays === "number" &&
    Number.isFinite(campaignDays) &&
    campaignDays >= 1
  ) {
    return Math.min(365, Math.floor(campaignDays));
  }
  if (
    typeof siteDays === "number" &&
    Number.isFinite(siteDays) &&
    siteDays >= 1
  ) {
    // Clamp the site value to the admin's 1-365 bound too — a SiteSettings row
    // carrying an out-of-range value (e.g. a stale write predating the bound)
    // must not leak an unclamped window here where the campaign branch clamps.
    return Math.min(365, Math.floor(siteDays));
  }
  return DEFAULT_MATURITY_WINDOW_DAYS;
}
