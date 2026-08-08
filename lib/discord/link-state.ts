/**
 * lib/discord/link-state.ts — signed OAuth state for the PER-USER Discord link.
 *
 * Same HMAC-over-NEXTAUTH_SECRET scheme as `lib/messaging/oauth-state.ts`
 * (self-contained, time-boxed, no Redis), with one deliberate difference: a
 * PURPOSE TAG is signed into the payload.
 *
 * The repo now has two Discord OAuth flows that both round-trip a `state`
 * through discord.com and both land on a route that trusts what it recovers:
 *   - the BRAND bot-install flow, whose state carries a brandId, and
 *   - this USER identity link, whose state carries a userId.
 * Without domain separation a token minted for one could be replayed into the
 * other's callback, which would hand a brand id to a callback that writes it
 * as a user id. Signing `p: "discord-link"` and requiring it on verify makes
 * that impossible rather than merely unlikely, and costs nothing.
 *
 * The callback ALSO re-derives the user from the session and requires the two
 * to match, so a stolen state cannot bind a Discord account to someone else.
 */
import { createHmac, timingSafeEqual, randomBytes } from "crypto";

/** 10 minutes — the same window the brand flow uses. */
const STATE_TTL_MS = 10 * 60 * 1000;

/** Purpose tag. Changing this invalidates every in-flight link (that is fine). */
const PURPOSE = "discord-link";

function secret(): string {
  const s = process.env.NEXTAUTH_SECRET;
  if (!s) throw new Error("NEXTAUTH_SECRET is not set (needed to sign OAuth state)");
  return s;
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

/** Mint a signed state token binding this link flow to `userId`. */
export function createDiscordLinkState(userId: string): string {
  const payload = JSON.stringify({
    p: PURPOSE,
    u: userId,
    n: randomBytes(8).toString("hex"),
    t: Date.now(),
  });
  const body = Buffer.from(payload, "utf8").toString("base64url");
  return `${body}.${sign(body)}`;
}

/**
 * Verify a state token and return the embedded userId, or null if it is
 * forged, malformed, expired, or minted for a DIFFERENT purpose. Constant-time
 * signature compare; never throws on attacker-controlled input.
 */
export function verifyDiscordLinkState(state: string | null | undefined): string | null {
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
      p?: string;
      u?: string;
      t?: number;
    };
    if (parsed.p !== PURPOSE) return null;
    if (!parsed.u || typeof parsed.t !== "number") return null;
    if (Date.now() - parsed.t > STATE_TTL_MS) return null;
    return parsed.u;
  } catch {
    return null;
  }
}
