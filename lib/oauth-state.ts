/**
 * OAuth State Nonce — CSRF protection for OAuth flows.
 *
 * Stores a random nonce in Redis keyed to the user AND the per-flow nonce.
 * The callback route verifies the nonce matches before proceeding.
 * Nonces expire after 10 minutes and are single-use (deleted on verification).
 *
 * Per-flow keying: the Redis key includes the nonce itself, not just the
 * userId. The nonce is already a unique random value round-tripped through the
 * OAuth `state` param (state = `<nonce>` or `<nonce>:<campaignId>`), so it
 * doubles as a per-flow id. Keying by `<userId>:<nonce>` lets a user start
 * several connect flows at once (e.g. Instagram then TikTok in quick
 * succession) without the second flow's nonce/PKCE clobbering the first's —
 * previously the single per-user slot meant the first callback failed the CSRF
 * check and that connection was rejected.
 */
import { FAIL_FAST_REDIS_OPTIONS } from "@/lib/redis-fail-fast";
import IORedis from "ioredis";
import { getKeyPrefix } from "@/lib/redis-namespace";

const NONCE_TTL_SEC = 600; // 10 minutes

let redis: IORedis | null = null;

function getRedis(): IORedis {
  if (!redis) {
    const url = process.env.REDIS_URL ?? "redis://localhost:6379";
    redis = new IORedis(url, {
      maxRetriesPerRequest: 1,
      ...FAIL_FAST_REDIS_OPTIONS,
      lazyConnect: true,
      keyPrefix: getKeyPrefix(),
    });
    redis.on("error", (err: Error) => {
      console.error("[oauth-state] Redis connection error:", err.message);
    });
  }
  return redis;
}

/** The nonce is segment 0 of the OAuth `state` param across every flow. */
function nonceFromState(state: string): string {
  return state.split(":")[0];
}

function nonceKey(userId: string, nonce: string): string {
  return `oauth_nonce:${userId}:${nonce}`;
}

function pkceKey(userId: string, nonce: string): string {
  return `oauth_pkce:${userId}:${nonce}`;
}

/**
 * Store a nonce for the given user + flow. Called during OAuth initiation.
 */
export async function storeOAuthNonce(userId: string, nonce: string): Promise<void> {
  const client = getRedis();
  await client.set(nonceKey(userId, nonce), nonce, "EX", NONCE_TTL_SEC);
}

/**
 * Store a PKCE code_verifier for the given user + flow. Called during OAuth
 * initiation. Keyed by the same per-flow nonce so concurrent flows don't
 * clobber each other's verifier.
 */
export async function storePkceVerifier(
  userId: string,
  nonce: string,
  verifier: string,
): Promise<void> {
  const client = getRedis();
  await client.set(pkceKey(userId, nonce), verifier, "EX", NONCE_TTL_SEC);
}

/**
 * Retrieve and consume the PKCE code_verifier for a user + flow nonce. Returns
 * null if not found. The flow nonce is segment 0 of the callback's `state`
 * param (the same one verifyOAuthNonce checks).
 */
export async function consumePkceVerifier(
  userId: string,
  nonce: string,
): Promise<string | null> {
  try {
    const client = getRedis();
    const verifier = await client.get(pkceKey(userId, nonce));
    if (verifier) await client.del(pkceKey(userId, nonce));
    return verifier;
  } catch {
    console.error("[oauth-state] Redis error during PKCE verifier retrieval");
    return null;
  }
}

/**
 * Verify and consume a nonce. Returns true if valid, false otherwise.
 * The nonce is deleted after verification (single-use).
 */
export async function verifyOAuthNonce(userId: string, state: string | null): Promise<boolean> {
  if (!state) return false;

  const receivedNonce = nonceFromState(state);
  if (!receivedNonce) return false;

  try {
    const client = getRedis();
    const stored = await client.get(nonceKey(userId, receivedNonce));
    if (!stored || stored !== receivedNonce) return false;

    // Delete after successful verification (single-use)
    await client.del(nonceKey(userId, receivedNonce));
    return true;
  } catch {
    // If Redis is down, fail closed — reject the OAuth callback
    console.error("[oauth-state] Redis error during nonce verification");
    return false;
  }
}
