import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { establishTrustedDeviceForUser } from "@/lib/auth/establish-device";
import crypto from "crypto";

/**
 * ONE generic failure for every unsuccessful verification.
 *
 * This endpoint is unauthenticated: the only "auth" is the email in the body.
 * It used to answer "No pending verification" (400) for an address it had
 * never seen and "Incorrect code" (400) for a real but unverified account, so
 * anyone could walk a list of addresses and learn which ones are registered
 * with Ripple, one request each, without an account of their own. Same class
 * of bug the resend + forgot-password routes already close, so this matches
 * their shape rather than inventing a third one.
 *
 * Unknown address, known-with-wrong-code, known-with-expired-code and the
 * lost-the-consume-race case now all return this exact object at this exact
 * status. app/verify-email/page.tsx renders one message covering all four,
 * and the always-works resend button is the escape hatch for each.
 */
const GENERIC_FAIL = { error: "Invalid or expired code" } as const;
const genericFail = () => NextResponse.json(GENERIC_FAIL, { status: 400 });

const verifySchema = z.object({
  // Trim + lowercase BEFORE `.email()` — same canonicalization as register,
  // forgot-password and reset-password, so a mixed-case address still finds
  // its (lowercased) row instead of failing to match at all.
  email: z.string().trim().toLowerCase().email(),
  code: z.string().length(6),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = verifySchema.safeParse(body);

    // Per-IP limiter FIRST (mirrors resend-verification). The per-email limiter
    // below only ever slowed enumeration of ONE address; it did nothing against
    // someone walking a list of a thousand. Both count REQUESTS, not accounts,
    // and both run before the user lookup, so a 429 carries no existence signal
    // either way. 20/min leaves room for a real person mistyping a 6-digit code
    // a few times while still making list-walking useless.
    const ipRl = await checkRateLimit(`verify-email:ip:${getClientIp(req)}`, {
      maxRequests: 20,
      windowSec: 60,
      failClosed: true,
    });
    if (!ipRl.allowed) {
      return NextResponse.json(
        { error: `Too many requests. Try again in ${ipRl.retryAfterSec} seconds.` },
        { status: 429 }
      );
    }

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

    // No row, already verified (code cleared), or no code on file — all
    // indistinguishable from a wrong code below.
    if (!user || !user.verificationCode || !user.verificationExpiry) {
      return genericFail();
    }

    if (new Date() > user.verificationExpiry) {
      return genericFail();
    }

    const storedCode = user.verificationCode || "";
    const submittedCode = code || "";
    if (storedCode.length !== submittedCode.length ||
        !crypto.timingSafeEqual(Buffer.from(storedCode), Buffer.from(submittedCode))) {
      return genericFail();
    }

    // Atomic consume: a conditional update that only matches while the code is
    // STILL present + unexpired. Exactly one of N concurrent requests replaying
    // the same valid code wins (count === 1); the rest get the generic failure —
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
      return genericFail();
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
