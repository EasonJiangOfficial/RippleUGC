import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { establishTrustedDeviceForUser } from "@/lib/auth/establish-device";
import crypto from "crypto";

const verifySchema = z.object({
  // Trim + lowercase BEFORE `.email()` — same canonicalization as register,
  // forgot-password and reset-password, so a mixed-case address still finds
  // its (lowercased) row instead of falling into "No pending verification".
  email: z.string().trim().toLowerCase().email(),
  code: z.string().length(6),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = verifySchema.safeParse(body);

    const rlEmail = parsed.success ? parsed.data.email : undefined;
    const rlKey = `verify-email:${rlEmail || getClientIp(req)}`;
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

    const { email, code } = parsed.data;

    const user = await prisma.user.findUnique({ where: { email } });

    if (!user || !user.verificationCode || !user.verificationExpiry) {
      return NextResponse.json({ error: "No pending verification" }, { status: 400 });
    }

    if (new Date() > user.verificationExpiry) {
      return NextResponse.json({ error: "Code expired. Please sign up again." }, { status: 400 });
    }

    const storedCode = user.verificationCode || "";
    const submittedCode = code || "";
    if (storedCode.length !== submittedCode.length ||
        !crypto.timingSafeEqual(Buffer.from(storedCode), Buffer.from(submittedCode))) {
      return NextResponse.json({ error: "Incorrect code" }, { status: 400 });
    }

    // Atomic consume: a conditional update that only matches while the code is
    // STILL present + unexpired. Exactly one of N concurrent requests replaying
    // the same valid code wins (count === 1); the rest get "Incorrect code" —
    // so a replay can't reach device-trust twice (Codex).
    const consumed = await prisma.user.updateMany({
      where: {
        email,
        verificationCode: storedCode,
        verificationExpiry: { gt: new Date() },
      },
      data: { emailVerified: true, verificationCode: null, verificationExpiry: null },
    });
    if (consumed.count !== 1) {
      return NextResponse.json({ error: "Incorrect code" }, { status: 400 });
    }

    // Ownership of this email is now proven (the user entered the emailed code),
    // so establish this device's trust + 2fa-passed state server-side. The
    // post-registration auto sign-in that immediately follows is then admitted
    // by the credential 2FA gate WITHOUT a redundant emailed code — and crucially
    // this happens inside a flow that proved ownership, NOT a public
    // password-only endpoint. Best-effort: a Redis/DB blip here must not fail the
    // verification (worst case the next sign-in emails a code), so we never throw.
    const res = NextResponse.json({ message: "Email verified" }, { status: 200 });
    try {
      await establishTrustedDeviceForUser(user.id, req, res, getClientIp(req));
    } catch (deviceErr) {
      console.error("[verify-email] establishTrustedDevice failed (non-fatal):", deviceErr);
    }
    return res;
  } catch (err) {
    console.error("[verify-email]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
