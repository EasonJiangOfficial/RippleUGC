/**
 * Dynamic label for the brand "Close Cycle" button.
 *
 * The button should promise "+ Pay Creators" ONLY when closing the cycle will
 * actually trigger automatic Stripe Connect payouts — i.e. BOTH:
 *   (a) the global admin toggle (SiteSettings.stripeConnectEnabled) is ON, AND
 *   (b) THIS brand routes through Connect: it has an ACTIVE Connect funding
 *       source (the same signal BrandFundingSection uses).
 *
 * When either is false the brand still pays each creator manually (PayPal/Wise
 * via Pay Now afterward), so the button must read the plain "Close Cycle".
 *
 * The per-brand signal is derived from the GET /api/stripe/connect/funding-source
 * probe: a non-OK response means the global toggle is OFF (the endpoint 404s),
 * and a `status` other than "ACTIVE" means the brand has no live Connect bank.
 */
export interface FundingSourceProbe {
  /** Whether the funding-source GET responded OK (global toggle ON). */
  ok: boolean;
  /** The funding source status from the response body, when OK. */
  status?: string | null;
}

/** True only when closing a cycle will auto-pay creators via Stripe Connect. */
export function deriveConnectAutoPay(probe: FundingSourceProbe): boolean {
  return probe.ok && probe.status === "ACTIVE";
}

/** The close-cycle button label for the given auto-pay readiness. */
export function closeCycleButtonLabel(connectAutoPay: boolean): string {
  return connectAutoPay ? "Close Cycle + Pay Creators" : "Close Cycle";
}
