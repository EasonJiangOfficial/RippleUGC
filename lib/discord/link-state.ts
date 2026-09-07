/**
 * lib/discord/link-state.ts — signed OAuth state for the PER-USER Discord link.
 *
 * Same HMAC-over-NEXTAUTH_SECRET scheme as `lib/messaging/oauth-state.ts`
 * (self-contained, time-boxed, no Redis dependency, so Redis being down never
 * blocks a link), with ONE deliberate difference: a PURPOSE TAG is signed into
 * the payload.
 *
 * WHY THE PURPOSE TAG IS NOT OPTIONAL
 * ───────────────────────────────────
 * The repo now has TWO Discord OAuth flows that each round-trip a `state`
 * through discord.com and each land on a callback that TRUSTS what it recovers:
 *   · the BRAND bot-install flow (/api/oauth/discord), whose state carries a
 *     brandId and whose callback writes a messaging connection, and
 *   · this USER identity link (/api/oauth/discord/link), whose state carries a
 *     userId and whose callback writes `User.discordUserId`.
 * Both are signed with the SAME NEXTAUTH_SECRET, so without domain separation a
 * token minted for one is a structurally valid token for the other. Replaying a
 * brand-install state into this callback would hand a BRAND id to code that
 * writes it as a USER id. Signing `p: "discord-link"` and REQUIRING it on
 * verify makes that impossible rather than merely unlikely, and costs nothing.
 * (The brand verifier does not read `p` at all, so a link state fails there on
 * its missing `b` field.)
 *
 * The callback ALSO re-derives the user from the session and requires the two
 * to match, so a stolen or forged state can never bind a Discord account to
 * somebody else's Ripple login. The state is defence in depth, not the only
 * check.
 */
import { createHmac, timingSafeEqual, randomBytes } from "crypto";

/** 10 minutes — the same window the brand bot-install flow uses. */
const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * Purpose tag baked into every payload. Changing this string invalidates every
 * in-flight link (which is fine: the user simply clicks Connect again).
 */
const PURPOSE = "discord-link";

function secret(): string {
  const s = process.env.NEXTAUTH_SECRET;
  if (!s) throw new Error("NEXTAUTH_SECRET is not set (needed to sign OAuth state)");
  return s;
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

/**
 * Mint a signed state token binding this link flow to `userId`.
 * Throws when NEXTAUTH_SECRET is unset — the caller turns that into a 503
 * rather than starting a flow it cannot finish.
 */
export function createDiscordLinkState(
  userId: string,
  returnTo?: string | null,
): string {
  const payload = JSON.stringify({
    p: PURPOSE,
    u: userId,
    n: randomBytes(8).toString("hex"),
    t: Date.now(),
    // ⚠️ SIGNED, so the callback can trust it. See `DISCORD_LINK_RETURN_PATHS`
    // in app/api/oauth/discord/link/route.ts: the START route allowlists the
    // value before it is ever signed, so an open redirect is impossible even
    // though the callback reads it verbatim.
    ...(returnTo ? { r: returnTo } : {}),
  });
  const body = Buffer.from(payload, "utf8").toString("base64url");
  return `${body}.${sign(body)}`;
}

/**
 * Verify a state token and return the embedded userId, or null when it is
 * forged, malformed, expired, or minted for a DIFFERENT purpose.
 *
 * Constant-time signature compare; never throws on attacker-controlled input
 * (the value arrives as a raw query param from a browser redirect).
 */
/**
 * The whole verified payload. `returnTo` is where the person started the link
 * from, when the start route signed one in — see `createDiscordLinkState`.
 */
export interface DiscordLinkStatePayload {
  readonly userId: string;
  readonly returnTo: string | null;
}

/** Back-compat shim: the userId alone. */
export function verifyDiscordLinkState(
  state: string | null | undefined,
): string | null {
  return verifyDiscordLinkStatePayload(state)?.userId ?? null;
}

export function verifyDiscordLinkStatePayload(
  state: string | null | undefined,
): DiscordLinkStatePayload | null {
  if (!state || typeof state !== "string") return null;
  const dot = state.lastIndexOf(".");
  if (dot === -1) return null;
  const body = state.slice(0, dot);
  const sig = state.slice(dot + 1);

  let expected: string;
  try {
    expected = sign(body);
  } catch {
    // NEXTAUTH_SECRET missing — cannot verify, so nothing is trusted.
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
      r?: unknown;
    };
    if (parsed.p !== PURPOSE) return null;
    if (!parsed.u || typeof parsed.u !== "string") return null;
    if (typeof parsed.t !== "number") return null;
    if (Date.now() - parsed.t > STATE_TTL_MS) return null;
    // A leading "/" and nothing else is not an allowlist — the START route is
    // where the allowlist lives. This only refuses a value that could not have
    // come from us at all (a protocol-relative "//evil.example" included).
    const returnTo =
      typeof parsed.r === "string" &&
      parsed.r.startsWith("/") &&
      !parsed.r.startsWith("//")
        ? parsed.r
        : null;
    return { userId: parsed.u, returnTo };
  } catch {
    return null;
  }
}

/**
 * NOTE (merge 2026-08-10): a second `isSnowflake` was defined here on main,
 * accepting 17-20 digits. It is NOT re-exported from this module, because the
 * canonical predicate already lives in `lib/discord/community-config.ts` and
 * deliberately accepts 15-21 digits so a valid-but-unusual id is never the
 * reason a link is refused. Two predicates with DIFFERENT ranges over the same
 * value is a bug waiting to happen, so there is exactly one. Import it from
 * `@/lib/discord/community-config`.
 */
