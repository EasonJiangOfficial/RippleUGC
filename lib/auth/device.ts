/**
 * Trusted-device recognition for email-code 2FA (Postgres side).
 *
 * The `rc_device` cookie carries a signed raw deviceId. Here we hash it
 * (SHA-256) and look it up in the TrustedDevice table. A login is "recognized"
 * (skips the 2FA code) when a TrustedDevice row exists for
 * (userId, hashedDeviceId) — DEVICE-ONLY recognition.
 *
 * Per the owner's spec — "only new devices need to do it, not a new login
 * every time" — a known device is recognized from ANY IP. The original
 * IP-equality requirement re-challenged the same laptop on every network
 * change (phone hotspots, cafe wifi, ISP rotation), which read as "a code on
 * every login". IPs are still recorded (lastIp) and a known-device-new-IP
 * login is surfaced via `knownDeviceNewIp` for audit/notification use; it no
 * longer forces a code.
 *
 * deviceId is hashed at rest so a DB leak can't be replayed as a cookie; the
 * cookie itself is httpOnly + signed, so trusting the device alone matches
 * the standard "remember this device" model.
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
   * True when the trusted row exists but the IP differs from lastIp.
   * Informational only (audit / future "new location" notification) — it no
   * longer blocks recognition.
   */
  knownDeviceNewIp: boolean;
}

/**
 * Decide whether a (userId, rawDeviceId, ip) tuple is recognized.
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
    // Known device → recognized, whatever the IP. The IP delta is surfaced
    // for audit only (owner: only NEW devices get the emailed code).
    const ipMatches = row.lastIp !== null && row.lastIp === ip;
    return { recognized: true, knownDeviceNewIp: !ipMatches };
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
