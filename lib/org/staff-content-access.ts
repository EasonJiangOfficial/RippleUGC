/**
 * Org CONTENT access for confined staff seats (VA / EDITOR / HEAD_EDITOR).
 *
 * WHY THIS EXISTS (owner report 2026-08-19): "editors and VAs should have their
 * own dashboards and things shouldn't be gated or locked for them since they're
 * not a creator". A community leader asked their VA to add items to the org's
 * Resources library and Recorded calls, and the VA could not reach either
 * surface at ANY layer:
 *   - the middleware /va|/editor confinement bounced every page and 403'd every
 *     API outside their own workspace, and
 *   - `requireOrgSession` (lib/brand-auth.ts) deliberately refuses a staff seat,
 *     so the org-content APIs 403'd them even with the edge lifted.
 *
 * This module is the ONE place that names the org-content surface, so the
 * middleware gate and the server guard can never drift apart.
 *
 * SCOPE IS DELIBERATELY NARROW: content only. Money, roster, payouts, team
 * management and "view as" stay closed — those guards (`requireOrgManager`,
 * `requireBrandOwner`, `canManageTeamInvites`) re-read the RAW
 * `BrandTeamMember.role` and deny every staff seat regardless of this module.
 *
 * Client-safe: pure string work, no server imports (middleware runs on the edge).
 */

/**
 * The `teamRole` a confined staff seat resolves to on the org-content surfaces.
 * NOT "MANAGER" — every money gate in the app is written `teamRole !== "OWNER"`,
 * so a distinct value keeps staff visibly non-authoritative in logs and in any
 * future gate that switches on the seat.
 */
export const STAFF_TEAM_ROLE = "STAFF" as const;

/**
 * API prefixes a confined staff seat may reach outside its own workspace.
 *
 *   /api/org/resources        — the shared Resources library (folders + items)
 *   /api/community/courses    — Courses AND Recorded calls (one builder, one
 *                               API, discriminated by `kind`)
 *   /api/org/nav-visibility   — which of those content rows the org has
 *                               switched OFF for this seat's role, so the
 *                               /editor and /va shells stop rendering a row
 *                               whose route then answers `<key>_hidden`.
 *                               Returns nav keys only, never settings.
 *
 * Prefix-matched, so the nested upload/multipart/reorder children are covered.
 * Every one of these routes is guarded by `requireOrgLeader({ allowStaff: true })`,
 * which is what actually scopes the request to the staffer's own org. The edge
 * gate (middleware.ts) and that server opt-in read the SAME list: routes here
 * pass `allowStaff: true`, routes outside it must not, and
 * `lib/org/__tests__/staff-content-guard-parity.test.ts` fails the build if the
 * two ever drift.
 */
export const STAFF_ORG_CONTENT_API_PREFIXES = [
  "/api/org/resources",
  "/api/community/courses",
  "/api/org/nav-visibility",
] as const;

/** True when `pathname` is an org-content API a confined staff seat may call. */
export function isStaffOrgContentApi(pathname: string): boolean {
  return STAFF_ORG_CONTENT_API_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/**
 * The `teamRole` a confined staff seat resolves to when the seat it resolved
 * is the RIPPLE PLATFORM ORG's — a self-serve pool editor reading the training
 * material `ensurePlatformEditorSeat` seated them for.
 *
 * SEPARATE FROM {@link STAFF_TEAM_ROLE} BECAUSE READ ≠ WRITE. The 2026-08-19
 * directive lets a REAL employing org's staff "read AND add" that org's
 * content. The platform pool employs nobody's content, so this seat READS the
 * shared library and writes NOTHING — see `refusePlatformStaffWrite` in
 * lib/org/staff-write-guard.ts, which every write verb under
 * {@link STAFF_ORG_CONTENT_API_PREFIXES} must call.
 *
 * Denying the read outright (2026-08-28) was the fail-closed half of that fix
 * and it locked pool editors out of /editor/resources with a bare "Forbidden".
 */
export const PLATFORM_STAFF_TEAM_ROLE = "PLATFORM_STAFF" as const;

/** Either confined staff seat — the two roles that hold no org authority. */
export function isConfinedStaffRole(
  teamRole: string | null | undefined,
): boolean {
  return (
    teamRole === STAFF_TEAM_ROLE || teamRole === PLATFORM_STAFF_TEAM_ROLE
  );
}
