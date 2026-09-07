/**
 * Toast copy for a retarget that moved credits. The PATCH already returns
 * `creditsAdjustment`; the slideout used to ignore it.
 */
export function accountsUpdatedToast(adjustment?: {
  charged?: number;
  refunded?: number;
} | null): string {
  const charged = adjustment?.charged ?? 0;
  const refunded = adjustment?.refunded ?? 0;
  if (refunded > 0 && charged > 0) {
    return `Accounts updated. ${charged} credits charged, ${refunded} credits returned.`;
  }
  if (refunded > 0) {
    return `Accounts updated. ${refunded} credit${refunded === 1 ? "" : "s"} returned.`;
  }
  if (charged > 0) {
    return `Accounts updated. ${charged} credit${charged === 1 ? "" : "s"} charged.`;
  }
  return "Accounts updated!";
}
