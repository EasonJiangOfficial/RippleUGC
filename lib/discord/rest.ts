/**
 * lib/discord/rest.ts — the narrow slice of Discord's HTTP API the membership
 * check and the provisioning sweep need, with 429 handled EXPLICITLY.
 *
 * Transport is `lib/messaging/http.ts` (`httpRequest` -> `MessagingApiError`
 * carrying `{status, body}`) — the same wrapper the existing Discord messaging
 * provider (`lib/messaging/discord.ts`) already uses. No new dependency, and
 * one place already knows how to turn a non-2xx into a typed error.
 *
 * ═══ WHY EVERY CALL RETURNS A RESULT INSTEAD OF THROWING ═══════════════════
 * Both callers must FAIL CLOSED without failing LOUD: the membership check has
 * to refuse and explain, and the provisioning sweep has to skip a member and
 * keep going. A thrown error forces every call site to re-derive "was that a
 * 404 (not a member) or a 403 (our bot is broken)?" from a string. So the
 * classification happens exactly once, here.
 *
 * ═══ RATE LIMITS ARE REAL ══════════════════════════════════════════════════
 * Discord answers 429 with a JSON body `{ message, retry_after, global }`
 * where `retry_after` is SECONDS (a float, e.g. 0.75) — NOT milliseconds, and
 * NOT the same units as the `Retry-After` header on some other APIs. Reading
 * it as ms is the classic bug: it turns a 750 ms backoff into 750 ms of
 * hammering. `retryAfterMs` below does the conversion once.
 *
 * ⚠️ THIS MODULE NEVER SLEEPS AND NEVER RETRIES. It reports the failure and
 * the wait Discord asked for; each caller decides how to spend that wait — the
 * membership check as a cache TTL, the sweep as a Redis-persisted "do not
 * attempt before" deadline that survives to the next tick and to another
 * replica. A retry loop in here would be invisible to both and would multiply
 * the very requests the 429 is asking us to stop making.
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
export const DISCORD_REST_API = "https://discord.com/api/v10";

/** Discord channel type 0 — a normal guild text channel. */
export const CHANNEL_TYPE_GUILD_TEXT = 0;

/**
 * Sanity ceiling on a reported retry-after — NOT calibrated to any caller's
 * tick length (nothing in this module sleeps, so there is no tick to wedge).
 * It exists only so a garbled or hostile `retry_after` cannot pin a caller's
 * backoff — a cache TTL, a persisted deadline — open-endedly. 1 hour is far
 * beyond any `retry_after` Discord's own docs show (even severe global limits
 * are documented in minutes), so it never clips a real value.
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
   * `MessagingApiError` with a status code, e.g. a genuine 500) from a request
   * whose outcome is UNKNOWN (a thrown network/timeout error, which carries no
   * status at all — it may already have reached Discord).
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
 * Discord's own sentence for a failure, when its error body carries one.
 * `{ "message": "Maximum number of channels in category reached", "code": 30013 }`
 * becomes `Maximum number of channels in category reached (code 30013)`.
 * Anything else (an HTML error page, an empty body, a hostile shape) is `null`
 * so the caller falls back to its own wording rather than echoing junk.
 */
export function discordErrorMessage(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const { message, code } = body as { message?: unknown; code?: unknown };
  if (typeof message !== "string" || message.trim().length === 0) return null;
  const suffix = typeof code === "number" ? ` (code ${code})` : "";
  const nested = discordFieldErrors(body);
  const detail = nested.length > 0 ? `: ${nested.join("; ")}` : "";
  return `${message.trim().slice(0, 200)}${detail}${suffix}`;
}

/**
 * ⚠️ THE SENTENCE THAT MATTERS IS NESTED, AND THROWING IT AWAY COST US FIVE
 * STRANDED MEMBERS.
 *
 * Discord reports a full category as a FIELD error, not a top-level one:
 *
 *   { "code": 50035, "message": "Invalid Form Body",
 *     "errors": { "parent_id": { "_errors": [
 *       { "code": "CHANNEL_PARENT_MAX_CHANNELS",
 *         "message": "Maximum number of channels in category reached (50)" } ] } } }
 *
 * `discordErrorMessage` read only `message` and `code`, so every affected
 * production row recorded `unavailable: [HTTP 400] Invalid Form Body (code
 * 50035)` — a sentence that names no cause at all — while the one that did was
 * sitting one level down in the same body. #1467 added the HTTP status and the
 * top-level message; this is the level below that.
 *
 * Walks the tree to a bounded depth and returns `"<field>: <message>"` lines.
 * Discord's error bodies carry no credentials (the token is only ever an
 * Authorization header), so quoting them leaks nothing.
 */
