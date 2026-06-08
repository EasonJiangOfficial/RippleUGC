/**
 * Redis-backed storage for email-code 2FA.
 *
 * Three pieces of short-lived state live here, all in the same Redis the rate
 * limiter already uses (no new infra):
 *
 *  1. The pending code — stored HASHED (SHA-256 with NEXTAUTH_SECRET as a
 *     keyed pepper) with a ~10-min TTL, keyed by (email, deviceId). The raw
 *     code is only ever emailed; it is never stored or logged.
 *  2. The attempt counter — increments on every wrong guess; at the cap the
 *     code is burned so an attacker can't brute-force a 6-digit code.
 *  3. The "2fa-passed" flag — a short-lived marker set by /2fa/verify and
 *     consumed by NextAuth `authorize`, so a freshly-verified device can
 *     complete the NextAuth signIn that immediately follows verification
 *     even before its TrustedDevice row is committed/visible.
 *  4. The "login-counted" marker — a short-lived marker set by /2fa/start when
 *     it has ALREADY spent a per-email login limiter slot for this login (both
 *     the recognized-"ok" branch and the "2fa_required" branch consume a slot
 *     via verifyCredentials). NextAuth `authorize` reads it so the downstream
 *     signIn does not count a SECOND slot for the same login. Distinct from the
 *     2fa-passed flag because a RECOGNIZED device never goes through /2fa/verify
 *     (no passed flag is ever set), yet start still counted it.
 *
 * All keys are namespaced under `2fa:` so they never collide with the rate
 * limiter's `rl:` keys.
 */
import IORedis from "ioredis";
import { createHmac, timingSafeEqual } from "crypto";

// ─── Tunables ────────────────────────────────────────────────────────────────

/** Code length (digits). */
export const CODE_LENGTH = 6;
/** Code lifetime (seconds). */
export const CODE_TTL_SEC = 10 * 60; // 10 min
/** Max wrong guesses before the code is burned. */
export const MAX_ATTEMPTS = 5;
/**
 * Lifetime of the "2fa-passed" flag (seconds). Just long enough for the client
 * to call NextAuth signIn right after /2fa/verify returns. Short so a leaked
 * flag can't be replayed minutes later.
 */
export const PASSED_FLAG_TTL_SEC = 5 * 60; // 5 min
/**
 * Lifetime of the "login-counted" marker (seconds). Mirrors the 2fa-passed flag
 * — just long enough for the client to call NextAuth signIn right after
 * /2fa/start returns, so `authorize` sees that this login was already metered
 * and does not count a second slot. Short so it can't suppress metering for a
 * later, unrelated login attempt from the same device.
 */
export const LOGIN_COUNTED_TTL_SEC = 5 * 60; // 5 min

// ─── Redis client (lazy, fail-closed at the call site) ───────────────────────

let redis: IORedis | null = null;

function getRedis(): IORedis {
  if (!redis) {
    const url = process.env.REDIS_URL ?? "redis://localhost:6379";
    redis = new IORedis(url, { maxRetriesPerRequest: 1, lazyConnect: true });
    redis.on("error", () => {}); // suppress connection errors; callers fail-closed
  }
  return redis;
}

/** Test seam — inject a fake ioredis-compatible client. */
export function __setRedisForTests(client: unknown): void {
  redis = client as IORedis;
}

// ─── Hashing ─────────────────────────────────────────────────────────────────

/**
 * Keyed hash of a code. Uses HMAC-SHA256 with NEXTAUTH_SECRET as the key so a
 * Redis dump alone (without the app secret) can't be reversed into the code.
 * Falls back to an empty key only if the secret is unset (dev) — still a hash,
 * just unkeyed.
 */
export function hashCode(code: string): string {
  const key = process.env.NEXTAUTH_SECRET ?? "";
  return createHmac("sha256", key).update(code).digest("hex");
}

/** Constant-time compare of two hex digests (prevents timing oracles). */
function hashesEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return timingSafeEqual(ba, bb);
}

// ─── Key builders ────────────────────────────────────────────────────────────

function codeKey(email: string, deviceId: string): string {
  return `2fa:code:${email}:${deviceId}`;
}
function attemptsKey(email: string, deviceId: string): string {
  return `2fa:attempts:${email}:${deviceId}`;
}
function passedKey(userId: string, deviceId: string): string {
  return `2fa:passed:${userId}:${deviceId}`;
}
function loginCountedKey(userId: string, deviceId: string): string {
  return `2fa:login-counted:${userId}:${deviceId}`;
}

// ─── Code lifecycle ──────────────────────────────────────────────────────────

/**
 * Store the hashed code (overwriting any prior pending code for this
 * email+device) and reset the attempt counter. TTL ~10 min.
 */
