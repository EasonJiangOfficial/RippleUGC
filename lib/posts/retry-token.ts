/**
 * Stateless, HMAC-signed retry tokens for the one-click "Retry" link in the
 * post-failure email.
 *
 * A logged-OUT creator clicks "Retry" in the email and re-publishes a single
 * FAILED target — no login, no visiting the site. The link carries an
 * unforgeable token instead of trusting a raw id.
 *
 * Token shape (URL-safe, no DB row):
 *
 *   base64url(JSON{ postId, targetId, exp }) + "." + base64url(HMAC-SHA256(payload, NEXTAUTH_SECRET))
 *
 * Mirrors the HMAC pattern in lib/messaging/oauth-state.ts (sign the base64url
 * body, dot-join the signature, constant-time compare on verify). No DB table
 * is needed: replay is SAFE because the retry only ever acts on a FAILED
 * target — once a target is PUBLISHED the retry 409s, so re-using the same
 * link cannot double-post.
 *
 * Security: no PII in the token (ids + an expiry only); scoped to exactly one
 * targetId; time-limited (default 7 days).
 */
import { createHmac, timingSafeEqual } from "crypto";

/** Default token lifetime — 7 days, in milliseconds. */
export const RETRY_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface RetryTokenPayload {
  /** ScheduledPost id. */
  postId: string;
  /** PostTarget id the retry is scoped to. */
  targetId: string;
  /** Absolute expiry, epoch ms. */
  exp: number;
}

export interface VerifiedRetryToken {
  postId: string;
  targetId: string;
}

function secret(): string {
  const s = process.env.NEXTAUTH_SECRET;
  if (!s) {
    throw new Error("NEXTAUTH_SECRET is not set (needed to sign retry tokens)");
  }
  return s;
}

/** HMAC-SHA256 the base64url body with NEXTAUTH_SECRET → base64url signature. */
function sign(body: string): string {
  return createHmac("sha256", secret()).update(body).digest("base64url");
}

/**
 * Mint a signed, stateless retry token scoped to one (postId, targetId).
 *
 * @param ttlMs override the default 7-day lifetime (used in tests).
 */
export function signRetryToken(
  params: { postId: string; targetId: string },
  ttlMs: number = RETRY_TOKEN_TTL_MS,
): string {
  const payload: RetryTokenPayload = {
    postId: params.postId,
    targetId: params.targetId,
    exp: Date.now() + ttlMs,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return `${body}.${sign(body)}`;
}

/**
 * Verify a retry token. Returns { postId, targetId } when the signature is
 * valid AND the token has not expired; otherwise null (forged, malformed, or
 * expired). Constant-time signature compare via timingSafeEqual.
 */
export function verifyRetryToken(
  token: string | null | undefined,
): VerifiedRetryToken | null {
  if (!token || typeof token !== "string") return null;

  const dot = token.lastIndexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);

  let expected: string;
  try {
    expected = sign(body);
  } catch {
    // NEXTAUTH_SECRET missing — treat as unverifiable rather than throwing into
    // a public request path.
    return null;
  }

  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let parsed: RetryTokenPayload;
  try {
    parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as RetryTokenPayload;
  } catch {
    return null;
  }

  if (
    !parsed ||
    typeof parsed.postId !== "string" ||
    typeof parsed.targetId !== "string" ||
    typeof parsed.exp !== "number"
  ) {
    return null;
  }

  if (Date.now() > parsed.exp) return null;

  return { postId: parsed.postId, targetId: parsed.targetId };
}
