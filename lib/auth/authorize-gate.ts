/**
 * The 2FA gate enforced inside NextAuth `authorize`.
 *
 * `authorize` runs the password check via the shared `verifyCredentials`. This
 * module adds the SECOND requirement: the credential login must come from a
 * device that is either already trusted (a TrustedDevice row — device-only,
 * any IP) OR that just passed the emailed code (a fresh "2fa-passed" Redis
 * flag set by /2fa/verify). Without this, a caller could skip /2fa/start
 * entirely and call NextAuth signIn directly to bypass the email-code step.
 *
 * The pieces it needs — the raw `rc_device` deviceId and the request IP — are
 * not handed to `authorize` as a parsed cookie map; NextAuth v4 only exposes
 * the raw request `headers`. So we parse the `cookie` header ourselves and read
 * `x-real-ip` the same way the rate limiter does.
 */
import { DEVICE_COOKIE, verifyDeviceToken } from "@/lib/auth/device-cookie";
import { isDeviceRecognized, touchDevice } from "@/lib/auth/device";
import { hasPassedFlag } from "@/lib/auth/two-factor-store";
import { TWO_FACTOR_ENABLED } from "@/lib/feature-flags";

/** Parse a single cookie's value out of a raw `Cookie:` header. */
export function readCookieFromHeader(
  cookieHeader: string | undefined | null,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  // Cookies are `; `-separated `k=v` pairs. The value may itself contain `=`
  // (a JWT does), so split only on the FIRST `=`.
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq);
    if (k === name) {
      return decodeURIComponent(trimmed.slice(eq + 1));
    }
  }
  return null;
}

/** Pull `x-real-ip` from a header bag (string or string[] tolerant). */
export function ipFromHeaders(
  headers: Record<string, unknown> | undefined,
): string {
  if (!headers) return "unknown";
  const raw = headers["x-real-ip"] ?? headers["X-Real-Ip"];
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === "string" && raw[0].trim()) {
    return raw[0].trim();
  }
  return "unknown";
}

/**
 * Decide whether a credential login for `userId` may proceed past the 2FA gate.
 *
 * Returns true when the device is recognized (a trusted row — any IP) OR a
 * fresh 2fa-passed flag exists. Fail-closed: any unexpected error → false (deny)
 * so a Redis/DB blip can't wave an untrusted login through.
 *
 * On a recognized-device pass it refreshes lastSeenAt best-effort.
 */
export async function passesTwoFactorGate(
  userId: string,
  headers: Record<string, unknown> | undefined,
): Promise<boolean> {
  try {
    // 2FA master kill-switch OFF → admit any valid-password login. The emailed
    // second factor is bypassed entirely; credential validation (bcrypt + email-
    // verified + rate limit) already ran upstream in verifyCredentials.
    if (!TWO_FACTOR_ENABLED) return true;

    const cookieHeader =
      (headers?.["cookie"] as string | undefined) ??
      (headers?.["Cookie"] as string | undefined);
    const rawDeviceId = await verifyDeviceToken(
      readCookieFromHeader(cookieHeader, DEVICE_COOKIE),
    );
    const ip = ipFromHeaders(headers);

    // Fast path: device already passed the code in this flow.
    if (rawDeviceId && (await hasPassedFlag(userId, rawDeviceId))) {
      return true;
    }

    const recognition = await isDeviceRecognized(userId, rawDeviceId, ip);
    if (recognition.recognized && rawDeviceId) {
      await touchDevice(userId, rawDeviceId, ip);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
