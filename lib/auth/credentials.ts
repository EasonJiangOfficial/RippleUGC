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
import { checkRateLimit } from "@/lib/rate-limit";
import { normaliseEmail } from "@/lib/email/outbox";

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
 */
export async function verifyCredentials(
  email: string | undefined | null,
  password: string | undefined | null,
): Promise<VerifyCredentialsResult> {
  if (!email || !password) return { ok: false, reason: "invalid" };

  const normEmail = normaliseEmail(email);

  // Redis-backed rate limit (works across all instances). Keyed on the
  // normalised email so case variants share one bucket. fail-closed.
  const rl = await checkRateLimit(`login:${normEmail}`, {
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
      onboardingCompleted: user.onboardingCompleted,
      orgType: (user as { orgType?: string }).orgType ?? "BRAND",
    },
  };
}
