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

/** Discord channel type 4 — a CATEGORY. Every id this product files a channel
 *  under must be this type; a role id or a text-channel id pasted into a
 *  category env var is invisible until a provision run fails. */
export const CHANNEL_TYPE_GUILD_CATEGORY = 4;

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
  /**
   * Network failure, 5xx, or anything unclassified.
   *
   * `status` distinguishes a DEFINITE non-2xx HTTP response (a real
   * `MessagingApiError` with a status code — e.g. a genuine 500) from a
   * request whose outcome is unknown (a thrown network/timeout error, which
   * carries no status at all). This is exactly the ambiguity
   * lib/discord/trending/deliver.ts's docstring calls out as unresolved by
   * this module alone: "a definite 5xx is safe to retry the SAME way 429
   * is, but a timeout where the request may have already reached Discord is
   * not." The trending-drops delivery worker (worker/trending-drops.ts)
   * reads this field to pick `server_error` (status defined) vs `ambiguous`
   * (status undefined) — every OTHER existing caller of this module ignores
   * the new field, so this is additive and does not change any current
   * classification.
   */
  | { readonly kind: "unavailable"; readonly message: string; readonly status?: number };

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
        // A DEFINITE response from Discord with a real (non-4xx/429) status
        // code — e.g. a genuine 500. Distinct from the network-throw branch
        // below, which has no status at all.
        return {
          kind: "unavailable",
          message: "Discord is unreachable right now.",
          status: err.status,
        };
    }
  }
  // No MessagingApiError at all — a network failure, timeout, or abort. The
  // request's fate is UNKNOWN (it may have already reached Discord), which is
  // why `status` is omitted here and present above.
  return { kind: "unavailable", message: "Discord is unreachable right now." };
}

function botAuth(botToken: string): Record<string, string> {
  return { Authorization: `Bot ${botToken}`, "Content-Type": "application/json" };
}

// ─────────────────────────────────────────────────────────────────────────
// ─── READ-ONLY introspection (the admin Discord health panel) ────────────
// ─────────────────────────────────────────────────────────────────────────
// Four GETs and nothing else. Tonight three separate things were broken and
// none of them showed anywhere in Ripple: the bot was not in the guild at
// all, a category denied it access, and the bot's own role sat BELOW the
// roles it must grant. Every one of those is answerable from a plain read,
// and every one of them cost an hour of hand-rolled API probing to find.
//
// ⚠️ NOTHING HERE WRITES. These helpers exist so an operator can be told what
// is wrong; fixing it is a human action in Discord's own UI.

/** GET /users/@me for a BOT token — identity, and therefore token validity. */
export interface DiscordCurrentUser {
  readonly id: string;
  readonly username?: string;
  readonly global_name?: string | null;
  readonly bot?: boolean;
}

/**
 * GET /users/@me — "is this token valid, and WHICH bot is it?".
 *
 * The cheapest possible liveness probe: it needs no guild, no intent and no
 * permission, so a 401 here is unambiguously "the token is wrong or revoked"
 * rather than "the bot is misconfigured somewhere in the guild". That
 * separation is the whole reason this is the FIRST check.
 */
