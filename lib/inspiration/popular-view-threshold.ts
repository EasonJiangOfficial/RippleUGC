/**
 * Single definition site for the popular-creators view-count qualification
 * bar (owner ruling 2026-07-23): "just add all the creators and then sort by
 * most viral... keep it so the popular creators are any creators that's
 * gotten a video over 10,000 views."
 *
 * Only consulted for PLATFORM-sourced PublicCreator rows (auto-created by
 * lib/inspiration/connected-account-popular-sync.ts from a creator's own
 * ConnectedAccount) — see `deriveAutoIsPopular` in
 * lib/popular-creator-sync.ts. ADMIN-curated rows are exempt: an admin's
 * manual `isPopular` flag always wins regardless of view count.
 *
 * Future-tunable: bump this one constant to change the bar site-wide: the
 * auto-promotion check (lib/popular-creator-sync.ts) and every test that
 * pins the qualification matrix import it from here rather than a literal.
 */
export const POPULAR_VIEW_THRESHOLD = 10_000;

/** True when a creator's best video clears the popular-creators view bar. */
export function qualifiesAsPopular(maxVideoViews: number): boolean {
  return maxVideoViews >= POPULAR_VIEW_THRESHOLD;
}
