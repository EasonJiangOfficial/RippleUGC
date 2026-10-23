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
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { appUrl } from "@/lib/email/app-url";

/**
 * How long a link in an old email keeps working. Long, because the mail
 * client's own one-click button (RFC 8058 POST) uses it too, and the only
 * thing a token can do is turn one reminder type off.
 */
export const UNSUBSCRIBE_TTL_MS = 365 * 24 * 60 * 60 * 1000;

/** The one list this token can turn off today. */
const PURPOSE = "daily-target";

function signingKey(): Buffer | null {
  const secret = process.env.ENCRYPTION_KEY;
  if (!secret) return null;
  return createHmac("sha256", secret).update("rippleugc:email-unsubscribe:v1").digest();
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
  const key = signingKey();
  if (!key) return null;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(sign(body, key));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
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
