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

/**
 * The community "Inspo channel" install (handoffs/2026-10-22-community-discord-
 * inspo-channel.md) shares the bot-install callback with the brand flow, so its
 * state says which flow it is (`k`) and is bound to the leader who started it
 * (`u`) as well as to the org. A brand state carries neither, unchanged.
 */
export interface CommunityOAuthBinding {
  readonly kind: "community";
  readonly userId: string;
}

/** Mint a signed state token binding this flow to `brandId` (and, for the
 *  community install, to the user who started it). */
export function createBrandOAuthState(brandId: string, bind?: CommunityOAuthBinding): string {
  const payload = JSON.stringify({
    b: brandId,
    n: randomBytes(8).toString("hex"),
    t: Date.now(),
    ...(bind ? { k: bind.kind, u: bind.userId } : {}),
  });
  const body = Buffer.from(payload, "utf8").toString("base64url");
  return `${body}.${sign(body)}`;
}

interface StatePayload {
  b: string;
  k?: unknown;
  u?: unknown;
}

/** Signature, shape and TTL check. Null when forged, malformed or expired. */
function readVerifiedState(state: string | null): StatePayload | null {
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
      k?: unknown;
      u?: unknown;
    };
    if (!parsed.b || typeof parsed.t !== "number") return null;
    if (Date.now() - parsed.t > STATE_TTL_MS) return null;
    return { b: parsed.b, k: parsed.k, u: parsed.u };
  } catch {
    return null;
  }
}

/**
 * Verify a state token and return the embedded brandId, or null if the token is
 * forged, malformed, or expired. Constant-time signature compare. A COMMUNITY
 * install state is refused here: it belongs to the community callback branch.
 */
export function verifyBrandOAuthState(state: string | null): string | null {
  const parsed = readVerifiedState(state);
  if (!parsed || parsed.k !== undefined) return null;
  return parsed.b;
}

/** Verify a community install state: the org AND the user it was minted for. */
export function verifyCommunityOAuthState(
  state: string | null,
): { communityId: string; userId: string } | null {
  const parsed = readVerifiedState(state);
  if (!parsed || parsed.k !== "community") return null;
  if (typeof parsed.u !== "string" || parsed.u.length === 0) return null;
  return { communityId: parsed.b, userId: parsed.u };
}

/**
 * UNVERIFIED routing hint for the shared Discord callback: which branch should
 * handle this state. Never an authorisation input. The branch it picks verifies
 * the signature, the org and the user, and a forged hint only lands a request in
 * a branch that then refuses it.
 */
export function oauthStateKind(state: string | null): "brand" | "community" {
  if (!state) return "brand";
  try {
    const body = state.slice(0, state.lastIndexOf("."));
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { k?: unknown };
    return parsed?.k === "community" ? "community" : "brand";
  } catch {
    return "brand";
  }
}
