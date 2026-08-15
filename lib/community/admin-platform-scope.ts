/**
 * Shared signal: "this course/roadmap/org-resource request originated from
 * the ADMIN panel's Editor Course / Editor Roadmap tabs", not the leader's
 * own org dashboard.
 *
 * WHY THIS EXISTS (owner bug report, 2026-08-14): those two admin tabs are
 * bare re-exports of the community course/roadmap builder
 * (app/admin/components/AdminEditor{Course,Roadmap}Tab.tsx) — same
 * component, same `/api/community/courses|roadmap/*` + `/api/org/resources/*`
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
 * `window.location.pathname` / `usePathname()`, not a cookie or module-level
 * flag: read FRESH per request and inherently per-tab, so a second browser
 * tab open on the leader's own org at the same time can never be tainted.
 */
export const ADMIN_PLATFORM_SCOPE_HEADER = "x-admin-platform-scope";

/** True when `pathname` is under the admin panel, where these two tabs live. */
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