export async function storeCode(
  email: string,
  deviceId: string,
  code: string,
): Promise<void> {
  const client = getRedis();
  await client
    .multi()
    .set(codeKey(email, deviceId), hashCode(code), "EX", CODE_TTL_SEC)
    .del(attemptsKey(email, deviceId))
    .exec();
}

export type VerifyCodeResult =
  | { status: "ok" }
  | { status: "invalid"; attemptsRemaining: number }
  | { status: "expired" }
  | { status: "too_many_attempts" };

/**
 * Verify a submitted code for (email, deviceId).
 *
 *  - Single-use: a correct code is DELETED on success so it can't be replayed.
 *  - Attempt-capped: each wrong guess increments a counter; at MAX_ATTEMPTS the
 *    code is burned and further tries return `too_many_attempts`.
 *  - `expired` when no pending code exists (TTL elapsed or never issued).
 *
 * Never logs or returns the code/hash.
 */
export async function verifyCode(
  email: string,
  deviceId: string,
  submitted: string,
): Promise<VerifyCodeResult> {
  const client = getRedis();
  const cKey = codeKey(email, deviceId);
  const aKey = attemptsKey(email, deviceId);

  // Cap check first — if the attempt counter is already at/over the cap, the
  // code is (or will be) burned; reject without consuming a comparison.
  const attemptsRaw = await client.get(aKey);
  const attempts = attemptsRaw ? Number(attemptsRaw) : 0;
  if (attempts >= MAX_ATTEMPTS) {
    // Burn any lingering code so it can never be guessed past the cap.
    await client.del(cKey);
    return { status: "too_many_attempts" };
  }

  const storedHash = await client.get(cKey);
  if (!storedHash) {
    return { status: "expired" };
  }

  if (hashesEqual(storedHash, hashCode(submitted))) {
    // Success — burn the code (single-use) and clear the attempt counter.
    await client.multi().del(cKey).del(aKey).exec();
    return { status: "ok" };
  }

  // Wrong guess — increment the counter (preserving the code's remaining TTL
  // on the attempts key) and report remaining tries. At the cap, burn the code.
  const newAttempts = await client.incr(aKey);
  await client.expire(aKey, CODE_TTL_SEC);
  if (newAttempts >= MAX_ATTEMPTS) {
    await client.del(cKey);
    return { status: "too_many_attempts" };
  }
  return { status: "invalid", attemptsRemaining: MAX_ATTEMPTS - newAttempts };
}

// ─── "2fa-passed" flag ───────────────────────────────────────────────────────

/**
 * Set the short-lived flag that lets NextAuth `authorize` accept the very next
 * sign-in for this (userId, deviceId) even before/without a visible
 * TrustedDevice row. Set by /2fa/verify right before the client calls signIn.
 */
export async function setPassedFlag(
  userId: string,
  deviceId: string,
): Promise<void> {
  const client = getRedis();
  await client.set(passedKey(userId, deviceId), "1", "EX", PASSED_FLAG_TTL_SEC);
}

/**
 * Whether a fresh "2fa-passed" flag exists for (userId, deviceId). Read-only —
 * the flag self-expires; we don't consume it here so a transient retry of the
 * NextAuth signIn (e.g. the brand/creator role re-check that signs out + the
 * UI's single retry) still succeeds within the short window.
 */
export async function hasPassedFlag(
  userId: string,
  deviceId: string,
): Promise<boolean> {
  const client = getRedis();
  const v = await client.get(passedKey(userId, deviceId));
  return v === "1";
}

// ─── "login-counted" marker ──────────────────────────────────────────────────

/**
 * Mark that /2fa/start has already spent a per-email login limiter slot for
 * this (userId, deviceId). The very next NextAuth signIn reads this and skips
 * counting so the same login is metered exactly once. Set by BOTH /2fa/start
 * branches that count a slot (recognized-"ok" and "2fa_required").
 */
export async function setLoginCountedMarker(
  userId: string,
  deviceId: string,
): Promise<void> {
  const client = getRedis();
  await client.set(
    loginCountedKey(userId, deviceId),
    "1",
    "EX",
    LOGIN_COUNTED_TTL_SEC,
  );
}

/**
 * Whether a fresh "login-counted" marker exists for (userId, deviceId).
 * Read-only — like the 2fa-passed flag it self-expires; we don't consume it so
 * a transient retry of the signIn within the short window still skips counting.
 */
export async function hasLoginCountedMarker(
  userId: string,
  deviceId: string,
): Promise<boolean> {
  const client = getRedis();
  const v = await client.get(loginCountedKey(userId, deviceId));
  return v === "1";
}
