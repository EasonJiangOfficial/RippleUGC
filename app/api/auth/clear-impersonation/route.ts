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
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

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

  return NextResponse.json({ ok: true });
}

export const POST = withJsonErrorBoundary("auth/clear-impersonation POST", postHandler);
