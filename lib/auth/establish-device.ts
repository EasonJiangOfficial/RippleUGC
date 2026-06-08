/**
 * Server-side trusted-device establishment for flows that have ALREADY proven
 * email ownership.
 *
 * The 2FA gate (lib/auth/authorize-gate.ts) blocks a credential sign-in from a
 * new device/IP unless the device is trusted (TrustedDevice row) OR carries a
 * fresh "2fa-passed" Redis flag. Two flows legitimately want to skip the emailed
 * code because ownership is already proven by a code/token in that same flow:
 *
 *   - Email verification (registration): the user just entered the 6-digit code
 *     emailed to them, proving they control the address.
 *   - Password reset: the reset code proved control of the address.
 *
 * In both, the auto sign-in that immediately follows would otherwise hit the
 * full email-code gate again — bad UX, and redundant since ownership is proven.
 *
 * SECURITY: this is NOT a public route. It is an internal helper called ONLY
 * from those two API handlers, AFTER each has validated its own ownership proof
 * (the verify-email / reset code) server-side. There is deliberately no public
 * endpoint that trusts a device on email+password alone — a stolen password
 * must NOT be enough to skip the device/IP 2FA. The community/normal login keeps
 * the real email-code flow (/2fa/start → /2fa/verify); this helper never touches
 * it.
 *
 * It reuses the EXACT same primitives /2fa/verify uses on a correct code:
 * resolve a stable deviceId from the signed `rc_device` cookie (or mint one),
 * `trustDevice` (upsert TrustedDevice) + `setPassedFlag` (short-lived Redis
 * flag), and (re)issue the signed `rc_device` cookie on the response so the
 * immediate signIn — and future logins from this browser — are recognized.
 */
import type { NextRequest, NextResponse } from "next/server";
import {
  DEVICE_COOKIE,
  deviceCookieOptions,
  generateDeviceId,
  signDeviceToken,
  verifyDeviceToken,
} from "@/lib/auth/device-cookie";
import { trustDevice } from "@/lib/auth/device";
import { setPassedFlag } from "@/lib/auth/two-factor-store";

/**
 * Trust the calling browser's device for `userId` and set the short-lived
 * 2fa-passed flag, then (re)issue the `rc_device` cookie on `res`. Best-effort
 * by contract of its callers: they invoke it AFTER the user is verified/reset
 * and never block the response on its outcome, so a Redis/DB blip degrades to
 * "the next sign-in emails a code", never a lockout.
 *
 * @param userId Owner of the just-proven account.
 * @param req    The incoming request (read the existing rc_device cookie).
 * @param res    The response to set the (re)issued rc_device cookie on.
 * @param ip     Client IP, recorded on the TrustedDevice row for IP matching.
 */
export async function establishTrustedDeviceForUser(
  userId: string,
  req: NextRequest,
  res: NextResponse,
  ip: string,
): Promise<void> {
  // Reuse the signed cookie's deviceId when present + valid; otherwise mint a
  // fresh one so the subsequent signIn and future logins share the same id.
  const existingCookie = req.cookies.get(DEVICE_COOKIE)?.value;
  let deviceId = await verifyDeviceToken(existingCookie);
  if (!deviceId) {
    deviceId = generateDeviceId();
  }

  await trustDevice(userId, deviceId, ip);
  await setPassedFlag(userId, deviceId);

  // Always (re)issue the cookie: required when we minted a new id; a harmless
  // refresh of the 400-day window when we reused an existing one.
  res.cookies.set(
    DEVICE_COOKIE,
    await signDeviceToken(deviceId),
    deviceCookieOptions(),
  );
}
