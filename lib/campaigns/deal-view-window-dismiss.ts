/**
 * Viewer preference: hide the UGC Deal view-window warning on this device.
 *
 * Keyed by deal id so dismissing one UGC Deal never hides the banner on
 * another. localStorage only (same pattern as roadmapCardDismissKey) —
 * there is no user+deal server column for this notice.
 *
 * ─── Why the stored VALUE is not just "1" ─────────────────────────────────
 * Owner ruling: the earnings-drift warning is dismissable. So dismiss must
 * feel permanent. But this warning is money-adjacent — a creator who clears
 * it on day one to tidy their screen must not be blind months later when far
 * more of the deal has aged past its view-freeze window.
 *
 * The dismissal therefore stores the drift EXPOSURE that was on screen when
 * the creator declined it: `v<atRiskViews>` (see dealViewWindowRisk in
 * lib/campaigns/deal-view-window.ts). It stays dismissed until that exposure
 * grows past DEAL_VIEW_WINDOW_REARM_GROWTH — i.e. until posts carrying real
 * views newly entered the at-risk set, which is information the creator has
 * NOT already declined once.
 *
 * This is deliberately NOT a timer. A "show again after 30 days" rule nags
 * with nothing new to say and stays silent when something real changes; this
 * rule is silent while nothing changes and speaks exactly when it does. It is
 * also self-limiting: a frozen post's viewCount stops moving (the sync paths
 * honour `viewsFrozen`), so ordinary ageing of already-warned posts cannot
 * re-arm it.
 *
 * Presentation only. Writing this key does not change
 * shouldShowDealViewWindowBanner or any post/payout data.
 */
export const dealViewWindowBannerDismissKey = (dealId: string) =>
  `ripple:bannerDismissed:dealViewWindow:${dealId}`;

/**
 * How much the at-risk view total must grow before a dismissed warning comes
 * back. 1.25 = a quarter more exposure than the creator already declined.
 *
 * Production (2026-08-25, 157 live deals carrying posts): 83% of connected
 * posts are ALREADY past their freeze window, so the at-risk set climbs
 * continuously as posts age. A count-based or one-view trigger would re-arm
 * on that routine ageing and become the nag the ruling forbids; a quarter
 * more exposure is a step change, not a tick.
 */
export const DEAL_VIEW_WINDOW_REARM_GROWTH = 1.25;

/** The value to persist when a creator dismisses at this exposure. */
export const dealViewWindowDismissValue = (atRiskViews: number) =>
  `v${Math.max(0, Math.round(Number.isFinite(atRiskViews) ? atRiskViews : 0))}`;

/** Reads a stored dismissal back into its baseline, or null if it carries none. */
export function dealViewWindowDismissBaseline(
  stored: string | null,
): number | null {
  const match = /^v(\d+)$/.exec(stored ?? "");
  return match ? Number(match[1]) : null;
}

/**
 * Is the warning still dismissed at today's exposure?
 *
 * - nothing stored → not dismissed
 * - legacy "1" (no baseline recorded) → dismissed; the caller rebaselines it
 *   so the NEXT material change can re-arm it
 * - baseline present → dismissed until exposure grows past the threshold
 *
 * `baseline + 1` is the floor so a dismissal taken at zero exposure re-arms
 * on the first real view, where a pure ratio would never move off zero.
 */
export function isDealViewWindowDismissed(
  stored: string | null,
  atRiskViews: number,
): boolean {
  if (stored == null) return false;
  const baseline = dealViewWindowDismissBaseline(stored);
  if (baseline === null) return true;
  const threshold = Math.max(
    baseline * DEAL_VIEW_WINDOW_REARM_GROWTH,
    baseline + 1,
  );
  return !(atRiskViews >= threshold);
}
