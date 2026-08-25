/**
 * Viewer preference: hide the UGC Deal view-window warning on this device.
 *
 * Keyed by deal id so dismissing one UGC Deal never hides the banner on
 * another. localStorage only (same pattern as roadmapCardDismissKey) —
 * there is no user+deal server column for this notice.
 *
 * Presentation only. Writing this key does not change
 * shouldShowDealViewWindowBanner or any post/payout data.
 */
export const dealViewWindowBannerDismissKey = (dealId: string) =>
  `ripple:bannerDismissed:dealViewWindow:${dealId}`;
