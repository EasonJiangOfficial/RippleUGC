/**
 * The page text with every tracking-only notice removed. The notice NAMES a
 * tracking-only handle on purpose ("@x is tracking only."); everywhere else
 * on a posting surface the handle must still never appear.
 */
export function textOutsideTrackingNotice(): string {
  const clone = document.body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-testid="tracking-only-notice"]').forEach((n) => n.remove());
  return clone.textContent ?? "";
}
