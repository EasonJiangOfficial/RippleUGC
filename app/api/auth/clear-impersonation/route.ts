/**
 * POST /api/auth/clear-impersonation — delete the caller's own read-only
 * preview cookies (`rc_impersonate`, `rc_preview_role`, `rc_student_view`).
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
 *   Discarding the browser's own cookies grants no access and requires no
 *   session, so recovery also works mid-logout. Signed read-only preview audit
 *   rows are revoked best-effort only when owned by the actual session actor;
 *   malformed cookies cause no audit writes. The existing admin act-as cookie
 *   keeps its separate signed-claim revocation helper. Cookie clearing must
 *   still succeed when the preview is invalid or its audit DB is unavailable.
 *
 * The cookie attributes mirror the ones used when the cookie was SET
 * (`buildCookie` in lib/community/impersonation.ts) so the browser reliably
 * matches and overwrites it: same name, path "/", httpOnly, sameSite "lax",
 * and Secure in production.
 */
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { READ_ONLY_PREVIEW_COOKIES, revokeOwnPreviewAudits } from "@/lib/community/clear-preview-cookies";
import { clearAdminImpersonationByCookie } from "@/lib/admin/impersonation";
import { routeHandler } from "@/lib/api/json-boundary";

async function postHandler() {
  const store = await cookies();

  const raw = Object.fromEntries(READ_ONLY_PREVIEW_COOKIES.map((name) => [name, store.get(name)?.value]));
  // Revocation is best-effort, but an invalid/expired cookie must never trap
  // this browser. No session is required to discard its own cookies.
  await revokeOwnPreviewAudits(raw).catch(() => undefined);
  for (const name of READ_ONLY_PREVIEW_COOKIES) {
    store.set({ name, value: "", httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0 });
  }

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
