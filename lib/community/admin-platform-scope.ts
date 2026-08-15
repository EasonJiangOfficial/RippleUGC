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
 *
 * SECOND HOLE (external review, same day): resource CREATION does not happen
 * on `/admin` at all — there is no admin resources tab. The only route in is
 * `OrgResourcePicker`'s "add some to the library" link, which sends the admin
 * OFF `/admin` to `/community/resources` (`components/org/OrgResourcesPage.tsx`).
 * Once there, `pathname` is genuinely `/community/resources` — the pathname
 * check is correctly "false", but the admin's platform-scope INTENT has been
 * lost across that navigation. `ADMIN_PLATFORM_SCOPE_QUERY_PARAM` carries it:
 * the picker appends it to that one link ONLY when rendered on the admin
 * surface, and every fetch `OrgResourcesPage` issues for the rest of that
 * page's lifetime (folder CRUD, link/file create, the presigned upload's
 * sign + confirm legs — but NOT the raw PUT straight to S3, whose signature
 * doesn't cover this header) carries it forward via `adminPlatformScopeHeader()`.
 * Same non-grant invariant as the header: a non-admin who hand-types this
 * query param onto their own `/community/resources` URL gains nothing.
 */
export const ADMIN_PLATFORM_SCOPE_HEADER = "x-admin-platform-scope";
export const ADMIN_PLATFORM_SCOPE_QUERY_PARAM = "adminPlatformScope";

/** True when `pathname` is under the admin panel, where the two tabs live. */
export function pathnameIsAdminPlatformSurface(
  pathname: string | null | undefined,
): boolean {
  return !!pathname && pathname.startsWith("/admin");
}

/** True when the CURRENT url carries the query-param carry-through signal
 * (set only by a link generated from the admin surface — see above). */
export function searchIsAdminPlatformSurface(
  search: string | null | undefined,
): boolean {
  if (!search) return false;
  return new URLSearchParams(search).get(ADMIN_PLATFORM_SCOPE_QUERY_PARAM) === "1";
}

/** Client-only: the header to attach to a course/roadmap/org-resource fetch,
 * or `{}` off the admin surface. Spread directly into a `headers` object.
 * Checks BOTH signals — the admin tabs themselves (pathname) and a page
 * reached FROM them across a real navigation (query param). */
export function adminPlatformScopeHeader(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const onAdminSurface =
    pathnameIsAdminPlatformSurface(window.location.pathname) ||
    searchIsAdminPlatformSurface(window.location.search);
  return onAdminSurface ? { [ADMIN_PLATFORM_SCOPE_HEADER]: "1" } : {};
}

/** Append the query-param carry-through signal to `href` when currently on
 * the admin surface — for a link that navigates OFF the admin tabs to a page
 * (like `/community/resources`) that needs to keep resolving the platform org. */
export function withAdminPlatformScopeParam(
  href: string,
  pathname: string | null | undefined,
): string {
  if (!pathnameIsAdminPlatformSurface(pathname)) return href;
  const sep = href.includes("?") ? "&" : "?";
  return `${href}${sep}${ADMIN_PLATFORM_SCOPE_QUERY_PARAM}=1`;
}
