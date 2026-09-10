/**
 * The Auto-Poster's REMEMBERED TAB.
 *
 * Owner, 2026-09-10: *"when a person is on autoposter page, it should remember
 * the tab the user was on before and after they come back to the site and begin
 * there, sometimes I leave it on planner, exit and now it's back on new video
 * tab"*.
 *
 * `/posts/create` drives its tab from `?tab=new|planner|campaigns` and falls
 * back to `"new"` whenever the parameter is absent — so every visit that does
 * not carry the query string (a sidebar click, a bookmark, reopening the tab)
 * lands on the composer regardless of where the creator actually was.
 *
 * ═══ WHY THE URL STILL WINS ═══════════════════════════════════════════════
 * An EXPLICIT `?tab=` is intent from somewhere that knows better than the
 * memory does, and there are real senders: `creatorEditRequestLink`
 * (lib/editor/notifications.ts) and the OAuth return target
 * (lib/accounts-surface.ts) both build URLs into this page. So the memory is
 * consulted ONLY when the parameter is absent entirely. A present-but-unknown
 * value (`?tab=bogus`) keeps the page's existing "unknown → new" reading rather
 * than being treated as an invitation to restore something else.
 *
 * ⚠️ `"new"` IS NEVER RESTORED. It is already the fallback, so redirecting to
 * it would burn a `router.replace` — and a history entry — to arrive exactly
 * where the page already was.
 *
 * Kept as a pure module (no React, no `window`) so the decision is unit
 * testable without a DOM, in the same spirit as app/admin/plan-cycle.ts.
 */

/**
 * THREE tabs since 2026-08-02 (owner: "add campaigns tab back"). Calendar is a
 * VIEW inside Planner (D9), not a tab, so it is deliberately absent.
 */
export type AutoPosterTab = "new" | "planner" | "campaigns";

export const AUTOPOSTER_TABS: readonly AutoPosterTab[] = [
  "new",
  "planner",
  "campaigns",
];

/**
 * ⚠️ NAMESPACED, and versioned by shape rather than by tab list. If a fourth
 * tab is ever added, an old stored value stays valid — `isAutoPosterTab`
 * rejects anything that is no longer a tab, which is the only failure that
 * matters here.
 */
export const AUTOPOSTER_TAB_STORAGE_KEY = "ripple:autoposter:tab";

export function isAutoPosterTab(value: unknown): value is AutoPosterTab {
  return (
    typeof value === "string" &&
    (AUTOPOSTER_TABS as readonly string[]).includes(value)
  );
}

/**
 * The tab the page should REDIRECT to on arrival, or `null` to leave the URL
 * exactly as it is.
 *
 * PURE — the caller supplies both the raw `?tab=` value (`null` when the
 * parameter is absent) and the raw stored string (`null` when nothing is
 * stored, or when reading storage threw).
 */
export function tabToRestore(
  tabParam: string | null,
  stored: string | null,
): AutoPosterTab | null {
  // The URL already decided — a deep link, an OAuth return, or a tab click.
  if (tabParam !== null) return null;
  if (!isAutoPosterTab(stored)) return null;
  // Already the fallback; a redirect would change nothing.
  if (stored === "new") return null;
  return stored;
}
