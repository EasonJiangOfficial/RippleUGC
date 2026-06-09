/**
 * POST /api/auth/resend-verification — re-issue a registration verification code.
 *
 * Registration emails a 6-digit code that expires in 15 minutes; until now a
 * user whose code email failed or expired was stranded (re-registering was the
 * only path to a fresh code). This endpoint lets the verify screen request a
 * new one. The caller is NOT logged in yet, so the only "auth" is the email in
 * the body — which makes anti-enumeration the whole game:
 *
 *  - ALWAYS returns the same generic 200 body whether the email is unknown,
 *    already verified, or a code was actually sent — mirroring
 *    app/api/auth/forgot-password/route.ts exactly, including the
 *    catch-and-200 when the provider chain fails (a distinct error there
 *    would only ever fire for real unverified accounts, handing out an
 *    enumeration oracle during provider outages).
 *  - Rate-limited hard, fail-closed, BOTH per IP and per email (3/min each).
 *    The email limiter counts requests, not accounts, so it trips identically
 *    for existing and missing addresses — no signal there either.
 *
 * Only unverified accounts get a fresh code (same generation as register:
 * crypto randomInt 6 digits, 15-min expiry) overwriting the stale one, sent
 * via the synchronous sendVerificationEmail chain (Resend→SES + retry).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { sendVerificationEmail } from "@/lib/notifications";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { randomInt } from "crypto";

const schema = z.object({
  // Same canonicalisation as register: trim + lowercase BEFORE `.email()` so
  // the lookup key matches the canonical form register wrote.
  email: z.string().trim().toLowerCase().email(),
});

/** Single source for the generic response so every branch is byte-identical. */
const GENERIC_OK = {
  message: "If that email needs verification, a new code was sent",
} as const;

export async function POST(req: NextRequest) {
  const ipRl = await checkRateLimit(
    `resend-verification:ip:${getClientIp(req)}`,
    { maxRequests: 3, windowSec: 60, failClosed: true },
  );
  if (!ipRl.allowed) {
    return NextResponse.json(
      { error: `Too many requests. Try again in ${ipRl.retryAfterSec} seconds.` },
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

    // Per-email limiter (in addition to per-IP) so a distributed attacker
    // can't hose one inbox from many IPs. Counts requests, not accounts —
    // a 429 here carries no existence signal.
    const emailRl = await checkRateLimit(`resend-verification:email:${email}`, {
      maxRequests: 3,
      windowSec: 60,
      failClosed: true,
    });
    if (!emailRl.allowed) {
      return NextResponse.json(
        { error: `Too many requests. Try again in ${emailRl.retryAfterSec} seconds.` },
        { status: 429 }
      );
    }

    const user = await prisma.user.findUnique({ where: { email } });

    // Always return the same generic 200 to avoid user enumeration.
    if (!user || user.emailVerified) {
      return NextResponse.json(GENERIC_OK, { status: 200 });
    }

    const verificationCode = randomInt(100000, 1000000).toString();
    const verificationExpiry = new Date(Date.now() + 15 * 60 * 1000); // 15 min

    try {
      await prisma.user.update({
        where: { email },
        data: { verificationCode, verificationExpiry },
      });
      await sendVerificationEmail(email, verificationCode);
    } catch (err) {
      // BOTH the code persist and the send live inside one catch → generic
      // 200 regardless. A failed `user.update` previously fell through to
      // the outer 500 — but unknown/already-verified addresses get 200, so
      // a DB blip turned the status gap into an unverified-account
      // existence oracle (Bugbot). Same discipline as the send failure
      // (mirrors forgot-password): log for ops, tell the caller nothing.
      // The user can simply request again.
      console.error(
        "[resend-verification] failed to persist/send verification code:",
        err instanceof Error ? err.message : err,
      );
    }

    return NextResponse.json(GENERIC_OK, { status: 200 });
  } catch (err) {
    console.error("[resend-verification]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
