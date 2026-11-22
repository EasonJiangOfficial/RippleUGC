/**
 * POST /api/auth/2fa/start — pre-login step 1 of email-code 2FA.
 *
 * Flow (client calls this BEFORE NextAuth signIn):
 *   1. Verify email+password via the shared `verifyCredentials` (same check
 *      NextAuth `authorize` runs — they can't drift).
 *   2. Resolve a stable deviceId: read the signed `rc_device` cookie, or mint a
 *      fresh one and set it on the response (so start + verify agree on it).
 *   3. Decide recognition (trusted device row — DEVICE-ONLY, any IP; owner:
 *      "only new devices need to do it, not a new login every time").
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
import { randomUUID } from "node:crypto";
import { twoFactorMessageKey } from "@/lib/email/two-factor-message-key";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { verifyCredentials } from "@/lib/auth/credentials";
import { TWO_FACTOR_ENABLED } from "@/lib/feature-flags";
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
import { storeCode } from "@/lib/auth/two-factor-store";
import {
  buildTwoFactorCodeEmail,
  sendTwoFactorCodeEmail,
} from "@/lib/email/two-factor";
import { enqueueEmail } from "@/lib/email/outbox";
import { isFullAdmin, isShutDown, isShutOut, shutdownResponse } from "@/lib/shutdown";
import { prisma } from "@/lib/prisma";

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
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const { email, password } = parsed.data;

  // Shutdown mode (lib/shutdown.ts): only full admins may sign in. Answer
  // every other email BEFORE the password check, so a non-admin, an unknown
  // email and a wrong password all read the same: this route is no
  // password-validity oracle while sign-in is refused anyway. This is the
  // message the login form shows.
  if (await isShutDown()) {
    const row = await prisma.user.findUnique({
      where: { email: normaliseEmail(email) },
      select: { adminRole: true },
    });
    if (!isFullAdmin(row?.adminRole)) return shutdownResponse();
  }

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

  // The verified row decides (a role change between the two reads).
  if (await isShutOut(result.user.adminRole)) return shutdownResponse();

  // 2FA master kill-switch OFF → the password was valid, so let the client go
  // straight to signIn with NO emailed code (the authorize gate also passes
  // when disabled). Credential validation above still ran, so a wrong password
  // was already rejected with a 401.
  if (!TWO_FACTOR_ENABLED) {
    return NextResponse.json({ status: "ok" }, { status: 200 });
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

  if (recognition.recognized) {
    // Known device (any IP) → no code. Refresh lastSeenAt/lastIp best-effort.
    await touchDevice(userId, deviceId, ip);
    return attachDeviceCookie(
      NextResponse.json({ status: "ok" }, { status: 200 }),
    );
  }

  // Unrecognized (new device) → email a code.
  const code = generateCode();
  const challengeId = randomUUID();
  await storeCode(normEmail, deviceId, code);

  let delayed = false;
  try {
    await sendTwoFactorCodeEmail(result.user.email, code, challengeId);
  } catch (err) {
    // Whole provider chain down on the hot path (e.g. the 2026-06-11 quota
    // outage hard-failed every login). Fall back to the OUTBOX: it retries
    // every 60s for up to 6 attempts, comfortably inside the code's 10-min
    // TTL — a delayed code beats no login at all. Don't leak why; log
    // without the code.
    console.error(
      "[2fa/start] direct code send failed, falling back to the outbox:",
      err instanceof Error ? err.message : err,
    );
    // Shutdown mode: the outbox drainer is a Railway worker that no longer
    // runs, so a queued code would never arrive. Ask the admin to retry.
    if (await isShutDown()) {
      return attachDeviceCookie(
        NextResponse.json(
          { error: "Could not send your code. Please try again." },
          { status: 502 },
        ),
      );
    }
    try {
      const { subject, html } = buildTwoFactorCodeEmail(code);
      await enqueueEmail({
        // Same key as the direct path: if the direct send secretly landed,
        // providers honoring idempotency keys dedupe the retry.
        messageKey: twoFactorMessageKey(result.user.email, challengeId),
        to: result.user.email,
        subject,
        html,
      });
      delayed = true;
    } catch (enqueueErr) {
      // Even the outbox insert failed (DB trouble) — only now hard-fail.
      console.error(
        "[2fa/start] outbox fallback failed too:",
        enqueueErr instanceof Error ? enqueueErr.message : enqueueErr,
      );
      return attachDeviceCookie(
        NextResponse.json(
          { error: "Could not send your code. Please try again." },
          { status: 502 },
        ),
      );
    }
  }

  return attachDeviceCookie(
    NextResponse.json(
      {
        status: "2fa_required",
        // The masked address lets the UI say "sent to j•••@x.com" without the
        // client needing to know the full email.
        emailHint: maskEmail(result.user.email),
        // True when the direct send failed and the code went via the outbox
        // (delivery within a minute or two) — the login UI warns the user.
        ...(delayed ? { delayed: true } : {}),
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
