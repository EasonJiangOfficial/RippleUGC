/**
 * lib/discord/rest.ts — the narrow slice of Discord's HTTP API these two
 * features need, with 429 handled EXPLICITLY.
 *
 * Transport is `lib/messaging/http.ts` (`httpRequest` -> `MessagingApiError`
 * carrying `{status, body}`) — the same wrapper the existing Discord messaging
 * provider uses. No new dependency, and one place already knows how to turn a
 * non-2xx into a typed error.
 *
 * ═══ WHY EVERY CALL RETURNS A RESULT INSTEAD OF THROWING ═══════════════════
 * Both callers must FAIL CLOSED without failing LOUD: the auto-editing gate
 * has to refuse and explain, and the provisioning sweep has to skip a member
 * and keep going. A thrown error forces every call site to re-derive "was that
 * a 404 (not a member) or a 403 (our bot is broken)?" from a string. So the
 * classification happens exactly once, here.
 *
 * ═══ RATE LIMITS ARE REAL ══════════════════════════════════════════════════
 * Discord answers 429 with a JSON body `{ message, retry_after, global }`
 * where `retry_after` is SECONDS (a float, e.g. 0.75) — NOT milliseconds, and
 * NOT the same units as the `Retry-After` header on some other APIs. Reading
 * it as ms is the classic bug: it turns a 750 ms backoff into 750 ms of
 * hammering. `retryAfterMs` below does the conversion once, and every caller
 * honours it AS GIVEN — this module never sleeps or retries on its own, it
 * just reports the failure, so a low ceiling here does not protect anything
 * inside this file. It used to be clamped to 5 minutes on the theory that a
 * caller might sleep for it; no caller does. `MAX_RETRY_AFTER_MS` is now only
 * a sanity ceiling against a garbled/hostile value (defense in depth, not a
 * real Discord scenario) — every genuine `retry_after` Discord sends is
 * passed through untouched, and each caller decides for itself how to spend
 * that wait (cache TTL, persisted deadline, …).
 *
 * `global: true` means the whole bot TOKEN is limited, not just this route's
 * bucket — `classifyDiscordError` carries that flag through `DiscordFailure`
 * so a caller can pause everything it does with this token, not just retry
 * the one call that got the 429.
 *
 * NO next/*, NO next-auth, NO react: the Railway worker imports this.
 * SECRETS: the bot token is only ever an Authorization header. It is never
 * placed in a URL, a log line, or an error message.
 */
import { httpRequest, MessagingApiError } from "@/lib/messaging/http";

/** Discord HTTP API base (v10) — same version the messaging provider pins. */
export const DISCORD_API = "https://discord.com/api/v10";

/** Discord channel type 0 — a normal guild text channel. */
export const CHANNEL_TYPE_GUILD_TEXT = 0;

/**
 * Sanity ceiling on an honoured retry-after — NOT calibrated to any caller's
 * tick length (nothing in this module sleeps, so there is no tick to wedge).
 * It exists only so a garbled or hostile `retry_after` (a malformed response,
 * a compromised/misbehaving endpoint) cannot pin a caller's backoff — a cache
 * TTL, a persisted "retry not before" deadline — open-endedly. 1 hour is far
 * beyond any `retry_after` Discord's own docs show (even severe global limits
 * are documented in minutes, not hours), so it never clips a real value.
 */
export const MAX_RETRY_AFTER_MS = 60 * 60_000;

/** Why a Discord call did not succeed. Exhaustive by construction. */
export type DiscordFailure =
  /** 429 — back off for `retryAfterMs` before the next call. `global` means
   *  the whole bot token is limited, not just this route's bucket: a caller
   *  should pause everything it does with this token, not just this call. */
  | {
      readonly kind: "rate_limited";
      readonly retryAfterMs: number;
      readonly global: boolean;
      readonly message: string;
    }
  /** 401 — the bot token is wrong/revoked. Operator action, not user action. */
  | { readonly kind: "unauthorized"; readonly message: string }
  /** 403 — the bot is in the guild but lacks a permission or a privileged intent. */
  | { readonly kind: "forbidden"; readonly message: string }
  /** 404 — the thing does not exist. For a member lookup this means NOT A MEMBER. */
  | { readonly kind: "not_found"; readonly message: string }
  /** Network failure, 5xx, or anything unclassified. */
  | { readonly kind: "unavailable"; readonly message: string };

export type DiscordResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: DiscordFailure };

/**
 * Convert Discord's `retry_after` (SECONDS, possibly fractional) into
 * milliseconds. Missing/NaN/negative -> a 1 s floor so a caller always has a
 * usable number; absurd values are clamped to MAX_RETRY_AFTER_MS.
 */
export function retryAfterMs(body: unknown): number {
  const raw =
    typeof body === "object" && body !== null
      ? (body as { retry_after?: unknown }).retry_after
      : undefined;
  const seconds = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) return 1_000;
  return Math.min(Math.ceil(seconds * 1000), MAX_RETRY_AFTER_MS);
}

/** Discord's `global` flag on a 429 body — the whole bot token is limited. */
function isGlobalRateLimit(body: unknown): boolean {
  return (
    typeof body === "object" && body !== null && (body as { global?: unknown }).global === true
  );
}

/**
 * Map a caught transport error onto a {@link DiscordFailure}. Never rethrows,
 * never includes credentials (the transport already strips query strings and
 * the token never leaves the header).
 */
