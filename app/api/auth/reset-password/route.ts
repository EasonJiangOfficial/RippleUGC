import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { establishTrustedDeviceForUser } from "@/lib/auth/establish-device";
import crypto from "crypto";

const schema = z.object({
  // Trim + lowercase BEFORE `.email()` — same canonicalization as register
  // and forgot-password, so a mixed-case address still finds its (lowercased)
  // row here instead of falling into "No pending reset request".
  email: z.string().trim().toLowerCase().email(),
  code: z.string().length(6),
  newPassword: z.string().min(8, "Password must be at least 8 characters"),
});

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
      return NextResponse.json({ error: "No pending reset request" }, { status: 400 });
    }

    if (new Date() > user.passwordResetExpiry) {
      return NextResponse.json({ error: "Code expired. Please request a new one." }, { status: 400 });
    }

    const storedCode = user.passwordResetCode || "";
    const submittedCode = code || "";
    if (storedCode.length !== submittedCode.length ||
        !crypto.timingSafeEqual(Buffer.from(storedCode), Buffer.from(submittedCode))) {
      return NextResponse.json({ error: "Incorrect code" }, { status: 400 });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);

    // Atomic consume: a conditional update matching only while the reset code is
    // STILL present + unexpired. Exactly one of N concurrent requests replaying
    // the same code wins (count === 1); the rest get "Incorrect code" — so a
    // replay can't reset twice or reach device-trust twice (Codex).
    const consumed = await prisma.user.updateMany({
      where: {
        email,
        passwordResetCode: storedCode,
        passwordResetExpiry: { gt: new Date() },
      },
      data: { passwordHash, passwordResetCode: null, passwordResetExpiry: null },
    });
    if (consumed.count !== 1) {
      return NextResponse.json({ error: "Incorrect code" }, { status: 400 });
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
