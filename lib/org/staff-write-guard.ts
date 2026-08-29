/**
 * WRITE refusal for a CONFINED STAFF seat (VA / EDITOR / HEAD_EDITOR) on the
 * org-content surfaces.
 *
 * WHY THIS IS A POST-GUARD CHECK AND NOT A `requireOrgLeader` OPTION:
 * `lib/org/__tests__/staff-content-guard-parity.test.ts` derives its
 * expectation from `STAFF_ORG_CONTENT_API_PREFIXES` and REQUIRES every route
 * under `/api/org/resources` and `/api/community/courses` to spell
 * `requireOrgLeader({ allowStaff: true })` — GET and DELETE alike. So the seat
 * is necessarily ADMITTED by the resolver; the only place a destructive verb
 * can refuse it is here, after the guard has run.
 *
 * WHAT IT CLOSES: `requireOrgLeader({ allowStaff: true })` falls back to
 * `requireOrgStaffSession()`, which resolves the caller's OLDEST confined seat
 * and returns `teamRole === "STAFF"`. For a self-serve pool editor that seat is
 * minted on the RIPPLE PLATFORM org (`ensurePlatformEditorSeat`) — the org that
 * owns the editor-training Course rows. No course route inspected `teamRole`,
 * so the lowest-privilege seat on the platform could PATCH or DELETE the very
 * curriculum it is required to watch, cascading its modules, lessons and S3
 * objects. Same shape for a customer org's VA against that org's Courses /
 * Recorded-calls library.
 *
 * WHAT IT DELIBERATELY DOES NOT CLOSE: the owner directive of 2026-08-19 is
 * that staff "should be able to read AND add" org content. So this is called on
 * the verbs that REWRITE or DESTROY an existing row, not on reads and not on
 * plain creation. A caller that needs to admit staff to such a write needs its
 * own explicit, commented allowance — not a hole here.
 */
import { NextResponse } from "next/server";
import {
  PLATFORM_STAFF_TEAM_ROLE,
  isConfinedStaffRole,
} from "@/lib/org/staff-content-access";

/**
 * `null` to proceed, or the 403 to short-circuit on.
 *
 * Refuses BOTH confined seats — a real employing org's `STAFF` and the
 * platform pool's read-only `PLATFORM_STAFF`. Use on the verbs that REWRITE or
 * DESTROY an existing row.
 */
export function refuseStaffWrite(
  teamRole: string | null | undefined,
): NextResponse | null {
  return isConfinedStaffRole(teamRole)
    ? NextResponse.json(
        {
          error:
            "Only an owner or manager of this organisation can change this.",
        },
        { status: 403 },
      )
    : null;
}

/**
 * The NARROWER half: refuse only the RIPPLE PLATFORM pool seat, leaving a real
 * employing org's staff free to add content (owner directive 2026-08-19,
 * "read AND add").
 *
 * WHY IT IS SEPARATE FROM {@link refuseStaffWrite}: the creation verbs under
 * `/api/community/courses` are deliberately open to a customer org's VA or
 * editor. What must never happen is a self-serve pool editor authoring inside
 * the RIPPLE org — `ensurePlatformEditorSeat` gives every approved editor a
 * seat there, so that one shared tenant holds the editor-training curriculum
 * they are seated to WATCH, and one editor's write is every editor's write.
 *
 * `requireOrgLeader` used to refuse that seat outright, which also took the
 * READ away and left /editor/resources showing a bare "Forbidden" (2026-08-29).
 * Read is now admitted at the resolver and refused HERE instead, so the seat
 * keeps exactly the reach it was minted for.
 *
 * ⚠️ EVERY non-GET handler under `STAFF_ORG_CONTENT_API_PREFIXES` must call
 * this or {@link refuseStaffWrite}. Enforced by
 * lib/org/__tests__/staff-content-write-guard-parity.test.ts.
 */
export function refusePlatformStaffWrite(
  teamRole: string | null | undefined,
): NextResponse | null {
  return teamRole === PLATFORM_STAFF_TEAM_ROLE
    ? NextResponse.json(
        {
          error:
            "Ripple's own training material is read-only for editors. You can open and download it, but not change it.",
        },
        { status: 403 },
      )
    : null;
}
