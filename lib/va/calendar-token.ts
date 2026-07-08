/**
 * lib/va/calendar-token.ts — stateless, HMAC-signed per-VA calendar feed tokens
 * (ultra-workflow-v2.md §4b, Increment 7).
 *
 * A VA subscribes ONCE to a personal iCal feed URL in Google/Apple Calendar.
 * Calendar apps fetch that URL with NO auth headers, so the feed authenticates
 * by an unforgeable token carried IN the URL instead of a session. The token is
 * DERIVED (HMAC over vaUserId) rather than stored — no migration, no DB row —
 * and is STABLE: the same VA always mints the identical token, so a re-subscribe
 * updates the existing calendar rather than duplicating it.
 *
 * Token shape (URL-safe, no DB):
 *
 *   base64url(JSON{ v: vaUserId }) + "." + base64url(HMAC-SHA256("va-cal:"+body, secret))
 *
 * Mirrors lib/posts/retry-token.ts (sign the base64url body, dot-join the
 * signature, constant-time compare on verify). Two deliberate differences:
 *   - NO `exp` — a subscription must not silently expire and go stale.
 *   - Domain-separated with a "va-cal:" prefix so a calendar token can never be
 *     replayed as a retry token (or vice-versa) even under the same secret.
 *
 * Security: no PII beyond the opaque user id; the HMAC makes it unguessable;
 * a missing secret is caught on verify and mapped to `null` (→ 404) so a public
 * request path never 500s or leaks a stack trace.
 */
import { createHmac, timingSafeEqual } from "crypto";

/** Domain-separation label — binds this HMAC to the calendar-feed context. */
const DOMAIN = "va-cal:";

/** Reject obviously-garbage tokens before spending any CPU on HMAC work. */
const MAX_TOKEN_LENGTH = 1024;

interface CalendarTokenPayload {
  /** The VA's user id (BrandTeamMember.userId). */
  v: string;
}

/**
 * The signing secret. Prefers a dedicated `CALENDAR_TOKEN_SECRET` (allows future
 * rotation) but falls back to `NEXTAUTH_SECRET` — the repo's canonical HMAC
 * secret — so Increment 7 needs NO new env var provisioned. Throws when neither
 * is set; `verifyCalendarToken` catches that so a public request 404s.
 */
function secret(): string {
  const s = process.env.CALENDAR_TOKEN_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (!s) {
    throw new Error(
      "CALENDAR_TOKEN_SECRET / NEXTAUTH_SECRET is not set (needed to sign VA calendar tokens)",
    );
  }
  return s;
}

/** HMAC-SHA256 the domain-prefixed body → base64url signature. */
function sign(body: string): string {
  return createHmac("sha256", secret())
    .update(DOMAIN + body)
    .digest("base64url");
}

/**
 * Mint a stable, stateless calendar-feed token for one VA. Deterministic:
 * identical input always yields the identical token (stable subscription URL).
 */
export function signCalendarToken(vaUserId: string): string {
  const payload: CalendarTokenPayload = { v: vaUserId };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${sign(body)}`;
}

/**
 * Verify a calendar-feed token. Returns the `vaUserId` when the signature is
 * valid; otherwise `null` (forged, malformed, oversized, or the secret is
 * missing). Constant-time signature compare via `timingSafeEqual`.
 */
export function verifyCalendarToken(token: string | null | undefined): string | null {
  if (!token || typeof token !== "string") return null;
  if (token.length > MAX_TOKEN_LENGTH) return null;

  const dot = token.lastIndexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);

  let expected: string;
  try {
    expected = sign(body);
  } catch {
    // Secret missing — treat as unverifiable rather than throwing into a public
    // request path (mirrors retry-token.ts).
    return null;
  }

  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let parsed: CalendarTokenPayload;
  try {
    parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as CalendarTokenPayload;
  } catch {
    return null;
  }

  if (!parsed || typeof parsed.v !== "string" || parsed.v.length === 0) {
    return null;
  }

  return parsed.v;
}
