/**
 * Server-side revocation of JWT sessions (#121).
 *
 * ── Why this exists in this shape ────────────────────────────────────────────
 * Completing a password reset used to revoke NOTHING: every session and token
 * the attacker already held kept working. That inverts the point of a reset,
 * whose entire threat model is "my account is compromised, I am resetting to
 * kick the attacker out".
 *
 * The obvious fix — delete the user's session rows — is IMPOSSIBLE here.
 * `lib/auth.ts` configures `session: { strategy: "jwt" }` with NO NextAuth
 * adapter, so a session is a self-contained signed cookie the server never
 * recorded. (`prisma/schema.prisma` does declare a `Session` model, but it is
 * vestigial NextAuth-adapter scaffolding: `prisma.session` is referenced
 * nowhere in the codebase, so deleting from it would revoke exactly nothing
 * while looking like a fix.)
 *
 * A stateless JWT can therefore only be invalidated by a signal the server
 * consults when it validates one. That signal is `User.sessionsValidFrom`,
 * stamped at reset completion and compared here.
 *
 * ── Why `authAt` and not the JWT's own `iat` ────────────────────────────────
 * `iat` looks like the natural "when was this session minted" claim, but
 * NextAuth re-encodes the token on every `/api/auth/session` call, rolling
 * `iat` forward. An attacker's token would refresh its way past any stamp
 * within minutes. `authAt` is written ONCE, at actual sign-in, and never
 * touched again — so it is a stable statement about when credentials were last
 * presented, which is exactly what a revocation cutoff needs to compare.
 */

/**
 * Is a token carrying `authAt` revoked by `sessionsValidFrom`?
 *
 * Pure, and exported separately from the callback so the rule is unit-testable
 * without standing up NextAuth.
 *
 * @param authAtMs         The token's `authAt` claim (ms since epoch).
 * @param sessionsValidFrom The user's revocation stamp, or null/undefined when
 *                          they have never reset.
 */
export function isTokenRevoked(
  authAtMs: unknown,
  sessionsValidFrom: Date | null | undefined,
): boolean {
  // No stamp ⇒ this user has never completed a reset ⇒ nothing is revoked.
  // This is what makes deploying the feature a no-op for every existing
  // session: the column ships NULL for every row, so nobody is logged out.
  if (!sessionsValidFrom) return false;

  // A stamp exists but the token predates the `authAt` claim itself (minted
  // before this deploy). It cannot prove it was issued after the reset, so it
  // is treated as revoked — fail CLOSED, since by construction we only get
  // here for an account that actually asked for its sessions to be killed.
  if (typeof authAtMs !== "number" || !Number.isFinite(authAtMs)) return true;

  // Strictly greater: a token minted in the same millisecond as the stamp is
  // the resetter's own brand-new session, and must survive.
  return sessionsValidFrom.getTime() > authAtMs;
}