export function classifyDiscordError(err: unknown): DiscordFailure {
  if (err instanceof MessagingApiError) {
    switch (err.status) {
      case 429:
        return {
          kind: "rate_limited",
          retryAfterMs: retryAfterMs(err.body),
          global: isGlobalRateLimit(err.body),
          message: "Discord is rate limiting us.",
        };
      case 401:
        return { kind: "unauthorized", message: "Discord rejected the bot token." };
      case 403:
        return {
          kind: "forbidden",
          message:
            "Discord refused the request: the bot is missing a permission or a " +
            "privileged intent.",
        };
      case 404:
        return { kind: "not_found", message: "Discord returned not found." };
      default:
        return { kind: "unavailable", message: "Discord is unreachable right now." };
    }
  }
  return { kind: "unavailable", message: "Discord is unreachable right now." };
}

function botAuth(botToken: string): Record<string, string> {
  return { Authorization: `Bot ${botToken}`, "Content-Type": "application/json" };
}

/** Shape of a guild member as far as anything here cares. */
export interface DiscordGuildMember {
  readonly user?: { readonly id?: string; readonly username?: string; readonly global_name?: string | null };
  readonly nick?: string | null;
  readonly roles?: readonly string[];
  readonly joined_at?: string;
}

/**
 * GET /guilds/{guild}/members/{user} — the membership question, asked with the
 * BOT token so the user never has to re-OAuth.
 *
 * A 404 is the ANSWER "not a member", not an error: it is returned as
 * `{ ok: false, failure: { kind: "not_found" } }` and the caller reads it as a
 * clean negative. Everything else is a genuine failure the caller must fail
 * CLOSED on.
 *
 * NOTE for the operator: this endpoint requires the SERVER MEMBERS INTENT to
 * be enabled on the application (Developer Portal -> Bot -> Privileged Gateway
 * Intents). Without it Discord answers 403, which surfaces as `forbidden` —
 * deliberately distinct from `not_found` so "our bot is misconfigured" can
 * never be mistaken for "this creator has not joined".
 */
export async function fetchGuildMember(
  botToken: string,
  guildId: string,
  discordUserId: string,
): Promise<DiscordResult<DiscordGuildMember>> {
  try {
    const member = await httpRequest<DiscordGuildMember>(
      `${DISCORD_API}/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(discordUserId)}`,
      { method: "GET", headers: botAuth(botToken) },
    );
    return { ok: true, value: member ?? {} };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

/**
 * GET /guilds/{guild}/members?limit&after — one page of the member list.
 *
 * Discord caps `limit` at 1000 and paginates by the HIGHEST user id seen
 * (`after`), not by an offset. Also gated on the SERVER MEMBERS INTENT.
 */
export async function listGuildMembers(
  botToken: string,
  guildId: string,
  options: { readonly limit?: number; readonly after?: string } = {},
): Promise<DiscordResult<DiscordGuildMember[]>> {
  const limit = Math.min(Math.max(options.limit ?? 1000, 1), 1000);
  const params = new URLSearchParams({ limit: String(limit) });
  if (options.after) params.set("after", options.after);
  try {
    const page = await httpRequest<DiscordGuildMember[]>(
      `${DISCORD_API}/guilds/${encodeURIComponent(guildId)}/members?${params.toString()}`,
      { method: "GET", headers: botAuth(botToken) },
    );
    return { ok: true, value: Array.isArray(page) ? page : [] };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

/** A Discord permission overwrite as the create-channel API accepts it. */
export interface DiscordPermissionOverwrite {
  /** Role id (type 0) or user id (type 1). */
  readonly id: string;
  /** 0 = role, 1 = member. */
  readonly type: 0 | 1;
  /** Permission bitfield as a DECIMAL STRING (Discord rejects numbers > 2^53). */
  readonly allow: string;
  readonly deny: string;
}

/** The body of POST /guilds/{guild}/channels. */
export interface CreateGuildChannelPayload {
  readonly name: string;
  readonly type: number;
  readonly topic?: string;
  readonly parent_id?: string;
  readonly permission_overwrites: readonly DiscordPermissionOverwrite[];
}

/** POST /guilds/{guild}/channels — create one channel. Requires MANAGE_CHANNELS. */
export async function createGuildChannel(
  botToken: string,
  guildId: string,
  payload: CreateGuildChannelPayload,
): Promise<DiscordResult<{ id: string; name?: string }>> {
  try {
    const channel = await httpRequest<{ id: string; name?: string }>(
      `${DISCORD_API}/guilds/${encodeURIComponent(guildId)}/channels`,
      { method: "POST", headers: botAuth(botToken), body: JSON.stringify(payload) },
    );
    if (!channel || typeof channel.id !== "string" || channel.id.length === 0) {
      return {
        ok: false,
        failure: { kind: "unavailable", message: "Discord returned no channel id." },
      };
    }
    return { ok: true, value: channel };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

/**
 * POST /channels/{channel}/messages — plain content only (no embeds needed).
 *
 * `allowed_mentions` is ALWAYS sent and is an ALLOWLIST: `parse: []` disables
 * @everyone/@here/role mentions outright, and only the explicitly-passed user
 * ids can ping. The message body embeds a member display name that is
 * attacker-controlled, so without this a creator could name themselves
 * `@everyone` and make our own bot mass-ping the server.
 */
export async function postChannelMessage(
  botToken: string,
  channelId: string,
  content: string,
  mentionUserIds: readonly string[] = [],
): Promise<DiscordResult<{ id: string }>> {
  try {
    const message = await httpRequest<{ id: string }>(
      `${DISCORD_API}/channels/${encodeURIComponent(channelId)}/messages`,
      {
        method: "POST",
        headers: botAuth(botToken),
        body: JSON.stringify({
          content,
          allowed_mentions: { parse: [], users: [...mentionUserIds] },
        }),
      },
    );
    return { ok: true, value: message ?? { id: "" } };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}
