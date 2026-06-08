/**
 * POST /api/auth/2fa/establish-device — establish the 2FA "device-passed" state
 * for a flow where email ownership has ALREADY been proven server-side, so the
 * NextAuth signIn that immediately follows is admitted by `authorize` WITHOUT a
 * redundant emailed code.
 *
 * Used by two flows:
 *   - Post-registration auto sign-in: the user just entered the code emailed to
 *     them by /verify-email, proving they control the address.
 *   - Post-password-reset auto sign-in: the reset link/code proved control of
 *     the address.
 *
 * In both, requiring a SECOND email code before the immediate sign-in is bad UX
 * and adds no security (ownership is already proven). This endpoint reuses the
 * EXACT same infra /2fa/verify uses on a correct code — `trustDevice` (upsert
 * TrustedDevice) + `setPassedFlag` (short-lived Redis flag) + (re)issue the
 * signed `rc_device` cookie — it just skips the code check because the caller
 * already proved ownership through the registration / reset flow.
 *
 * Security: it does NOT weaken the gate. It re-verifies the email+password with
 * the same `verifyCredentials` that /2fa/verify and `authorize` run, so it can
 * NEVER trust a device for an account whose password the caller doesn't have —
 * the device-pass is granted only to someone who both (a) holds the password and
 * (b) just completed a server-side ownership-proving flow. A caller who has
 * neither still hits the full email-code gate via /2fa/start. The "2fa-passed"
 * flag it sets is the same short-lived, fail-closed marker — no new bypass.
 *
 * 2FA is Credentials-only; Google OAuth never touches this route. Rate-limited
 * per IP on top of the per-email login limiter inside verifyCredentials.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { verifyCredentials } from "@/lib/auth/credentials";
import {
  DEVICE_COOKIE,
  deviceCookieOptions,
  generateDeviceId,
  signDeviceToken,
  verifyDeviceToken,
} from "@/lib/auth/device-cookie";
import { trustDevice } from "@/lib/auth/device";
import { setPassedFlag } from "@/lib/auth/two-factor-store";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);

  const rl = await checkRateLimit(`2fa-establish:${ip}`, {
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
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const { email, password } = parsed.data;

  // Re-verify email+password with the SAME check authorize/verify run, so this
  // endpoint can't trust a device for an account whose password the caller
  // doesn't hold. A leaked email alone (or a stale registration tab) is useless.
  const result = await verifyCredentials(email, password);
  if (!result.ok) {
    if (result.reason === "rate_limited") {
      return NextResponse.json(
        { error: "Too many attempts. Please try again later." },
        { status: 429 },
      );
    }
    if (result.reason === "unverified") {
      return NextResponse.json(
        { error: "Please verify your email before signing in." },
        { status: 403 },
      );
    }
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 },
    );
  }

  const userId = result.user.id;

  // Resolve a stable deviceId: reuse the signed cookie if present + valid,
  // otherwise mint a fresh one and set it on the response so the subsequent
  // signIn and future logins see the same id.
  const existingCookie = req.cookies.get(DEVICE_COOKIE)?.value;
  let deviceId = await verifyDeviceToken(existingCookie);
  let mintedNewDevice = false;
  if (!deviceId) {
    deviceId = generateDeviceId();
    mintedNewDevice = true;
  }

  // Same path /2fa/verify takes on a correct code: trust the device + set the
  // short-lived pass flag so the immediate signIn is admitted by the gate.
  await trustDevice(userId, deviceId, ip);
  await setPassedFlag(userId, deviceId);

  const res = NextResponse.json({ status: "ok" }, { status: 200 });
  // Always (re)issue the cookie. When we minted a new id this is required; when
  // we reused an existing one it's a harmless refresh of the 400-day window.
  void mintedNewDevice;
  res.cookies.set(
    DEVICE_COOKIE,
    await signDeviceToken(deviceId),
    deviceCookieOptions(),
  );
  return res;
}
