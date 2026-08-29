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
import { STAFF_TEAM_ROLE } from "@/lib/org/staff-content-access";

/** `null` to proceed, or the 403 to short-circuit on. */
export function refuseStaffWrite(
  teamRole: string | null | undefined,
): NextResponse | null {
  return teamRole === STAFF_TEAM_ROLE
    ? NextResponse.json({ error: "Org leader access required" }, { status: 403 })
    : null;
}
