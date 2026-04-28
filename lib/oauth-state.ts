/**
 * OAuth State Nonce — CSRF protection for OAuth flows.
 *
 * Stores a random nonce in Redis keyed to the user's session.
 * The callback route verifies the nonce matches before proceeding.
 * Nonces expire after 10 minutes and are single-use (deleted on verification).
 */
import IORedis from "ioredis";

const NONCE_TTL_SEC = 600; // 10 minutes

let redis: IORedis | null = null;

function getRedis(): IORedis {
  if (!redis) {
    const url = process.env.REDIS_URL ?? "redis://localhost:6379";
    redis = new IORedis(url, { maxRetriesPerRequest: 1, lazyConnect: true });
    redis.on("error", (err: Error) => {
      console.error("[oauth-state] Redis connection error:", err.message);
    });
  }
  return redis;
}

function nonceKey(userId: string): string {
  return `oauth_nonce:${userId}`;
}

function pkceKey(userId: string): string {
  return `oauth_pkce:${userId}`;
}

/**
 * Store a nonce for the given user. Called during OAuth initiation.
 */
export async function storeOAuthNonce(userId: string, nonce: string): Promise<void> {
  const client = getRedis();
  await client.set(nonceKey(userId), nonce, "EX", NONCE_TTL_SEC);
}

/**
 * Verify and consume a nonce. Returns true if valid, false otherwise.
 * The nonce is deleted after verification (single-use).
 */
/**
 * Store a PKCE code_verifier for the given user. Called during OAuth initiation.
 */
export async function storePkceVerifier(userId: string, verifier: string): Promise<void> {
  const client = getRedis();
  await client.set(pkceKey(userId), verifier, "EX", NONCE_TTL_SEC);
}

/**
 * Retrieve and consume the PKCE code_verifier. Returns null if not found.
 */
export async function consumePkceVerifier(userId: string): Promise<string | null> {
  try {
    const client = getRedis();
    const verifier = await client.get(pkceKey(userId));
    if (verifier) await client.del(pkceKey(userId));
    return verifier;
  } catch {
    console.error("[oauth-state] Redis error during PKCE verifier retrieval");
    return null;
  }
}

export async function verifyOAuthNonce(userId: string, state: string | null): Promise<boolean> {
  if (!state) return false;

  const receivedNonce = state.split(":")[0];
  if (!receivedNonce) return false;

  try {
    const client = getRedis();
    const stored = await client.get(nonceKey(userId));
    if (!stored || stored !== receivedNonce) return false;

    // Delete after successful verification (single-use)
    await client.del(nonceKey(userId));
    return true;
  } catch {
    // If Redis is down, fail closed — reject the OAuth callback
    console.error("[oauth-state] Redis error during nonce verification");
    return false;
  }
}
