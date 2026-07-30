/**
 * Password-reset code policy (#121) — shared by /api/auth/forgot-password and
 * /api/auth/reset-password.
 *
 * Lives in lib/ rather than in either route module on purpose: Next.js App
 * Router validates the export surface of a `route.ts`, so exporting constants
 * or helpers from one is a build error. This is also the unit-testable seam.
 *
 * ── Why a cap is required ────────────────────────────────────────────────────
 * The reset code is `randomInt(100000, 1000000).toString()` — six numeric
 * digits, 900,000 possible values, ~19.8 bits of entropy. The only thing
 * standing between an attacker and a guessed code was a 5-requests/60s rate
 * limit, which DELAYS guessing rather than stopping it and resets every
 * minute. This module supplies the missing server-side attempt budget.
 *
 * ── Why the budget is per-ACCOUNT, not per-code ─────────────────────────────
 * Counting per code is trivially defeated: request a new code, get a new
 * counter. The counter therefore lives on the User row and is NOT cleared when
 * forgot-password issues a fresh code — only a successful reset or an expired
 * lockout clears it. That makes the budget span codes, which is the property
 * that actually bounds brute force.
 */

/** Failed submissions tolerated before the pending code is destroyed. */
export const MAX_RESET_CODE_ATTEMPTS = 10;

/**
 * How long an account stays locked out of password reset after the cap is
 * crossed. Bounds an attacker to MAX_RESET_CODE_ATTEMPTS guesses per hour
 * (~240/day) against a 900,000-value space, while a legitimate user who
 * fat-fingers ten codes waits an hour rather than forever.
 *
 * Trade-off, accepted deliberately: an attacker can burn ten wrong guesses to
 * push a victim into a one-hour reset lockout. That is a nuisance, not an
 * account takeover — it blocks only the password-RESET path; normal sign-in,
 * Google OAuth, and an already-authenticated session are untouched.
 */
export const RESET_LOCKOUT_MS = 60 * 60 * 1000;

/**
 * The ONE failure message every reset-password rejection returns.
 *
 * Previously the route distinguished "No pending reset request" (⇒ this
 * address has no account, or no reset in flight) from "Code expired" from
 * "Incorrect code" (⇒ this address DOES have an account with a live code).
 * That is a user-enumeration oracle and it also told an attacker exactly when
 * their guessing budget had been cut off. Every rejection — unknown account,
 * no pending reset, expired code, wrong code, cap exceeded — now returns this
 * string with an identical 400 status.
 */
export const RESET_GENERIC_ERROR = "Invalid or expired reset code";

/** Whether a lockout stamp is currently in force. */
export function isResetLocked(
  lockedUntil: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  return lockedUntil != null && lockedUntil.getTime() > now.getTime();
}

/**
 * Whether this failed attempt count has exhausted the budget.
 *
 * Takes the count AFTER the increment, so `attempts` is how many failures the
 * account has now accumulated.
 */
export function hasExhaustedResetAttempts(attempts: number): boolean {
  return attempts >= MAX_RESET_CODE_ATTEMPTS;
}
