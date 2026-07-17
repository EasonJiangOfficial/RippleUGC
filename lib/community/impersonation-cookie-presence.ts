/**
 * Server-side presence check for the impersonation cookie.
 *
 * Returns whether the `rc_impersonate` cookie is PHYSICALLY present on the
 * request — regardless of signature validity, JWT expiry, or a still-live audit
 * row. This matches EXACTLY what the Edge middleware's read-only mutation block
 * keys on (`assertNotImpersonatingMutation` → `req.cookies.has(IMPERSONATION_COOKIE)`,
 * see lib/community/mutation-guard.ts): a present-but-expired / invalid / ended
 * cookie still 403s EVERY mutation, even though `resolveActingUserId` resolves
 * it as NON-impersonating (its full signature + leader + liveness checks fail).
 *
 * Read surfaces that gate write-controls on a `readOnly` signal must therefore
 * key that signal on cookie PRESENCE, not on a valid impersonation claim — else
 * a stale cookie leaves the controls rendered "live" while the middleware
 * silently rejects the write (the dead-end this closes, codex F4).
 *
 * Server-only: reads `next/headers` `cookies()`, which throws "called outside a
 * request scope" in non-request contexts (unit tests, non-request server code) —
 * treated as "not present" (the same defensive pattern lib/community/acting-user.ts
 * uses to read the cookie).
 */
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";

export async function impersonationCookiePresent(): Promise<boolean> {
  try {
    const { cookies } = await import("next/headers");
    const store = await cookies();
    return store.get(IMPERSONATION_COOKIE) !== undefined;
  } catch {
    return false;
  }
}
