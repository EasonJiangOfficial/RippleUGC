/**
 * Signed `rc_device` cookie for email-code 2FA device recognition.
 *
 * The cookie carries a random per-device `deviceId` signed as an HS256 JWT with
 * NEXTAUTH_SECRET — the same secret + `jose` (a NextAuth dependency) used by the
 * impersonation cookie, so no new package or secret is introduced.
 *
 * Why signed (vs. a bare random cookie)? The signature stops a client from
 * forging an arbitrary deviceId to probe the TrustedDevice table; only a
 * deviceId this server minted will verify. The deviceId is ALSO stored hashed
 * (SHA-256) in Postgres (see device.ts), so the cookie value and the DB value
 * are different representations — a DB leak can't reconstruct a valid cookie.
 *
 * Long-lived (400 days, the browser cap for cookies) so a recognized device
 * stays recognized; the actual gate is whether a matching TrustedDevice row +
 * IP exist, not the cookie's mere presence.
 */
import { SignJWT, jwtVerify } from "jose";

/** httpOnly cookie carrying the signed device id. */
export const DEVICE_COOKIE = "rc_device";

/**
 * Cookie lifetime (seconds). 400 days — Chrome caps persistent cookies at 400
 * days, so this is the practical maximum "remember this device" window.
 */
export const DEVICE_COOKIE_MAX_AGE_SEC = 400 * 24 * 60 * 60;

function secretKey(): Uint8Array {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error(
      "NEXTAUTH_SECRET is not set (needed to sign the rc_device cookie)",
    );
  }
  return new TextEncoder().encode(secret);
}

/**
 * Generate a fresh random deviceId. 32 bytes of CSPRNG entropy, hex-encoded —
 * unguessable, so an attacker can't pre-seed a victim's trusted device.
 */
export function generateDeviceId(): string {
  // `crypto` (Node) — these helpers run only in route handlers (Node runtime),
  // never in Edge middleware.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { randomBytes } = require("crypto") as typeof import("crypto");
  return randomBytes(32).toString("hex");
}

/** Sign a deviceId into a compact JWT for the cookie value. */
export async function signDeviceToken(deviceId: string): Promise<string> {
  return new SignJWT({ deviceId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${DEVICE_COOKIE_MAX_AGE_SEC}s`)
    .sign(secretKey());
}

/**
 * Verify + decode an `rc_device` cookie value. Returns the deviceId on success,
 * or `null` if the token is absent, malformed, tampered, or expired. Never
 * throws — callers treat `null` as "no recognized device → require 2FA".
 */
export async function verifyDeviceToken(
  token: string | undefined | null,
): Promise<string | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretKey());
    const { deviceId } = payload as Record<string, unknown>;
    return typeof deviceId === "string" && deviceId.length > 0
      ? deviceId
      : null;
  } catch {
    return null;
  }
}

/** Cookie attributes for setting the `rc_device` cookie on a NextResponse. */
export function deviceCookieOptions(): {
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: string;
  maxAge: number;
} {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: DEVICE_COOKIE_MAX_AGE_SEC,
  };
}