export function discordFieldErrors(body: unknown, maxDepth = 4): string[] {
  const out: string[] = [];
  const walk = (node: unknown, path: string, depth: number): void => {
    if (out.length >= 4 || depth > maxDepth) return;
    if (typeof node !== "object" || node === null) return;
    const errors = (node as { _errors?: unknown })._errors;
    if (Array.isArray(errors)) {
      for (const entry of errors) {
        if (out.length >= 4) return;
        const m = (entry as { message?: unknown })?.message;
        if (typeof m === "string" && m.trim().length > 0) {
          out.push(path ? `${path}: ${m.trim().slice(0, 160)}` : m.trim().slice(0, 160));
        }
      }
      return;
    }
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      walk(value, path ? `${path}.${key}` : key, depth + 1);
    }
  };
  walk((body as { errors?: unknown })?.errors, "", 0);
  return out;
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
        // A DEFINITE response from Discord with a real status code. Distinct
        // from the network-throw branch below, which has no status at all.
        //
        // ⚠️ AND IT MUST QUOTE DISCORD, NOT PARAPHRASE IT. "Discord is
        // unreachable right now." is FALSE for every status that lands here:
        // Discord answered. On 2026-08-24 two production rows sat parked on
        // `unavailable: [HTTP 400] Discord is unreachable right now.` and the
        // cause stayed unknowable, because the one sentence that said WHICH
        // 400 ("Maximum number of channels in category reached") was in
        // `err.body` and thrown away. #1467 added the status and got half way;
        // this is the other half.
        //
        // Discord's error body is `{ message, code }` and carries no
        // credentials (the token is only ever an Authorization header), so
        // quoting it leaks nothing. Truncated because `formatLastError` writes
        // this into a 500-char column.
        return {
          kind: "unavailable",
          message: discordErrorMessage(err.body) ?? "Discord returned an error with no explanation.",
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

/** Shape of a guild member as far as anything here cares. */
export interface DiscordGuildMember {
  readonly user?: {
    readonly id?: string;
    readonly username?: string;
    readonly global_name?: string | null;
    /**
     * Discord sends this on every member whose account is an APPLICATION
     * (a bot). It is absent, not `false`, on a human — so only `=== true`
     * may be read as "this is a bot", and an absent flag means human.
     * Provisioning skips bots on it; see `provisionMemberChannels`.
     */
    readonly bot?: boolean;
  };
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
      `${DISCORD_REST_API}/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(discordUserId)}`,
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
      `${DISCORD_REST_API}/guilds/${encodeURIComponent(guildId)}/members?${params.toString()}`,
      { method: "GET", headers: botAuth(botToken) },
    );
    return { ok: true, value: Array.isArray(page) ? page : [] };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}

/** A guild channel as far as the capacity count cares. */
export interface DiscordChannel {
  readonly id: string;
  readonly name?: string;
  readonly type: number;
  readonly parent_id?: string | null;
}

/**
 * GET /guilds/{guild}/channels — EVERY channel in the guild, in ONE request.
 *
 * This is the whole capacity answer: each entry carries `parent_id`, so one
 * response yields the child count of every category (against Discord's 50 cap)
 * AND the guild's own channel total (against its 500 cap).
 *
 * ⚠️ ONE CALL PER TICK, NEVER ONE PER MEMBER. The provisioning sweep shares its
 * rate-limit bucket with the user-facing membership check, so a per-member
 * probe would degrade sign-up at the exact moment somebody is signing up. See
 * `lib/discord/capacity.ts`.
 *
 * Needs no privileged intent — only View Channel on the guild.
 */
export async function listGuildChannels(
  botToken: string,
  guildId: string,
): Promise<DiscordResult<DiscordChannel[]>> {
  try {
    const channels = await httpRequest<DiscordChannel[]>(
      `${DISCORD_REST_API}/guilds/${encodeURIComponent(guildId)}/channels`,
      { method: "GET", headers: botAuth(botToken) },
    );
    return { ok: true, value: Array.isArray(channels) ? channels : [] };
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
      `${DISCORD_REST_API}/guilds/${encodeURIComponent(guildId)}/channels`,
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
 * ids can ping. The welcome message pings a member by id, and a member's own
 * display name is attacker-controlled, so without this a creator could name
 * themselves `@everyone` and make our own bot mass-ping the server.
 */
export async function postChannelMessage(
  botToken: string,
  channelId: string,
  content: string,
  mentionUserIds: readonly string[] = [],
): Promise<DiscordResult<{ id: string }>> {
  try {
    const message = await httpRequest<{ id: string }>(
      `${DISCORD_REST_API}/channels/${encodeURIComponent(channelId)}/messages`,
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

/**
 * PUT /guilds/{guild}/members/{user}/roles/{role} — give one member one role.
 *
 * IDEMPOTENT AT DISCORD: adding a role the member already has answers 204.
 * That makes the call SAFE to repeat, not FREE to repeat — it still spends the
 * same rate-limit bucket the user-facing membership check needs, which is why
 * `reconcileMemberRole` reads the member's actual roles (from a listing it has
 * already paid for) and only writes on a real difference.
 *
 * Requires MANAGE_ROLES, and the bot's own highest role must sit ABOVE the
 * role being granted — Discord answers 403 when it does not, which surfaces
 * here as `forbidden` (an operator problem) and never as `not_found`.
 */
export async function addGuildMemberRole(
  botToken: string,
  guildId: string,
  discordUserId: string,
  roleId: string,
): Promise<DiscordResult<null>> {
  try {
    await httpRequest<unknown>(
      `${DISCORD_REST_API}/guilds/${encodeURIComponent(guildId)}/members/` +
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
 * The other half of the pair. Without it an editor who is revoked, or a member
 * who stopped being a creator, keeps the role (and whatever it opens) forever.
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
      `${DISCORD_REST_API}/guilds/${encodeURIComponent(guildId)}/members/` +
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
    await httpRequest<unknown>(`${DISCORD_REST_API}/channels/${encodeURIComponent(channelId)}`, {
      method: "PATCH",
      headers: botAuth(botToken),
      body: JSON.stringify({ permission_overwrites: overwrites }),
    });
    return { ok: true, value: null };
  } catch (err) {
    return { ok: false, failure: classifyDiscordError(err) };
  }
}
