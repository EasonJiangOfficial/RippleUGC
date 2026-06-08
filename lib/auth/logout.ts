/**
 * Client-safe full-logout helper.
 *
 * THE GAP THIS CLOSES:
 *   NextAuth `signOut()` clears its OWN session-token cookie (the
 *   `next-auth.session-token` / `__Secure-next-auth.session-token` httpOnly
 *   cookie configured in lib/auth.ts) — that part already works. What it does
 *   NOT clear is our custom httpOnly `rc_impersonate` "View as" cookie. So a
 *   community/brand leader who used impersonation and then hit "Log Out" kept a
 *   lingering impersonation cookie after logout.
 *
 *   `fullLogout()` fixes that by FIRST asking the server to delete the
 *   impersonation cookie (`POST /api/auth/clear-impersonation`, which sets it
 *   with maxAge 0) and THEN calling NextAuth `signOut()`. After this runs the
 *   browser has neither the session cookie nor `rc_impersonate`.
 *
 * ORDERING (important): the impersonation cookie is cleared BEFORE `signOut()`.
 *   `signOut()` triggers a navigation to `callbackUrl`, which can abort
 *   in-flight requests; doing the cookie clear first (and awaiting it) makes the
 *   removal deterministic. The clear is best-effort — a network failure must
 *   never block the user from logging out, so we swallow its error and still
 *   proceed to `signOut()` (which clears the session that actually authorizes
 *   anything).
 *
 * CLIENT-SAFETY: this module imports only `next-auth/react` (browser build) and
 *   uses `fetch`. It does NOT import the `@/lib/community` barrel (which would
 *   pull Prisma/server code into the client bundle). The impersonation cookie
 *   NAME is not needed here — the server endpoint owns it.
 */
import { signOut } from "next-auth/react";

/** Path of the dedicated endpoint that deletes the caller's `rc_impersonate`. */
export const CLEAR_IMPERSONATION_PATH = "/api/auth/clear-impersonation";

export interface FullLogoutOptions {
  /** Where NextAuth redirects after sign-out. Defaults to the landing page. */
  callbackUrl?: string;
}

/**
 * Fully log the user out: clear the custom impersonation cookie server-side,
 * then run NextAuth `signOut()` (which clears the session-token cookie and
 * redirects to `callbackUrl`).
 */
export async function fullLogout(
  options: FullLogoutOptions = {},
): Promise<void> {
  const { callbackUrl = "/" } = options;

  // 1. Clear `rc_impersonate` first. Best-effort: never block logout on it.
  try {
    await fetch(CLEAR_IMPERSONATION_PATH, {
      method: "POST",
      // Same-origin cookies must ride along so the server can overwrite them.
      credentials: "same-origin",
    });
  } catch {
    // Network/abort errors are non-fatal — the session sign-out below is what
    // actually revokes access; the stale impersonation cookie is inert without
    // a valid session anyway.
  }

  // 2. Clear the NextAuth session cookie and redirect.
  await signOut({ callbackUrl });
}
