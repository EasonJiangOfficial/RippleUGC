/**
 * Shared email+password verification.
 *
 * Extracted from NextAuth's `authorize` so the pre-login 2FA route
 * (/api/auth/2fa/start) and `authorize` itself run the EXACT same credential
 * check — same rate limit, same email-verified gate, same bcrypt compare — and
 * can never drift apart (e.g. start admitting a login the gate would reject).
 *
 * Returns a discriminated result rather than throwing so both callers can map
 * it to their own response shape (null for NextAuth, JSON for the route).
 */
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, peekRateLimit } from "@/lib/rate-limit";
import { normaliseEmail } from "@/lib/email/outbox";

/**
 * Per-email login limiter config. Kept here as the single source of truth so
 * every caller (verifyCredentials' consume/peek, and the standalone
 * countLoginAttempt) uses the exact same key and window — they can never drift.
 */
const LOGIN_RL = { maxRequests: 10, windowSec: 900, failClosed: true } as const;

/** The login limiter key for an already-normalised email. */
function loginRlKey(normEmail: string): string {
  return `login:${normEmail}`;
}

/** The session-shaping fields `authorize` returns to NextAuth on success. */
export interface VerifiedUser {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  role: string;
  adminRole: string;
  onboardingCompleted: boolean;
  orgType: string;
}

export type VerifyCredentialsResult =
  | { ok: true; user: VerifiedUser }
  | { ok: false; reason: "rate_limited" | "invalid" | "unverified" };

/** Options controlling verifyCredentials' rate-limit interaction. */
export interface VerifyCredentialsOptions {
  /**
   * Whether this call should CONSUME a slot of the per-email login limiter.
   *
   * - `true` (default) — record one attempt against the limiter. This is the
   *   metering point for /api/auth/2fa/start and /api/auth/2fa/verify, and for
   *   any login that did NOT already count.
   * - `false` — PEEK only: still honour an already-tripped limit (returns
   *   `rate_limited` when over), but do not record a new attempt. NextAuth
   *   `authorize` uses this for a login whose count was already spent at
   *   /2fa/start (a fresh 2fa-passed flag is present), so the same login is
   *   never metered twice.
   *
   * Either way the limiter is fail-closed: a Redis outage denies the login.
   */
  countTowardRateLimit?: boolean;
}

/**
 * Consume exactly one slot of the per-email login limiter for `email`.
 * Exposed so NextAuth `authorize` can meter a direct (no-/2fa/start) login at
 * the password-submission point using the SAME key + window verifyCredentials
 * uses — without re-running the bcrypt compare. Returns whether the attempt was
 * within the limit (callers that already peeked may ignore the result).
 */
export async function countLoginAttempt(
  email: string | undefined | null,
): Promise<boolean> {
  if (!email) return true;
  const rl = await checkRateLimit(loginRlKey(normaliseEmail(email)), LOGIN_RL);
  return rl.allowed;
}

/**
 * Verify an email/password pair.
 *
 *  - `rate_limited` — the per-email login limiter tripped (fail-closed).
 *  - `invalid`      — missing fields, unknown user, no password set, or a bad
 *                     password. Deliberately NOT distinguished to the caller so
 *                     the UI shows one generic "invalid email or password".
 *  - `unverified`   — correct-shaped account but email not yet verified.
 *
 * Email is normalised (trim+lowercase) before the lookup so case/whitespace
 * variants resolve to the same row — matching the register write boundary.
 *
 * `countTowardRateLimit` (default true) chooses between consuming a limiter
 * slot and merely peeking it — see {@link VerifyCredentialsOptions}.
 */
export async function verifyCredentials(
  email: string | undefined | null,
  password: string | undefined | null,
  { countTowardRateLimit = true }: VerifyCredentialsOptions = {},
): Promise<VerifyCredentialsResult> {
  if (!email || !password) return { ok: false, reason: "invalid" };

  const normEmail = normaliseEmail(email);

  // Redis-backed rate limit (works across all instances). Keyed on the
  // normalised email so case variants share one bucket. fail-closed. Consume a
  // slot unless the caller only wants to honour an already-tripped limit
  // (peek) because this login was already counted elsewhere.
  const rl = countTowardRateLimit
    ? await checkRateLimit(loginRlKey(normEmail), LOGIN_RL)
    : await peekRateLimit(loginRlKey(normEmail), LOGIN_RL);
  if (!rl.allowed) return { ok: false, reason: "rate_limited" };

  const user = await prisma.user.findUnique({ where: { email: normEmail } });
  if (!user || !user.passwordHash) return { ok: false, reason: "invalid" };
  if (!user.emailVerified) return { ok: false, reason: "unverified" };

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) return { ok: false, reason: "invalid" };

  return {
    ok: true,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      image: user.image,
      role: user.role,
      adminRole: (user as { adminRole?: string }).adminRole ?? "USER",
      onboardingCompleted: user.onboardingCompleted,
      orgType: (user as { orgType?: string }).orgType ?? "BRAND",
    },
  };
}
