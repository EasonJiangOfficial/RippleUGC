/**
 * One-click unsubscribe for the daily video target emails (RFC 8058).
 *
 * The link carries a signed, expiring token naming the user. GET on it shows
 * a confirm button and changes nothing (mail scanners prefetch links); POST
 * turns `User.emailOnDailyTarget` off (app/api/email/unsubscribe/route.ts).
 * The same URL rides the List-Unsubscribe header, with List-Unsubscribe-Post,
 * so Gmail and Yahoo show their own one-click button.
 *
 * The token is minted by the worker (outbox send time) and checked by the app,
 * so the key must exist on both: it is derived from ENCRYPTION_KEY, which the
 * deploy docs already require to match on Vercel and Railway. A missing key
 * means no link (the email falls back to the Settings button), never a throw.
 *
 * Key rotation: links are signed with ENCRYPTION_KEY only, and verified against
 * ENCRYPTION_KEY and, when set, ENCRYPTION_KEY_PREVIOUS, so links already
 * emailed keep working through a rotation.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { appUrl } from "@/lib/email/app-url";
import { parseOptionalKey } from "@/lib/encrypt";

/**
 * How long a link in an old email keeps working. Long, because the mail
 * client's own one-click button (RFC 8058 POST) uses it too, and the only
 * thing a token can do is turn one reminder type off.
 */
export const UNSUBSCRIBE_TTL_MS = 365 * 24 * 60 * 60 * 1000;

/** The one list this token can turn off today. */
const PURPOSE = "daily-target";

/**
 * The unsubscribe HMAC key derived from env var `name`, or null when the var is
 * unset, blank or not a valid key (parseKey's rule: 64 hex; a malformed one logs a
 * warning naming the var). A whitespace or placeholder value would give a key
 * anyone can compute, so it never counts.
 * The HMAC input stays the raw hex string, so links already emailed still verify.
 */
function deriveKey(name: string): Buffer | null {
  if (!parseOptionalKey(name)) return null;
  return createHmac("sha256", process.env[name]!).update("rippleugc:email-unsubscribe:v1").digest();
}

function signingKey(): Buffer | null {
  return deriveKey("ENCRYPTION_KEY");
}

/** Every key a token may be signed with: the primary, then the previous one. */
function verifyKeys(): Buffer[] {
  return ["ENCRYPTION_KEY", "ENCRYPTION_KEY_PREVIOUS"]
    .map(deriveKey)
    .filter((k): k is Buffer => k !== null);
}

const sign = (body: string, key: Buffer) => createHmac("sha256", key).update(body).digest("base64url");

export function createUnsubscribeToken(userId: string, now: number = Date.now()): string | null {
  const key = signingKey();
  if (!key) return null;
  const body = Buffer.from(JSON.stringify({ p: PURPOSE, u: userId, e: now + UNSUBSCRIBE_TTL_MS })).toString("base64url");
  return `${body}.${sign(body, key)}`;
}

/** The user the token names, or null when it is forged, malformed or expired. Never throws. */
export function verifyUnsubscribeToken(token: unknown, now: number = Date.now()): { userId: string } | null {
  if (typeof token !== "string" || token.length > 1024) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const keys = verifyKeys();
  if (keys.length === 0) return null;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  let valid = false;
  for (const key of keys) {
    const expected = Buffer.from(sign(body, key));
    // Every candidate is checked, constant-time each; no early exit on a match.
    if (given.length === expected.length && timingSafeEqual(given, expected)) valid = true;
  }
  if (!valid) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { p?: unknown; u?: unknown; e?: unknown };
    if (p.p !== PURPOSE || typeof p.u !== "string" || typeof p.e !== "number" || p.e <= now) return null;
    return { userId: p.u };
  } catch {
    return null;
  }
}

/** The one-click URL and the two headers for one user's daily target email, or null without a key. */
export function dailyTargetUnsubscribe(
  userId: string,
  now: number = Date.now(),
): { url: string; headers: Record<string, string> } | null {
  const token = createUnsubscribeToken(userId, now);
  if (!token) return null;
  const url = `${appUrl()}/api/email/unsubscribe?t=${encodeURIComponent(token)}`;
  return {
    url,
    headers: {
      "List-Unsubscribe": `<${url}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}