export async function fetchCurrentUser(
  botToken: string,
): Promise<DiscordResult<DiscordCurrentUser>> {
  try {
    const user = await httpRequest<DiscordCurrentUser>(`${DISCORD_API}/users/@me`, {
      method: "GET",
      headers: botAuth(botToken),
    });
    if (!user || typeof user.id !== "string" || user.id.length === 0) {
      return { ok: false, failure: { kind: "unavailable", message: "Discord returned no user." } };
    }
    return { ok: true, value: user };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

export interface DiscordGuild {
  readonly id: string;
  readonly name?: string;
}

/**
 * GET /guilds/{guild} — "IS THE BOT IN THIS SERVER?".
 *
 * ⚠️ A 404 HERE MEANS NOT INVITED, NOT "WRONG ID", and the distinction is the
 * single most expensive thing to get wrong. A bot token can only see guilds it
 * has been added to, so Discord answers 404 Unknown Guild for a perfectly
 * correct id belonging to a server the bot was never invited to. Reading that
 * 404 as a typo sends an operator to re-check a value that was right all along
 * — which is exactly what happened, and it cost an hour.
 */
export async function fetchGuild(
  botToken: string,
  guildId: string,
): Promise<DiscordResult<DiscordGuild>> {
  try {
    const guild = await httpRequest<DiscordGuild>(
      `${DISCORD_API}/guilds/${encodeURIComponent(guildId)}`,
      { method: "GET", headers: botAuth(botToken) },
    );
    if (!guild || typeof guild.id !== "string" || guild.id.length === 0) {
      return { ok: false, failure: { kind: "unavailable", message: "Discord returned no guild." } };
    }
    return { ok: true, value: guild };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

/** A guild role. `position` is what decides whether the bot may grant it. */
export interface DiscordRole {
  readonly id: string;
  readonly name: string;
  readonly position: number;
}

/**
 * GET /guilds/{guild}/roles — every role with its NAME and its POSITION.
 *
 * ONE call answers three separate questions (does each configured role id
 * exist? what is it called? is the bot's own highest role above it?), which is
 * why the health panel never fires a request per role.
 *
 * Requires no privileged intent.
 */
export async function fetchGuildRoles(
  botToken: string,
  guildId: string,
): Promise<DiscordResult<DiscordRole[]>> {
  try {
    const roles = await httpRequest<DiscordRole[]>(
      `${DISCORD_API}/guilds/${encodeURIComponent(guildId)}/roles`,
      { method: "GET", headers: botAuth(botToken) },
    );
    return { ok: true, value: Array.isArray(roles) ? roles : [] };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

export interface DiscordChannel {
  readonly id: string;
  readonly name?: string;
  readonly type: number;
  readonly parent_id?: string | null;
}

/**
 * GET /channels/{channel} — resolve one channel/category DIRECTLY.
 *
 * ⚠️ THE DIRECT READ IS THE POINT. A category can appear in the guild's own
 * channel listing and still answer 403 on this endpoint, because the listing
 * reflects the guild while this reflects the CHANNEL's permission overwrites.
 * That is the exact shape of the "Editors" failure: it looked present
 * everywhere an operator would think to look, and denied the bot access at the
 * only moment that mattered.
 */
export async function fetchChannel(
  botToken: string,
  channelId: string,
): Promise<DiscordResult<DiscordChannel>> {
  try {
    const channel = await httpRequest<DiscordChannel>(
      `${DISCORD_API}/channels/${encodeURIComponent(channelId)}`,
      { method: "GET", headers: botAuth(botToken) },
    );
    if (!channel || typeof channel.id !== "string" || channel.id.length === 0) {
      return {
        ok: false,
        failure: { kind: "unavailable", message: "Discord returned no channel." },
      };
    }
    return { ok: true, value: channel };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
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
  nonce?: string,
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
          // OPTIONAL and OMITTED unless a caller supplies one, so every
          // existing call site sends a byte-identical body. `enforce_nonce`
          // makes Discord itself reject a repeat of the same nonce in the same
          // channel, which is the only de-duplication that survives two app
          // replicas — see `postChannelEmbed` above, which has always done this.
          // ⚠️ Discord caps a nonce at 25 characters; the caller must clamp.
          ...(nonce ? { nonce, enforce_nonce: true } : {}),
        }),
      },
    );
    return { ok: true, value: message ?? { id: "" } };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

/**
 * PUT /guilds/{guild}/members/{user}/roles/{role} — give one member one role.
 *
 * Owner, 2026-08-14: *"there should be an automation that assigns them an
 * editor role"*.
 *
 * IDEMPOTENT AT DISCORD: adding a role the member already has answers 204, so
 * the caller needs no "do they have it already?" read and a re-run of the
 * provisioning sweep is free. Requires MANAGE_ROLES, and the bot's own highest
 * role must sit ABOVE the role being granted — Discord answers 403 when it does
 * not, which surfaces here as `forbidden` (an operator problem) and never as
 * `not_found` (a "this person isn't in the guild" answer).
 */
export async function addGuildMemberRole(
  botToken: string,
  guildId: string,
  discordUserId: string,
  roleId: string,
): Promise<DiscordResult<null>> {
  try {
    await httpRequest<unknown>(
      `${DISCORD_API}/guilds/${encodeURIComponent(guildId)}/members/` +
        `${encodeURIComponent(discordUserId)}/roles/${encodeURIComponent(roleId)}`,
      { method: "PUT", headers: botAuth(botToken) },
    );
    return { ok: true, value: null };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

/**
 * DELETE /guilds/{guild}/members/{user}/roles/{role} — TAKE A ROLE BACK.
 *
 * The missing half of the pair. Everything in this feature could GRANT a role
 * and nothing could ever remove one, so an editor who was revoked, or a member
 * who stopped being a creator, kept the role (and whatever it opens) forever.
 *
 * Same shape as the add: idempotent at Discord (removing a role the member does
 * not have answers 204), needs MANAGE_ROLES, and 403s when the bot's own
 * highest role sits below the role being removed.
 */
export async function removeGuildMemberRole(
  botToken: string,
  guildId: string,
  discordUserId: string,
  roleId: string,
): Promise<DiscordResult<null>> {
  try {
    await httpRequest<unknown>(
      `${DISCORD_API}/guilds/${encodeURIComponent(guildId)}/members/` +
        `${encodeURIComponent(discordUserId)}/roles/${encodeURIComponent(roleId)}`,
      { method: "DELETE", headers: botAuth(botToken) },
    );
    return { ok: true, value: null };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

/**
 * PATCH /channels/{id} — REPLACE a channel's permission overwrites wholesale.
 *
 * Used to re-apply `buildPrivateChannelOverwrites` to a channel that already
 * exists, which is the ONLY way a staff role removed from
 * DISCORD_COMMUNITY_STAFF_ROLE_IDS ever loses its read access to channels
 * created before the change.
 *
 * ⚠️ IT REPLACES, IT DOES NOT MERGE. That is deliberate and it is why the
 * caller passes the FULL desired set computed by the same pure builder the
 * create path uses: a merge would leave behind exactly the stale entries this
 * exists to remove. It also means anything hand-added in Discord is reverted,
 * which is the correct direction for a channel whose permissions are supposed
 * to be a function of configuration rather than of who last clicked something.
 */
export async function replaceChannelOverwrites(
  botToken: string,
  channelId: string,
  overwrites: readonly DiscordPermissionOverwrite[],
): Promise<DiscordResult<null>> {
  try {
    await httpRequest<unknown>(
      `${DISCORD_API}/channels/${encodeURIComponent(channelId)}`,
      {
        method: "PATCH",
        headers: botAuth(botToken),
        body: JSON.stringify({ permission_overwrites: overwrites }),
      },
    );
    return { ok: true, value: null };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

// ─────────────────────────────────────────────────────────────────────────
// ─── Discord trending-drops additions (U3, plan §4.3, §9.1, §10) ─────────
// ─────────────────────────────────────────────────────────────────────────
// Four calls the delivery state machine (lib/discord/trending/deliver.ts,
// already merged) needs: embed send, thread create, thread message send, and
// a reconciliation read for an UNKNOWN_SEND_RESULT outcome (plan §4.6 —
// "the thread id equals the source message id, so an ambiguous create is
// recovered by reading the message rather than by creating a second thread").
// Nonce minting (`mintNonce`/`buildChunkNonce`) already lives in deliver.ts —
// this module only SENDS whatever nonce the caller passes, exactly like
// postChannelMessage above never generates its own content.

/** A Discord embed object, kept to the fields this feature's message needs
 *  (thumbnail, platform/creator/metrics fields, a link) — not the full
 *  Discord embed schema. Every text field here is attacker-influenced (a
 *  creator's caption/handle), so plan §10's clamps (title <=256, description
 *  <=4096, field value <=1024, footer <=2048, total <=6000) are the
 *  CALLER'S responsibility (the embed-building unit, not this transport). */
export interface DiscordEmbed {
  readonly title?: string;
  readonly description?: string;
  readonly url?: string;
  readonly color?: number;
  readonly timestamp?: string;
  readonly thumbnail?: { readonly url: string };
  readonly image?: { readonly url: string };
  readonly fields?: readonly { readonly name: string; readonly value: string; readonly inline?: boolean }[];
  readonly footer?: { readonly text: string };
}

/**
 * POST /channels/{channel}/messages — an embed, with `nonce` +
 * `enforce_nonce: true` (plan §4.4: lets a resume after a crash recognize
 * "did this already land?" instead of blindly re-posting) and
 * `allowed_mentions: { parse: [] }` (plan §10 — a creator's display name or
 * caption containing `@everyone` must not ping the server).
 */
export async function postChannelEmbed(
  botToken: string,
  channelId: string,
  embed: DiscordEmbed,
  nonce: string,
): Promise<DiscordResult<{ id: string }>> {
  try {
    const message = await httpRequest<{ id: string }>(
      `${DISCORD_API}/channels/${encodeURIComponent(channelId)}/messages`,
      {
        method: "POST",
        headers: botAuth(botToken),
        body: JSON.stringify({
          embeds: [embed],
          nonce,
          enforce_nonce: true,
          allowed_mentions: { parse: [] },
        }),
      },
    );
    if (!message || typeof message.id !== "string" || message.id.length === 0) {
      return { ok: false, failure: { kind: "unavailable", message: "Discord returned no message id." } };
    }
    return { ok: true, value: message };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

/** Discord's documented valid values for `auto_archive_duration` (minutes) —
 *  60 / 1440 / 4320 / 10080 only (plan §10). Any other value is a REQUEST
 *  SHAPE BUG on the caller's part, not a Discord failure, so
 *  `createMessageThread` throws rather than sending a doomed request. */
export const VALID_THREAD_AUTO_ARCHIVE_DURATIONS = [60, 1440, 4320, 10080] as const;
export type ThreadAutoArchiveDuration = (typeof VALID_THREAD_AUTO_ARCHIVE_DURATIONS)[number];

/** Discord's thread-name cap. */
const THREAD_NAME_MAX_LENGTH = 100;

/**
 * POST /channels/{channel}/messages/{message}/threads — start a public
 * thread FROM an existing message. Requires `CREATE_PUBLIC_THREADS` AND
 * `SEND_MESSAGES_IN_THREADS` on the bot — `SEND_MESSAGES` alone does not
 * grant sending inside the thread this creates (plan §9.1). A message can
 * hold only one thread, and the created thread's id EQUALS the source
 * message's id (plan §4.3 step 4) — that identity is what makes
 * `fetchChannelMessage` below a safe reconciliation path instead of a
 * second thread-create attempt.
 *
 * `name` is clamped to Discord's 100-char thread-name cap here (defense in
 * depth — the caller should already be clamping an attacker-influenced
 * creator handle/caption before it reaches this far).
 */
export async function createMessageThread(
  botToken: string,
  channelId: string,
  messageId: string,
  name: string,
  autoArchiveDuration: ThreadAutoArchiveDuration,
): Promise<DiscordResult<{ id: string }>> {
  if (!(VALID_THREAD_AUTO_ARCHIVE_DURATIONS as readonly number[]).includes(autoArchiveDuration)) {
    throw new Error(
      `createMessageThread: invalid auto_archive_duration ${String(autoArchiveDuration)} — must be one of ${VALID_THREAD_AUTO_ARCHIVE_DURATIONS.join(", ")}`,
    );
  }
  try {
    const thread = await httpRequest<{ id: string }>(
      `${DISCORD_API}/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}/threads`,
      {
        method: "POST",
        headers: botAuth(botToken),
        body: JSON.stringify({
          name: name.slice(0, THREAD_NAME_MAX_LENGTH),
          auto_archive_duration: autoArchiveDuration,
        }),
      },
    );
    if (!thread || typeof thread.id !== "string" || thread.id.length === 0) {
      return { ok: false, failure: { kind: "unavailable", message: "Discord returned no thread id." } };
    }
    return { ok: true, value: thread };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

/**
 * POST /channels/{thread}/messages — a transcript chunk, sent INTO a thread
 * (a thread channel accepts the same create-message endpoint as any other
 * channel). Same nonce/enforce_nonce/allowed_mentions posture as
 * `postChannelEmbed`, per chunk (plan §4.4, §10).
 */
export async function postThreadMessage(
  botToken: string,
  threadId: string,
  content: string,
  nonce: string,
): Promise<DiscordResult<{ id: string }>> {
  try {
    const message = await httpRequest<{ id: string }>(
      `${DISCORD_API}/channels/${encodeURIComponent(threadId)}/messages`,
      {
        method: "POST",
        headers: botAuth(botToken),
        body: JSON.stringify({
          content,
          nonce,
          enforce_nonce: true,
          allowed_mentions: { parse: [] },
        }),
      },
    );
    return { ok: true, value: message ?? { id: "" } };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

/** The subset of GET /channels/{channel}/messages/{message}'s response this
 *  feature reads. `thread` is present when the message already started a
 *  thread — Discord's own record of the fact, which is what makes this a
 *  trustworthy reconciliation read instead of a guess. */
export interface DiscordMessageWithThread {
  readonly id: string;
  readonly thread?: { readonly id: string };
}

/**
 * GET /channels/{channel}/messages/{message} — the reconciliation read for
 * an `UNKNOWN_SEND_RESULT` outcome (plan §4.6: "an ambiguous create is
 * recovered by reading the message rather than by creating a second
 * thread"). A 404 means the original send never actually landed — reported
 * as the clean `not_found` answer, not thrown, so a caller can tell "it
 * never happened, retry" from "we don't know" (a genuine `unavailable`).
 */
export async function fetchChannelMessage(
  botToken: string,
  channelId: string,
  messageId: string,
): Promise<DiscordResult<DiscordMessageWithThread>> {
  try {
    const message = await httpRequest<DiscordMessageWithThread>(
      `${DISCORD_API}/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
      { method: "GET", headers: botAuth(botToken) },
    );
    if (!message || typeof message.id !== "string" || message.id.length === 0) {
      return { ok: false, failure: { kind: "unavailable", message: "Discord returned no message." } };
    }
    return { ok: true, value: message };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}
