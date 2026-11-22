/**
 * POST /api/auth/2fa/verify — pre-login step 2 of email-code 2FA.
 *
 * The client calls this with the email, password, and the 6-digit code the user
 * pasted from their email. On success:
 *   1. The device is marked trusted (upsert TrustedDevice for userId + hashed
 *      deviceId, recording the current IP).
 *   2. A short-lived "2fa-passed" Redis flag is set for (userId, deviceId) so
 *      the immediately-following NextAuth signIn is admitted by `authorize`.
 *   3. The signed `rc_device` cookie is (re)issued so future logins from this
 *      browser are recognized.
 * Then it returns { status: "ok" } and the client calls NextAuth signIn (which
 * re-verifies the password independently).
 *
 * Why re-verify the password here? So this endpoint can't be used to trust a
 * device for an account whose password the caller doesn't have — knowing only a
 * leaked code + email must not be enough. Rate-limited per IP and per email; the
 * code itself is single-use and attempt-capped in Redis.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { verifyCredentials } from "@/lib/auth/credentials";
import { normaliseEmail } from "@/lib/email/outbox";
import {
  DEVICE_COOKIE,
  deviceCookieOptions,
  signDeviceToken,
  verifyDeviceToken,
} from "@/lib/auth/device-cookie";
import { trustDevice } from "@/lib/auth/device";
import { verifyCode, setPassedFlag } from "@/lib/auth/two-factor-store";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Code must be 6 digits"),
});

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);

  const rl = await checkRateLimit(`2fa-verify:${ip}`, {
    maxRequests: 20,
    windowSec: 300,
    failClosed: true,
    // Redis down (Railway off): keep metering in memory so an admin can still
    // sign in (lib/rate-limit.ts memoryFallback).
    memoryFallback: true,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Too many requests. Try again in ${rl.retryAfterSec} seconds.` },
      { status: 429 },
    );
  }

  let parsed;
  try {
    parsed = bodySchema.safeParse(await req.json());
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid code" }, { status: 400 });
  }

  const { email, password, code } = parsed.data;

  // Re-verify the password so a leaked code alone can't trust a device.
  // countTowardRateLimit:false — this is the SAME password the user already
  // submitted at /2fa/start moments ago (which counted it). Counting again here
  // would burn a second slot of the ~10/15-min per-email login budget for one
  // genuine login. A `rate_limited` already tripped by start still blocks this
  // call (peek), so the protection is preserved without triple-counting.
  const result = await verifyCredentials(email, password, {
    countTowardRateLimit: false,
  });
  if (!result.ok) {
    if (result.reason === "rate_limited") {
      return NextResponse.json(
        { error: "Too many attempts. Please try again later." },
        { status: 429 },
      );
    }
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 },
    );
  }

  const userId = result.user.id;
  const normEmail = normaliseEmail(email);

  // The deviceId must be the SAME one /2fa/start stored the code under, which
  // lives in the signed cookie start set. No valid cookie → the code can't
  // match any stored entry; treat as expired so the user restarts.
  const rawDeviceId = await verifyDeviceToken(req.cookies.get(DEVICE_COOKIE)?.value);
  if (!rawDeviceId) {
    return NextResponse.json(
      { error: "Your code has expired. Please sign in again." },
      { status: 400 },
    );
  }

  const check = await verifyCode(normEmail, rawDeviceId, code);
  if (check.status !== "ok") {
    if (check.status === "too_many_attempts") {
      return NextResponse.json(
        { error: "Too many incorrect attempts. Please sign in again to get a new code." },
        { status: 429 },
      );
    }
    if (check.status === "expired") {
      return NextResponse.json(
        { error: "Your code has expired. Please sign in again." },
        { status: 400 },
      );
    }
    return NextResponse.json(
      {
        error: "That code is incorrect.",
        attemptsRemaining: check.attemptsRemaining,
      },
      { status: 400 },
    );
  }

  // Correct code → trust this device, set the short-lived pass flag (so the
  // signIn that follows is admitted), and (re)issue the cookie.
  await trustDevice(userId, rawDeviceId, ip);
  await setPassedFlag(userId, rawDeviceId);

  const res = NextResponse.json({ status: "ok" }, { status: 200 });
  res.cookies.set(
    DEVICE_COOKIE,
    await signDeviceToken(rawDeviceId),
    deviceCookieOptions(),
  );
  return res;
}
