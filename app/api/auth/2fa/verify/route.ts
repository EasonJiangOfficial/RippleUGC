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
 *
 * Per-email metering (Bugbot "unmetered oracle"): the password check is
 * CONDITIONALLY counted against the per-email login limiter, mirroring
 * `authorize`. In the legit funnel /2fa/start already counted this login (a
 * "login-counted" marker / 2fa-passed flag exists for the (userId, deviceId)),
 * so we PEEK to avoid double-counting one login. On a DIRECT hit — calling
 * /2fa/verify without /2fa/start — no marker exists, so we COUNT: a direct
 * password submission must be metered exactly like /2fa/start, leaving no
 * unmetered password-guessing path.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { verifyCredentials, countLoginAttempt } from "@/lib/auth/credentials";
import { normaliseEmail } from "@/lib/email/outbox";
import {
  DEVICE_COOKIE,
  deviceCookieOptions,
  signDeviceToken,
  verifyDeviceToken,
} from "@/lib/auth/device-cookie";
import { trustDevice } from "@/lib/auth/device";
import {
  verifyCode,
  setPassedFlag,
  hasPassedFlag,
  hasLoginCountedMarker,
} from "@/lib/auth/two-factor-store";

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

  // The deviceId must be the SAME one /2fa/start stored the code under, which
  // lives in the signed cookie start set. No valid cookie → the code can't
  // match any stored entry; treat as expired so the user restarts. Resolved
  // FIRST because the metering decision below is keyed by (userId, deviceId).
  const rawDeviceId = await verifyDeviceToken(req.cookies.get(DEVICE_COOKIE)?.value);
  if (!rawDeviceId) {
    return NextResponse.json(
      { error: "Your code has expired. Please sign in again." },
      { status: 400 },
    );
  }

  // Re-verify the password so a leaked code alone can't trust a device. PEEK
  // the per-email login limiter first (countTowardRateLimit:false): this runs
  // the bcrypt compare once and still honours an already-tripped limit, but
  // does not yet record a slot. The metering decision depends on the resolved
  // userId, which only this lookup yields — same chicken-and-egg as `authorize`.
  const result = await verifyCredentials(email, password, {
    countTowardRateLimit: false,
  });
  // Already over the limit (the peek tripped) → deny without recording more.
  if (!result.ok && result.reason === "rate_limited") {
    return NextResponse.json(
      { error: "Too many attempts. Please try again later." },
      { status: 429 },
    );
  }

  // The per-email login limiter is metered exactly once per genuine login flow.
  // CONDITIONAL count (Bugbot finding #1 — "/2fa/verify is an unmetered
  // oracle"): the EARLIER fix peeked unconditionally, so hitting /2fa/verify
  // DIRECTLY (without /2fa/start) let an attacker probe many passwords per email
  // capped only by the looser, IP-rotatable per-IP limiter. We mirror
  // `authorize`:
  //   - Legit funnel: /2fa/start already counted this login's slot and set the
  //     "login-counted" marker (and, if a code was emailed, /2fa/verify is the
  //     next hop) → a fresh marker / 2fa-passed flag for (userId, deviceId) is
  //     present → PEEK (don't count). Counting here would make a full 2FA login
  //     spend two slots (start + verify).
  //   - Direct hit (no /2fa/start): no marker/flag → COUNT, because this IS a
  //     password-submission point and must be metered like /2fa/start.
  // Fail-closed: when we count and the limiter reports over-limit (a close race
  // after the peek), DENY rather than fail open. The marker/flag is only peeked
  // here; it is single-use CONSUMED downstream by `authorize` once the login
  // fully succeeds, so it can't be reused to skip metering on a later attempt.
  const funnelAlreadyCounted = result.ok
    ? (await hasLoginCountedMarker(result.user.id, rawDeviceId)) ||
      (await hasPassedFlag(result.user.id, rawDeviceId))
    : false;
  if (!funnelAlreadyCounted) {
    if (!(await countLoginAttempt(email))) {
      return NextResponse.json(
        { error: "Too many attempts. Please try again later." },
        { status: 429 },
      );
    }
  }

  if (!result.ok) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 },
    );
  }

  const userId = result.user.id;
  const normEmail = normaliseEmail(email);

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
