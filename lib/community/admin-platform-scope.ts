/**
 * Shared signal: "this course/roadmap/org-resource request originated from
 * the ADMIN panel's Editor Course / Editor Roadmap / Editor Resources tabs",
 * not the leader's own org dashboard.
 *
 * WHY THIS EXISTS (owner bug report, 2026-08-14): those admin tabs are bare
 * re-exports of the community course/roadmap/resources builders
 * (app/admin/components/AdminEditor{Course,Roadmap,Resources}Tab.tsx) — same
 * components, same `/api/community/courses|roadmap/*` + `/api/org/resources/*`
 * handlers, same `requireOrgLeader()` guard. `requireOrgLeader()` used to
 * resolve the platform org for an admin ONLY as a fallback when
 * `requireOrgSession()` refused — but `requireOrgSession()` succeeds for ANY
 * account that also leads a real org (e.g. the admin's own account has
 * `role === "BRAND"` because it IS a community/brand org's account, or holds
 * a BrandTeamMember OWNER/MANAGER seat somewhere), so an admin who is ALSO a
 * real org's leader never reached the fallback and silently got THAT org's
 * course/roadmap/resources instead of Ripple's own. See
 * lib/community/auth.ts:requireOrgLeader.
 *
 * The header is only ever a HINT, never a grant — `resolvePlatformOrgForAdmin()`
 * independently re-checks `requireAdmin()` server-side before honouring it, so
 * a non-admin sending this header gains nothing (falls through to the normal
 * org-session resolution, unaffected).
 *
 * TWO PRIOR SHAPES OF THIS SIGNAL WERE FOUND INCOMPLETE BY EXTERNAL REVIEW —
 * both because they tried to carry admin intent ACROSS a real navigation:
 *
 *  1. Round 1 shipped ONLY the pathname check below — correct for the course
 *     and roadmap tabs (which never leave `/admin`) but silent for resource
 *     CREATION, which had no admin surface at all: the one route in was a
 *     link off `/admin` to `/community/resources`.
 *  2. Round 2 tried to carry the signal across that ONE navigation with a
 *     query param appended to the link. That survived exactly one hop: the
 *     moment the admin did anything ELSE on the resources page (open a
 *     folder, follow a breadcrumb, refresh, get redirected after a create),
 *     the param was gone and every following call fell back to
 *     `requireOrgSession()` → whatever org the admin's account also leads.
 *     Worse, `/community/resources` is wrapped by `app/community/layout.tsx`,
 *     which refuses to even RENDER for an admin with no community access at
 *     all and no active impersonation — a query param can't fix a page that
 *     never mounts.
 *
 * THE FIX: resources got its OWN admin tab
 * (app/admin/components/AdminEditorResourcesTab.tsx), exactly like course and
 * roadmap already had. There is no more navigation to carry a signal across —
 * `window.location.pathname` stays `/admin` for the tab's entire lifetime
 * (folder navigation inside `OrgResourcesPage` is local React state, never a
 * route change), so the ORIGINAL pathname check below is sufficient again,
 * survives any number of in-page actions by construction, and sidesteps
 * `CommunityLayout`'s community-access gate entirely (the admin panel has its
 * own, separate auth). Nothing to carry, so nothing left to drop.
 */
export const ADMIN_PLATFORM_SCOPE_HEADER = "x-admin-platform-scope";

/** True when `pathname` is under the admin panel, where these tabs live. */
export function pathnameIsAdminPlatformSurface(
  pathname: string | null | undefined,
): boolean {
  return !!pathname && pathname.startsWith("/admin");
}

/** Client-only: the header to attach to a course/roadmap/org-resource fetch,
 * or `{}` off the admin surface. Spread directly into a `headers` object. */
export function adminPlatformScopeHeader(): Record<string, string> {
  if (typeof window === "undefined") return {};
  return pathnameIsAdminPlatformSurface(window.location.pathname)
    ? { [ADMIN_PLATFORM_SCOPE_HEADER]: "1" }
    : {};
}
