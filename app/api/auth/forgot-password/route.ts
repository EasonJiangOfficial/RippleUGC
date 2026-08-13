import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { sendPasswordResetEmail } from "@/lib/notifications";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { isResetLocked } from "@/lib/auth/reset-code-policy";
import { randomInt } from "crypto";

// Trim + lowercase BEFORE `.email()`, same as register's write boundary —
// otherwise a mixed-case address (register now stores `foo@bar.com`) misses
// its own row here and gets the generic "if that email exists" 200,
// silently locking the user out of password reset entirely.
const schema = z.object({ email: z.string().trim().toLowerCase().email() });

export async function POST(req: NextRequest) {
  const rl = await checkRateLimit(`forgot-password:${getClientIp(req)}`, { maxRequests: 3, windowSec: 60, failClosed: true });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Too many requests. Try again in ${rl.retryAfterSec} seconds.` },
      { status: 429 }
    );
  }

  try {
    const body = await req.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid email" }, { status: 400 });
    }

    const { email } = parsed.data;
    const user = await prisma.user.findUnique({ where: { email } });

    // Always return success to avoid user enumeration
    if (!user || !user.emailVerified) {
      return NextResponse.json({ message: "If that email exists, a code was sent" }, { status: 200 });
    }

    // Out of reset attempts (#121). Issuing a fresh code here would undo the
    // cap that /api/auth/reset-password just enforced — the attacker whose
    // guesses destroyed the last code would simply request another one. Return
    // the SAME generic 200 as every other branch so the lockout never becomes
    // an enumeration/lockout-probing oracle.
    if (isResetLocked(user.passwordResetLockedUntil)) {
      return NextResponse.json({ message: "If that email exists, a code was sent" }, { status: 200 });
    }

    const resetCode = randomInt(100000, 1000000).toString();
    const resetExpiry = new Date(Date.now() + 15 * 60 * 1000); // 15 min

    // Dedicated passwordReset* columns — never touch verificationCode /
    // verificationExpiry. Sharing those with email-verify let a re-register
    // silently invalidate an in-flight reset (and vice-versa), and either
    // flow's code structurally satisfied the other's check (#15).
    //
    // Deliberately does NOT reset `passwordResetAttempts` (#121). The failed-
    // attempt budget is per ACCOUNT and spans codes precisely so that an
    // attacker who can request new codes at will cannot refresh their own
    // guessing budget on demand. It is cleared only by a SUCCESSFUL reset, or
    // by a lockout elapsing.
    // A lockout that has ELAPSED is the one moment the budget refills: the
    // account served its cooldown, so clear the stamp and the counter together.
    // (Reaching here means isResetLocked() was false, so a non-null stamp is
    // necessarily in the past.) Without this the first ten typos would cap an
    // honest user out of password reset permanently.
    const lockoutElapsed = user.passwordResetLockedUntil != null;

    await prisma.user.update({
      where: { email },
      data: {
        passwordResetCode: resetCode,
        passwordResetExpiry: resetExpiry,
        ...(lockoutElapsed
          ? { passwordResetAttempts: 0, passwordResetLockedUntil: null }
          : {}),
      },
    });

    try {
      await sendPasswordResetEmail(email, resetCode);
    } catch (sendErr) {
      // The whole provider chain failed (sendEmailNow throws only after
      // retry + fallback). STILL return the same generic 200 below — a
      // distinct error here would only ever fire for existing verified
      // accounts, handing out an enumeration oracle during provider
      // outages (Codex). The user can simply request again; the failure
      // is logged for ops.
      console.error(
        "[forgot-password] failed to send reset code:",
        sendErr instanceof Error ? sendErr.message : sendErr,
      );
    }

    return NextResponse.json({ message: "If that email exists, a code was sent" }, { status: 200 });
  } catch (err) {
    console.error("[forgot-password]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
