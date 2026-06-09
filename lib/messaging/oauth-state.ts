/**
 * Brand-scoped OAuth state for the Discord/Slack connect flows.
 *
 * The state param round-trips CSRF protection AND the brandId that initiated the
 * flow. It is an HMAC-signed `{brandId, nonce, ts}` token (signed with
 * NEXTAUTH_SECRET), so the callback can verify it was minted by us and recover
 * the brandId WITHOUT trusting a request-supplied id. The callback ALSO
 * re-derives the brand from the session and requires the two to match — so even
 * a forged/stolen state can't bind a connection to a brand the caller isn't.
 *
 * No Redis dependency: the token is self-contained + time-boxed (10 min), which
 * keeps the connect flow stateless and resilient (Redis down never blocks a
 * brand from connecting their workspace).
 */
import { createHmac, timingSafeEqual, randomBytes } from "crypto";

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function secret(): string {
  const s = process.env.NEXTAUTH_SECRET;
  if (!s) throw new Error("NEXTAUTH_SECRET is not set (needed to sign OAuth state)");
  return s;
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

/** Mint a signed state token binding this flow to `brandId`. */
export function createBrandOAuthState(brandId: string): string {
  const payload = JSON.stringify({
    b: brandId,
    n: randomBytes(8).toString("hex"),
    t: Date.now(),
  });
  const body = Buffer.from(payload, "utf8").toString("base64url");
  return `${body}.${sign(body)}`;
}

/**
 * Verify a state token and return the embedded brandId, or null if the token is
 * forged, malformed, or expired. Constant-time signature compare.
 */
export function verifyBrandOAuthState(state: string | null): string | null {
  if (!state || typeof state !== "string") return null;
  const dot = state.lastIndexOf(".");
  if (dot === -1) return null;
  const body = state.slice(0, dot);
  const sig = state.slice(dot + 1);

  let expected: string;
  try {
    expected = sign(body);
  } catch {
    return null;
  }
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
      b?: string;
      t?: number;
    };
    if (!parsed.b || typeof parsed.t !== "number") return null;
    if (Date.now() - parsed.t > STATE_TTL_MS) return null;
    return parsed.b;
  } catch {
    return null;
  }
}
