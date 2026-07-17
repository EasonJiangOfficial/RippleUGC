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
export function closeCycleButtonLabel(willAutoPay: boolean): string {
  return willAutoPay ? "Close Cycle + Pay Creators" : "Close Cycle";
}

/**
 * The route a closing cycle resolves to (single source of truth: the
 * server-side `resolvePayoutRoute` in lib/pay-cycle-service.ts), mirrored to the
 * client via the funding-preview response.
 */
export type ResolvedPayoutRoute = "CONNECT" | "WISE_BATCH" | "LEGACY_MANUAL";

/**
 * Codex F7: does the RESOLVED route auto-pay creators at close? BOTH Connect
 * (bank auto-debit) and the Wise batch (from the brand's Wise balance) do; the
 * legacy/manual fallback does not. The close-cycle button label must reflect
 * this — a WISE_BATCH-routed brand must see "Close Cycle + Pay Creators", not the
 * plain "Close Cycle" the Connect-only signal produced.
 */
export function routeAutoPays(route: ResolvedPayoutRoute): boolean {
  return route === "CONNECT" || route === "WISE_BATCH";
}

/**
 * Codex F8: the one-line note the close-confirm modal shows under a WISE_BATCH
 * preview when some of the cycle's creators are NOT Wise-payable (a different
 * payout method / no Wise email). Those creators are left PENDING for the manual
 * lane rather than paid by the batch, so the modal must say so instead of
 * implying everyone is paid automatically. Returns null when nobody is left
 * behind (every creator is Wise-eligible), so the caller renders nothing.
 */
export function manualPayoutRemainderLine(
  ineligibleCount: number,
): string | null {
  if (!Number.isFinite(ineligibleCount) || ineligibleCount <= 0) return null;
  const noun = ineligibleCount === 1 ? "creator" : "creators";
  return `${ineligibleCount} ${noun} using other payout methods will remain for manual payout.`;
}
