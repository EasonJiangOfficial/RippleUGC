/**
 * POST /api/auth/2fa/start — pre-login step 1 of email-code 2FA.
 *
 * Flow (client calls this BEFORE NextAuth signIn):
 *   1. Verify email+password via the shared `verifyCredentials` (same check
 *      NextAuth `authorize` runs — they can't drift).
 *   2. Resolve a stable deviceId: read the signed `rc_device` cookie, or mint a
 *      fresh one and set it on the response (so start + verify agree on it).
 *   3. Decide recognition (trusted device row exists — device-only, regardless
 *      of IP). Only a genuinely unrecognized device (no cookie / no row) needs
 *      a code.
 *      - Recognized → { status: "ok" }; client proceeds straight to signIn.
 *      - Not        → generate a 6-digit code, store it hashed in Redis
 *                     (~10-min TTL, keyed by email+deviceId), email it via
 *                     Resend, return { status: "2fa_required" }.
 *
 * 2FA is scoped to the Credentials provider only — Google OAuth never hits this
 * route. Rate-limited per IP (reusing the Redis limiter) on top of the
 * per-email login limiter inside verifyCredentials.
 *
 * Security: the response NEVER reveals whether the email/password was actually
 * valid in a way an attacker can use to enumerate accounts — `invalid`
 * credentials get a generic 401, and a never-registered email simply yields
 * `invalid` too. The code is never logged or returned.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { verifyCredentials } from "@/lib/auth/credentials";
import { normaliseEmail } from "@/lib/email/outbox";
import {
  DEVICE_COOKIE,
  deviceCookieOptions,
  generateDeviceId,
  signDeviceToken,
  verifyDeviceToken,
} from "@/lib/auth/device-cookie";
import { isDeviceRecognized, touchDevice } from "@/lib/auth/device";
import { generateCode } from "@/lib/auth/two-factor";
import { storeCode, setLoginCountedMarker } from "@/lib/auth/two-factor-store";
import { sendTwoFactorCodeEmail } from "@/lib/email/two-factor";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);

  // Per-IP limiter on top of the per-email limiter inside verifyCredentials.
  const rl = await checkRateLimit(`2fa-start:${ip}`, {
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
    // invalid — generic, no account enumeration.
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 },
    );
  }

  const userId = result.user.id;
  const normEmail = normaliseEmail(email);

  // Resolve a stable deviceId. Reuse the signed cookie if present + valid;
  // otherwise mint a new one and set it on the response so /2fa/verify and the
  // subsequent signIn see the same id.
  const existingCookie = req.cookies.get(DEVICE_COOKIE)?.value;
  let deviceId = await verifyDeviceToken(existingCookie);
  let mintedNewDevice = false;
  if (!deviceId) {
    deviceId = generateDeviceId();
    mintedNewDevice = true;
  }

  const recognition = await isDeviceRecognized(userId, deviceId, ip);

  // Helper to attach a freshly-minted device cookie when needed.
  const attachDeviceCookie = async (res: NextResponse): Promise<NextResponse> => {
    if (mintedNewDevice && deviceId) {
      res.cookies.set(DEVICE_COOKIE, await signDeviceToken(deviceId), deviceCookieOptions());
    }
    return res;
  };

  // This route already consumed exactly one per-email login slot via the
  // default (counting) verifyCredentials above. Mark (userId, deviceId) as
  // "login-counted" so the NextAuth signIn that follows does NOT count a second
  // slot for the same login. This is essential for the RECOGNIZED path: it sets
  // NO 2fa-passed flag (no /2fa/verify), so without this marker `authorize`
  // would see no flag and double-count. Set on BOTH counting branches — but the
  // unrecognized branch sets it only AFTER the email send succeeds (see below).

  if (recognition.recognized) {
    // Known device (device-only, any IP) → no code. Refresh lastIp/lastSeenAt
    // best-effort so the row reflects the most recent login. The client
    // proceeds straight to signIn here, so set the marker now (this branch has
    // no email-send step that could fail and strand a stale marker).
    await setLoginCountedMarker(userId, deviceId);
    await touchDevice(userId, deviceId, ip);
    return attachDeviceCookie(
      NextResponse.json({ status: "ok" }, { status: 200 }),
    );
  }

  // Genuinely unrecognized (no cookie / no trusted row) → email a code.
  const code = generateCode();
  await storeCode(normEmail, deviceId, code);

  try {
    await sendTwoFactorCodeEmail(result.user.email, code);
  } catch (err) {
    // Don't leak why; log without the code. Bugbot finding #3: we have NOT set
    // the login-counted marker yet, so a 502 here leaves no stale marker. The
    // per-email slot stays spent (a password WAS submitted — the oracle is
    // metered), but the next genuine attempt won't be wrongly skipped: with no
    // marker, the downstream signIn / a /2fa/verify retry meters normally.
    console.error("[2fa/start] failed to send code email:", err instanceof Error ? err.message : err);
    return attachDeviceCookie(
      NextResponse.json(
        { error: "Could not send your code. Please try again." },
        { status: 502 },
      ),
    );
  }

  // Email sent → THIS login flow is committed; mark it counted so the next hop
  // (/2fa/verify, then signIn) doesn't count a second slot for the same login.
  await setLoginCountedMarker(userId, deviceId);

  return attachDeviceCookie(
    NextResponse.json(
      {
        status: "2fa_required",
        // The masked address lets the UI say "sent to j•••@x.com" without the
        // client needing to know the full email.
        emailHint: maskEmail(result.user.email),
      },
      { status: 200 },
    ),
  );
}

/** Mask an email for display: `jane@example.com` → `j•••@example.com`. */
function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "•••";
  const head = local.slice(0, 1);
  return `${head}•••@${domain}`;
}
