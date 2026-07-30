import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { establishTrustedDeviceForUser } from "@/lib/auth/establish-device";
import {
  RESET_GENERIC_ERROR,
  RESET_LOCKOUT_MS,
  hasExhaustedResetAttempts,
  isResetLocked,
} from "@/lib/auth/reset-code-policy";
import crypto from "crypto";

const schema = z.object({
  // Trim + lowercase BEFORE `.email()` — same canonicalization as register
  // and forgot-password, so a mixed-case address still finds its (lowercased)
  // row here instead of falling into a spurious rejection.
  email: z.string().trim().toLowerCase().email(),
  code: z.string().length(6),
  newPassword: z.string().min(8, "Password must be at least 8 characters"),
});

/**
 * The single rejection every failure path returns (#121).
 *
 * Callers MUST NOT vary the status, the body, or the observable side effects by
 * reason — "no such account", "no reset in flight", "expired", "wrong code"
 * and "out of attempts" are all indistinguishable to the client. Anything else
 * is a user-enumeration oracle and tells an attacker when their budget ran out.
 */
function genericFailure() {
  return NextResponse.json({ error: RESET_GENERIC_ERROR }, { status: 400 });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = schema.safeParse(body);

    const rlEmail = parsed.success ? parsed.data.email : undefined;
    const rlKey = `reset-password:${rlEmail || getClientIp(req)}`;
    const rl = await checkRateLimit(rlKey, { maxRequests: 5, windowSec: 60, failClosed: true });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: `Too many requests. Try again in ${rl.retryAfterSec} seconds.` },
        { status: 429 }
      );
    }

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }

    const { email, code, newPassword } = parsed.data;
    const user = await prisma.user.findUnique({ where: { email } });

    // passwordReset* only — an email-verification code in verificationCode
    // must NEVER satisfy a password reset (#15).
    if (!user || !user.passwordResetCode || !user.passwordResetExpiry) {
      return genericFailure();
    }

    // Out of attempts: the code was already destroyed when the cap was crossed,
    // so this is belt-and-braces — but it also stops the counter being driven
    // further and keeps the response uniform.
    if (isResetLocked(user.passwordResetLockedUntil)) {
      return genericFailure();
    }

    if (new Date() > user.passwordResetExpiry) {
      return genericFailure();
    }

    // Constant-time comparison. The length pre-check is required (timingSafeEqual
    // THROWS on unequal lengths) and leaks nothing: the schema pins the submitted
    // code to exactly 6 chars and every issued code is 6 digits.
    const storedCode = user.passwordResetCode;
    const submittedCode = code;
    const codeMatches =
      storedCode.length === submittedCode.length &&
      crypto.timingSafeEqual(Buffer.from(storedCode), Buffer.from(submittedCode));

    if (!codeMatches) {
      // Count the failure BEFORE responding, atomically. `increment` (not a
      // read-modify-write) so N concurrent guesses cost N attempts rather than
      // collapsing into one — that race is exactly how a cap gets bypassed.
      // Best-effort: a DB blip must not turn a wrong guess into a 500 that
      // distinguishes itself from the generic rejection.
      try {
        const { passwordResetAttempts } = await prisma.user.update({
          where: { id: user.id },
          data: { passwordResetAttempts: { increment: 1 } },
          select: { passwordResetAttempts: true },
        });

        if (hasExhaustedResetAttempts(passwordResetAttempts)) {
          // INVALIDATE the code outright — not a delay. After this the correct
          // value is worthless, so an attacker who eventually guesses it has
          // nothing to spend it on. The lockout additionally stops
          // forgot-password handing out a replacement immediately.
          await prisma.user.update({
            where: { id: user.id },
            data: {
              passwordResetCode: null,
              passwordResetExpiry: null,
              passwordResetLockedUntil: new Date(Date.now() + RESET_LOCKOUT_MS),
            },
          });
        }
      } catch (attemptErr) {
        console.error("[reset-password] failed to record attempt:", attemptErr);
      }

      return genericFailure();
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);

    // Atomic consume: a conditional update matching only while the reset code is
    // STILL present + unexpired. Exactly one of N concurrent requests replaying
    // the same code wins (count === 1); the rest get the generic rejection — so a
    // replay can't reset twice or reach device-trust twice (Codex).
    //
    // `sessionsValidFrom` is stamped in THIS SAME conditional update (#121). It
    // is what actually kicks the attacker out: this app is stateless-JWT with no
    // adapter, so there are no session rows to delete — the `jwt` callback
    // compares this stamp against each token's `authAt` claim and refuses every
    // token minted earlier. Stamping it here rather than in a follow-up write
    // means a reset can never half-apply (new password live, old sessions still
    // valid). The attempt counter and lockout are cleared on success.
    const consumed = await prisma.user.updateMany({
      where: {
        email,
        passwordResetCode: storedCode,
        passwordResetExpiry: { gt: new Date() },
      },
      data: {
        passwordHash,
        passwordResetCode: null,
        passwordResetExpiry: null,
        passwordResetAttempts: 0,
        passwordResetLockedUntil: null,
        sessionsValidFrom: new Date(),
      },
    });
    if (consumed.count !== 1) {
      return genericFailure();
    }

    // Revoke the durable "remember me" artifact. A TrustedDevice row lets a
    // browser skip the emailed 2FA code for the life of a 400-day cookie, so an
    // attacker who established one keeps a standing bypass across the reset.
    // Dropped for EVERY device, BEFORE re-trusting the resetter's own browser
    // below — the reverse order would delete the row they just earned.
    // Best-effort, like the establish call: a blip must not fail a reset whose
    // password change has already committed.
    try {
      await prisma.trustedDevice.deleteMany({ where: { userId: user.id } });
    } catch (revokeErr) {
      console.error("[reset-password] trusted-device revocation failed:", revokeErr);
    }

    // The reset code just proved ownership of this email server-side, so
    // establish this device's trust + 2fa-passed state. The post-reset auto
    // sign-in is then admitted by the credential 2FA gate WITHOUT a redundant
    // emailed code — established inside a flow that proved ownership (the reset
    // TOKEN), not a public password-only endpoint. Best-effort: a blip here must
    // not fail the reset (worst case the next sign-in emails a code).
    const res = NextResponse.json({ message: "Password reset successful" }, { status: 200 });
    try {
      await establishTrustedDeviceForUser(user.id, req, res, getClientIp(req));
    } catch (deviceErr) {
      console.error("[reset-password] establishTrustedDevice failed (non-fatal):", deviceErr);
    }
    return res;
  } catch (err) {
    console.error("[reset-password]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
