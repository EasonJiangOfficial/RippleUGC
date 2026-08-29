/**
 * Resources are ADMIN-SET. A confined staff seat READS them, never writes them.
 *
 * Owner, 2026-08-26: *"for editor resources they should be set by an admin, the
 * editor themselves shouldn't be able to set resources"* … *"only view them and
 * download stuff"*. This narrows the 2026-08-19 staff widening (which allowed
 * "read AND add") to read-only.
 *
 * WHY A POST-GUARD CHECK AND NOT `requireOrgLeader()`:
 * `lib/org/__tests__/staff-content-guard-parity.test.ts` requires EVERY
 * `requireOrgLeader` call under `STAFF_ORG_CONTENT_API_PREFIXES` to spell
 * `{ allowStaff: true }` — that constant is one surface shared with the edge
 * gate in middleware.ts, and the GET on this same surface genuinely must admit
 * staff. So the seat is admitted once, then the WRITE verbs refuse it here.
 * Hiding the buttons is not authorization; this is.
 */
import { NextResponse } from "next/server";
import { isConfinedStaffRole } from "@/lib/org/staff-content-access";

/**
 * A 403 when `teamRole` is EITHER confined staff seat (VA / EDITOR / HEAD_EDITOR,
 * collapsed to STAFF by `requireOrgLeader({ allowStaff: true })`, or the
 * read-only PLATFORM_STAFF a pool editor resolves on the Ripple org), or null
 * for a real org authority (OWNER / MANAGER) and the platform admin.
 */
export function refuseStaffResourceWrite(
  teamRole: string | null,
): NextResponse | null {
  if (!isConfinedStaffRole(teamRole)) return null;
  return NextResponse.json(
    {
      error:
        "Resources are managed by your org. You can view and download them, but not change them.",
    },
    { status: 403 },
  );
}
