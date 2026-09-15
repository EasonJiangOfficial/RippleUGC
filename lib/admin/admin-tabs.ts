/**
 * Admin tab persistence — pure helpers
 *
 * The admin dashboard remembers which tab the user is on via a `?tab=<slug>`
 * URL query param. This module owns the allowlist of valid tab slugs and the
 * resolver function that decides which tab to render given the raw URL value.
 *
 * Why split this from the React hook? Vitest runs in the `node` environment
 * (no jsdom, no testing-library — see __tests__/components/SlideoutPanel.test.ts).
 * Keeping the resolver as a pure function lets us unit-test it directly
 * without faking React's hooks runtime.
 */

// ─── Allowlist ───────────────────────────────────────────────────────────────

/**
 * Every valid admin tab slug. The order here is the canonical declaration
 * order; the URL value is matched against this set exactly.
 *
 * If you add a new tab to AdminPage, you MUST add its slug here — otherwise
 * the URL param will be treated as invalid and the user will fall back to
 * the default tab ("stats").
 */
export const ADMIN_TABS = [
  "stats",
  "manage",
  "campaigns",
  // Admin-controlled account connection for BOOSTED campaigns (owner, 2026-08).
  // The attach/detach/audit-trail screen — see AdminBoostedAccountsTab.tsx.
  "boosted-accounts",
  // WHO IS WAITING FOR A PARTNER CALL (owner 2026-08-15: "book a call each
  // time to connect accounts on boosted campaigns"). The read-only queue of
  // boosted campaigns that are paid for but have no account attached yet. It
  // sits next to "boosted-accounts" because that tab is where a row in this
  // queue gets resolved. See AdminPartnerCallsTab.tsx.
  "partner-calls",
  // Who is an admin and what may they do (owner 2026-08-26: "allow me to
  // create admin accounts with different priveledges"). FULL admins only —
  // the API behind it is guarded by `requireAdmin()` with no capability.
  "admins",
  "settings",
  "referrals",
  "costs",
  "invoices",
  "credit-calculator",
  "escrow",
  "inspiration-content",
  "portfolio-builder",
  // TOMBSTONE (2026-08-14): the managed-creator tab slug was removed with the
  // Ripple-operated managed-creator program. A persisted preference still
  // holding it now falls back to the default tab. The slug is deliberately not
  // spelled here at all — guard tests assert the word appears nowhere in this
  // file. See lib/__tests__/ripple-managed-creator-program-stays-deleted.test.ts.
  "editors",
  // Ripple's own editor-training course (owner 2026-08-14). Authored here,
  // watched at /editor/course.
  "editor-course",
  // Ripple's own editor onboarding roadmap. Authored here, worked at
  // /editor/roadmap — same builder + same learner surface as brand/community.
  "editor-roadmap",
  // The CREATOR onboarding roadmap (owner 2026-08-15: *"I should be able to
  // change onboarding roadmap for creators onto ripple"*). Deliberately a
  // DIFFERENT kind of tab from "editor-roadmap" above, which re-exports the
  // org-scoped community roadmap builder: the creator roadmap is platform-wide
  // and its steps are live predicates in code, so this tab edits CONTENT over a
  // fixed step set. See app/admin/components/AdminCreatorRoadmapTab.tsx.
  "creator-roadmap",
  // The platform org's resource library (images/PDFs/videos/links attached to
  // the editor course/roadmap). A THIRD admin tab, not a navigation to
  // /community/resources — an admin account with no org at all is refused by
  // that route's layout guard before any API call runs, and a query param
  // carrying admin intent onto that page cannot survive a second in-page
  // action (folder open, breadcrumb, refresh). Staying on /admin the whole
  // time means the SAME pathname-based signal that already works for
  // editor-course/editor-roadmap just works here too — nothing to carry,
  // nothing to lose. See lib/community/admin-platform-scope.ts.
  "editor-resources",
  "system-health",
  "edit-jobs",
] as const;

export type AdminTab = (typeof ADMIN_TABS)[number];

/** The tab to fall back to when the URL has no `?tab=` param or an invalid one. */
export const DEFAULT_ADMIN_TAB: AdminTab = "stats";

// ─── Resolver ────────────────────────────────────────────────────────────────

/**
 * Returns true iff the candidate string is one of the known admin tab slugs.
 * Used as a type-narrowing guard.
 */
export function isAdminTab(candidate: string | null | undefined): candidate is AdminTab {
  if (candidate === null || candidate === undefined) return false;
  return (ADMIN_TABS as readonly string[]).includes(candidate);
}

/**
 * Given a raw value from `searchParams.get("tab")`, return the tab to render.
 *
 * - null / undefined / "" → DEFAULT_ADMIN_TAB
 * - Valid slug (e.g. "manage") → the slug itself
 * - Unknown / typo'd slug (e.g. "manag", "Stats", "stats ") → DEFAULT_ADMIN_TAB
 *
 * Comparison is case-sensitive and whitespace-sensitive on purpose: the URL
 * is the source of truth, and we don't want "Stats" and "stats" to be treated
 * as the same key (it would be ambiguous which one the router should write back).
 */
export function resolveAdminTab(rawTab: string | null | undefined): AdminTab {
  if (isAdminTab(rawTab)) return rawTab;
  return DEFAULT_ADMIN_TAB;
}

/**
 * Build the next URL query string for a given tab.
 *
 * - When switching to the default tab, we OMIT the `?tab=` param entirely
 *   so the URL stays clean (`/admin` instead of `/admin?tab=stats`).
 * - When switching to any other tab, we set `?tab=<slug>`.
 * - All other existing query params are preserved.
 *
 * Returns a query string WITHOUT the leading "?". Callers should prepend "?"
 * when the result is non-empty, or use "" as-is.
 *
 * @param currentSearch - the current URLSearchParams (e.g. from `useSearchParams`)
 * @param nextTab - the tab the user is switching to
 */
export function buildAdminTabQuery(
  currentSearch: URLSearchParams,
  nextTab: AdminTab,
): string {
  // Clone so we don't mutate the caller's params (immutability rule).
  const next = new URLSearchParams(currentSearch.toString());

  if (nextTab === DEFAULT_ADMIN_TAB) {
    next.delete("tab");
  } else {
    next.set("tab", nextTab);
  }

  return next.toString();
}

/**
 * Build the next path-with-query for a router.replace call.
 * Returns e.g. "/admin?tab=manage" or "/admin".
 */
export function buildAdminTabHref(
  pathname: string,
  currentSearch: URLSearchParams,
  nextTab: AdminTab,
): string {
  const query = buildAdminTabQuery(currentSearch, nextTab);
  return query.length > 0 ? `${pathname}?${query}` : pathname;
}
