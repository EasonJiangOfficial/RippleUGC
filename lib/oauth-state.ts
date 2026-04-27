/**
 * OAuth State Nonce — CSRF protection for OAuth flows.
 *
 * Stores a random nonce in Redis keyed to the user's session.
 * The callback route verifies the nonce matches before proceeding.
 * Nonces expire after 10 minutes and are single-use (deleted on verification).
 */
import IORedis from "ioredis";
import { encrypt, decrypt } from "@/lib/encrypt";

const NONCE_TTL_SEC = 600; // 10 minutes
const FB_PENDING_TTL_SEC = 900; // 15 minutes — for multi-page picker flow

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

function fbPendingKey(userId: string): string {
  return `fb-oauth-pending:${userId}`;
}

/**
 * Pending Facebook OAuth state stashed between callback and page-picker.
 *
 * Stored only when the user has 2+ Pages with linked IG Business accounts —
 * the user picks which one to connect. The user-level long-lived token AND
 * each page access token are AES-256-GCM encrypted before being written to
 * Redis (mandated by .claude/rules/security.md — defense-in-depth even
 * though Redis is internal). 15-minute TTL.
 */
export interface FbOauthPendingPage {
  pageId: string;
  pageName: string;
  pageAccessToken: string;
  igBusinessAccountId: string;
}

export interface FbOauthPendingState {
  userToken: string;
  userTokenExpiresIn: number;
  campaignId: string | null;
  pages: FbOauthPendingPage[];
}

export async function storeFbOauthPending(
  userId: string,
  state: FbOauthPendingState,
): Promise<void> {
  const encryptedState: FbOauthPendingState = {
    ...state,
    userToken: encrypt(state.userToken),
    pages: state.pages.map((p) => ({
      ...p,
      pageAccessToken: encrypt(p.pageAccessToken),
    })),
  };
  const client = getRedis();
  await client.set(
    fbPendingKey(userId),
    JSON.stringify(encryptedState),
    "EX",
    FB_PENDING_TTL_SEC,
  );
}

export async function getFbOauthPending(
  userId: string,
): Promise<FbOauthPendingState | null> {
  try {
    const client = getRedis();
    const raw = await client.get(fbPendingKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const encryptedState = parsed as FbOauthPendingState;
    return {
      ...encryptedState,
      userToken: decrypt(encryptedState.userToken),
      pages: encryptedState.pages.map((p) => ({
        ...p,
        pageAccessToken: decrypt(p.pageAccessToken),
      })),
    };
  } catch (err: unknown) {
    console.error(
      "[oauth-state] Redis error reading fb-oauth-pending:",
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

export async function deleteFbOauthPending(userId: string): Promise<void> {
  try {
    const client = getRedis();
    await client.del(fbPendingKey(userId));
  } catch {
    console.error("[oauth-state] Redis error deleting fb-oauth-pending");
  }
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
