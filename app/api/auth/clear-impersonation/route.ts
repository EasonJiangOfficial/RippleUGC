/**
 * POST /api/auth/clear-impersonation — delete the caller's own read-only
 * "View as" impersonation cookie (`rc_impersonate`).
 *
 * WHY THIS EXISTS (logout security gap):
 *   NextAuth `signOut()` clears its own session-token cookie but knows nothing
 *   about our custom httpOnly `rc_impersonate` cookie. A community/brand leader
 *   who used "View as" and then logged out would keep a lingering impersonation
 *   cookie in the browser. This endpoint is invoked by `fullLogout()` BEFORE
 *   `signOut()` so the browser ends up with neither the session cookie nor the
 *   impersonation cookie.
 *
 * SECURITY:
 *   This route only DELETES the caller's own cookie (sets it with maxAge 0). It
 *   grants no access and reads no other user's state, so it deliberately
 *   requires no session — an anonymous caller (already logged out, or never
 *   logged in) gets a harmless no-op. This differs from
 *   `app/api/community/impersonate/exit` which also closes the audit row and
 *   therefore gates on `requireSession()`; that route is for an ACTIVE leader
 *   ending a tour, whereas this one must succeed even mid-logout when the
 *   session may already be torn down.
 *
 * The cookie attributes mirror the ones used when the cookie was SET
 * (`buildCookie` in lib/community/impersonation.ts) so the browser reliably
 * matches and overwrites it: same name, path "/", httpOnly, sameSite "lax",
 * and Secure in production.
 */
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { clearAdminImpersonationByCookie } from "@/lib/admin/impersonation";
import { routeHandler } from "@/lib/api/json-boundary";

async function postHandler() {
  const store = await cookies();

  // Overwrite the impersonation cookie with an expired one. maxAge 0 tells the
  // browser to drop it immediately. Attributes must match how it was set.
  store.set({
    name: IMPERSONATION_COOKIE,
    value: "",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });

  // ⛳ AND THE ADMIN ACT-AS COOKIE, WHICH THIS ROUTE USED TO IGNORE.
  //
  // It cleared `rc_impersonate` (the leader's read-only "View as") ONLY, so an
  // admin who was DEMOTED while a full "Log in as" session was open had nowhere
  // to go: `/api/admin/impersonate/exit` and `/api/admin/impersonate/status`
  // both 403 behind the coarse admin wall once the JWT refreshes, and THIS
  // route — the one endpoint that still answered 200 for them — deleted the
  // wrong cookie. The signed `admin_impersonation` cookie then sat in the
  // browser for the rest of its 2 h life (which is what makes the edge
  // confinement bypass reachable) and its `AdminImpersonationSession` row
  // stayed `endedAt: null` permanently.
  //
  // Same no-session rationale the docblock above gives for the first cookie,
  // and it holds harder here: the ONLY effect is revocation.
  const adminClear = await clearAdminImpersonationByCookie();
  if (adminClear) store.set(adminClear.cookie);

  return NextResponse.json({ ok: true });
}

export const POST = routeHandler("auth/clear-impersonation POST", postHandler);
