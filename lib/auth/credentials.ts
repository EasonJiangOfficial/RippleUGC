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

/** The session-shaping fields `authorize` returns to NextAuth on success. */
export interface VerifiedUser {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  role: string;
  adminRole: string;
  /**
   * Scoped admin privileges (lib/admin/capabilities.ts). Carried from sign-in
   * so middleware can tell a partner account from a plain creator before the
   * first periodic role re-check. Raw here; sanitised at every read.
   */
  adminCapabilities: string[];
  onboardingCompleted: boolean;
  orgType: string;
}

export type VerifyCredentialsResult =
  | { ok: true; user: VerifiedUser }
  | { ok: false; reason: "rate_limited" | "invalid" | "unverified" };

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
 * `countTowardRateLimit` (default true) controls whether this call CONSUMES a
 * slot in the per-email `login:{email}` limiter. A single real 2FA login funnels
 * the SAME password through three calls — /2fa/start, /2fa/verify, then NextAuth
 * `authorize` (signIn). If every call consumed a slot, one genuine login would
 * burn 3 of the ~10/15-min budget and users would lock out after ~3 attempts.
 * So only the FIRST, user-initiated call (/2fa/start — the documented step-1 and
 * the only password oracle, returning 401-vs-2fa_required) counts; the two
 * downstream continuations (/2fa/verify, authorize) pass false. They still RUN
 * the limiter as a read (a `rate_limited` already tripped by start still blocks
 * them — see `peekRateLimit` below) but do not add a new entry, so the genuine
 * attempt is metered exactly once while a real brute-force against the oracle
 * (start) stays fully limited at the intended ~10/15min.
 */
export async function verifyCredentials(
  email: string | undefined | null,
  password: string | undefined | null,
  options: { countTowardRateLimit?: boolean } = {},
): Promise<VerifyCredentialsResult> {
  if (!email || !password) return { ok: false, reason: "invalid" };

  const { countTowardRateLimit = true } = options;

  const normEmail = normaliseEmail(email);

  // Redis-backed rate limit (works across all instances). Keyed on the
  // normalised email so case variants share one bucket. fail-closed.
  //
  // Counting calls (start) use the consuming check; continuation calls (verify,
  // authorize) only PEEK so they still honour a limit already tripped by start
  // without each adding a fresh entry (which would triple-count one login).
  const rl = countTowardRateLimit
    ? await checkRateLimit(`login:${normEmail}`, {
        maxRequests: 10,
        windowSec: 900,
        failClosed: true,
      })
    : await peekRateLimit(`login:${normEmail}`, {
        maxRequests: 10,
        windowSec: 900,
        failClosed: true,
      });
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
      adminCapabilities:
        (user as { adminCapabilities?: string[] }).adminCapabilities ?? [],
      onboardingCompleted: user.onboardingCompleted,
      orgType: (user as { orgType?: string }).orgType ?? "BRAND",
    },
  };
}
