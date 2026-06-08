/**
 * Trusted-device recognition for email-code 2FA (Postgres side).
 *
 * The `rc_device` cookie carries a signed raw deviceId. Here we hash it
 * (SHA-256) and look it up in the TrustedDevice table. A login is "recognized"
 * (skips the 2FA code) when a TrustedDevice row exists for
 * (userId, hashedDeviceId) — i.e. this browser previously passed an email code.
 *
 * Recognition is DEVICE-ONLY: a known device is recognized REGARDLESS of the
 * current request IP. Only a genuinely unrecognized device — no `rc_device`
 * cookie at all, or no matching TrustedDevice row — must pass a fresh code.
 * (Previously a known device from a NEW IP was forced to re-verify; that IP
 * gate has been dropped per the user's request. We still record lastIp/
 * lastSeenAt on the row for information, but the IP no longer gates the
 * recognition decision.)
 *
 * deviceId is hashed at rest so a DB leak can't be replayed as a cookie.
 */
import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";

/** SHA-256 hash of the raw deviceId — what we store/compare in Postgres. */
export function hashDeviceId(rawDeviceId: string): string {
  return createHash("sha256").update(rawDeviceId).digest("hex");
}

export interface DeviceRecognition {
  /** True when a TrustedDevice row exists for this device — skip the code. */
  recognized: boolean;
  /**
   * True when this is a known device arriving from an IP that differs from the
   * one last recorded on its row. Purely informational now — it no longer gates
   * recognition (device-only recognition), but callers may still log it.
   */
  knownDeviceNewIp: boolean;
}

/**
 * Decide whether a (userId, rawDeviceId) pair is recognized. The `ip` is used
 * only to compute the informational `knownDeviceNewIp` flag — it does NOT gate
 * recognition (device-only recognition per the user's request).
 *
 * `rawDeviceId` is null when there is no valid `rc_device` cookie at all —
 * always unrecognized (new device). Fail-closed: any DB error → not recognized
 * (require a code) rather than letting a transient blip wave a login through.
 */
export async function isDeviceRecognized(
  userId: string,
  rawDeviceId: string | null,
  ip: string,
): Promise<DeviceRecognition> {
  if (!rawDeviceId) {
    return { recognized: false, knownDeviceNewIp: false };
  }
  try {
    const row = await prisma.trustedDevice.findUnique({
      where: {
        userId_deviceId: { userId, deviceId: hashDeviceId(rawDeviceId) },
      },
      select: { lastIp: true },
    });
    if (!row) {
      return { recognized: false, knownDeviceNewIp: false };
    }
    // Known device → recognized, regardless of IP. The IP comparison only
    // populates the informational `knownDeviceNewIp` flag.
    const ipDiffers = row.lastIp === null || row.lastIp !== ip;
    return { recognized: true, knownDeviceNewIp: ipDiffers };
  } catch {
    return { recognized: false, knownDeviceNewIp: false };
  }
}

/**
 * Mark a device trusted after a successful 2FA verification. Upserts the
 * (userId, hashedDeviceId) row and refreshes lastIp + lastSeenAt so the next
 * login from the same device+IP is recognized.
 */
export async function trustDevice(
  userId: string,
  rawDeviceId: string,
  ip: string,
): Promise<void> {
  const deviceId = hashDeviceId(rawDeviceId);
  const now = new Date();
  await prisma.trustedDevice.upsert({
    where: { userId_deviceId: { userId, deviceId } },
    update: { lastIp: ip, lastSeenAt: now },
    create: { userId, deviceId, lastIp: ip, lastSeenAt: now },
  });
}

/**
 * Refresh lastSeenAt (and lastIp) for an already-recognized device on a normal
 * login. Best-effort — failure must not block a login that was already allowed.
 * Uses updateMany (no-op when the row is absent) so it never throws on a missing
 * device.
 */
export async function touchDevice(
  userId: string,
  rawDeviceId: string,
  ip: string,
): Promise<void> {
  try {
    await prisma.trustedDevice.updateMany({
      where: { userId, deviceId: hashDeviceId(rawDeviceId) },
      data: { lastIp: ip, lastSeenAt: new Date() },
    });
  } catch {
    // best-effort
  }
}
