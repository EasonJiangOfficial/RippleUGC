/**
 * lib/discord/commands/interaction.ts — PURE parsers for a Discord interaction
 * envelope. No Prisma, no fetch, no env: everything here is a total function
 * over UNTRUSTED JSON, so it can be exhaustively tested without a database.
 *
 * Every value read here arrives from the public internet. The signature check
 * in app/api/webhooks/discord proves the body came from Discord — it proves
 * NOTHING about the shape of `data.options`, which is why each accessor below
 * walks the tree defensively and returns null rather than trusting a cast.
 * (The MODAL_SUBMIT path in lib/messaging/decision.ts takes the same posture
 * for the same reason.)
 */
import {
  DISCORD_RESPONSE_MESSAGE,
  DISCORD_RESPONSE_AUTOCOMPLETE_RESULT,
  DISCORD_RESPONSE_DEFERRED_CHANNEL_MESSAGE,
  DISCORD_FLAG_EPHEMERAL,
} from "@/lib/messaging/discord";

/** The subset of an APPLICATION_COMMAND / AUTOCOMPLETE interaction we read. */
export interface CommandInteraction {
  type?: number;
  data?: {
    name?: string;
    options?: unknown;
  };
  member?: {
    user?: { id?: string; username?: string; global_name?: string };
    /**
     * The caller's GUILD ROLE snowflakes, as Discord computes them. Typed
     * `unknown` rather than `string[]` on purpose: it is untrusted JSON like
     * every other field here, so the consumer
     * (lib/discord/commands/guild-org.ts callerRoleIds) shape-checks it and a
     * malformed value reads as "no roles" ⇒ refusal, rather than being cast
     * into a truthy list.
     *
     * THIS IS THE AUTHORISATION CREDENTIAL for a caller with no linked Ripple
     * account — see guild-org.ts. Discord omits `member` entirely in a DM.
     */
    roles?: unknown;
  };
  user?: { id?: string; username?: string; global_name?: string };
  channel_id?: string;
  guild_id?: string;
  /**
   * The interaction's own token — needed ONLY by `/trending`
   * (lib/discord/commands/handle.ts), which defers (type 5) and hands this
   * to the worker so it can PATCH the follow-up confirmation later
   * (tmp/PLAN-discord-trending-drops.md §8.3). Every other command answers
   * immediately and never reads this field. Trustworthy like every other
   * field here: the whole envelope is Ed25519-verified upstream in
   * app/api/webhooks/discord before handleDiscordCommand ever sees it.
   */
  token?: string;
  /** The bot's own application id, as Discord echoes it on every
   *  interaction — read by `/trending` as a fallback source for the
   *  follow-up PATCH URL when DISCORD_APP_ID/DISCORD_CLIENT_ID is unset. */
  application_id?: string;
}

/** The JSON body of an interaction response (what the route returns). */
export interface InteractionResponse {
  type: number;
  data?: Record<string, unknown>;
}

/**
 * The Discord snowflake of the human who ran the command.
 *
 * `member.user` in a guild, `user` in a DM — Discord populates exactly one.
 * Returns null when neither is a plausible snowflake, and the caller refuses
 * rather than proceeding with a placeholder: this id IS the identity, so
 * "unknown" must never be treated as a user.
 */
export function commandActorId(interaction: CommandInteraction): string | null {
  const raw = interaction.member?.user?.id ?? interaction.user?.id;
  if (typeof raw !== "string") return null;
  if (!/^\d{17,20}$/.test(raw)) return null;
  return raw;
}

/** One option as Discord sends it, after shape-checking. */
interface RawOption {
  name: string;
  value: unknown;
  focused: boolean;
}

/**
 * Shape-check `data.options` into a flat list. Anything that is not an array of
 * objects with a string `name` is discarded silently — a malformed option is
 * indistinguishable from an absent one, and both must end in the same "you
 * didn't give me X" reply rather than a crash.
 *
 * Only the FLAT option list is read: the registered commands (see
 * definitions.ts) declare no sub-commands or groups, so a nested tree can only
 * arrive from something we did not register.
 */
function rawOptions(options: unknown): RawOption[] {
  if (!Array.isArray(options)) return [];
  const out: RawOption[] = [];
  for (const entry of options) {
    if (typeof entry !== "object" || entry === null) continue;
    const o = entry as { name?: unknown; value?: unknown; focused?: unknown };
    if (typeof o.name !== "string") continue;
    out.push({ name: o.name, value: o.value, focused: o.focused === true });
  }
  return out;
}

/**
 * A STRING option's value, trimmed, or null when absent/blank/not a string.
 *
 * Numbers are NOT coerced: every option this feature registers is a STRING, so
 * a numeric value means the payload did not come from our registration and is
 * treated as missing.
 */
export function stringOption(
  interaction: CommandInteraction,
  name: string,
): string | null {
  const found = rawOptions(interaction.data?.options).find((o) => o.name === name);
  if (!found || typeof found.value !== "string") return null;
  const trimmed = found.value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** The command name (`remind` / `note`), or null. */
export function commandName(interaction: CommandInteraction): string | null {
  const name = interaction.data?.name;
  return typeof name === "string" && name.length > 0 ? name : null;
}

/**
 * The option the user is CURRENTLY typing in, on an autocomplete interaction.
 * Discord marks exactly one option `focused: true`. Returns its name and the
 * partial text typed so far (possibly empty — an autocomplete fires on focus,
 * before a single character is typed, and an empty query must list the roster
 * rather than nothing).
 */
export function focusedOption(
  interaction: CommandInteraction,
): { name: string; query: string } | null {
  const found = rawOptions(interaction.data?.options).find((o) => o.focused);
  if (!found) return null;
  return {
    name: found.name,
    query: typeof found.value === "string" ? found.value.trim() : "",
  };
}

/** Discord's hard cap on a reply's `content`. */
const DISCORD_MESSAGE_MAX = 2000;

/**
 * An EPHEMERAL reply — visible only to the person who ran the command, and it
 * never lands in the channel.
 *
 * Ephemeral is the default for EVERY reply this feature sends, success or
 * failure, because the subject matter is private org data about a named person:
 * a public "Reminder set for Sam: chase the missed call" would publish a
 * manager's private note to a whole server. The command text itself is only
 * ever shown to its author when the reply is ephemeral.
 */
export function ephemeralReply(content: string): InteractionResponse {
  return {
    type: DISCORD_RESPONSE_MESSAGE,
    data: {
      flags: DISCORD_FLAG_EPHEMERAL,
      content: content.slice(0, DISCORD_MESSAGE_MAX),
      // Belt and braces: a creator's own display name is echoed back in these
      // replies, and a name containing "@everyone" must not ping a server.
      allowed_mentions: { parse: [] },
    },
  };
}

/**
 * A DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE (type 5) reply, ephemeral — the ONE
 * response `/trending` sends synchronously (tmp/PLAN-discord-trending-drops.md
 * §8.3). Discord shows "<bot> is thinking..." until a worker PATCHes
 * `/webhooks/{app}/{token}/messages/@original` with the real confirmation.
 * Every OTHER command on this endpoint answers immediately
 * (see lib/discord/commands/handle.ts's module doc for why) — this is the
 * escape hatch that doc names, used for exactly one command.
 */
export function deferredEphemeralReply(): InteractionResponse {
  return {
    type: DISCORD_RESPONSE_DEFERRED_CHANNEL_MESSAGE,
    data: { flags: DISCORD_FLAG_EPHEMERAL },
  };
}

/** Discord's caps on one autocomplete choice, and on the list. */
export const AUTOCOMPLETE_CHOICE_NAME_MAX = 100;
export const AUTOCOMPLETE_CHOICE_VALUE_MAX = 100;
export const AUTOCOMPLETE_MAX_CHOICES = 25;

/** One autocomplete suggestion. */
export interface AutocompleteChoice {
  name: string;
  value: string;
}

/**
 * An APPLICATION_COMMAND_AUTOCOMPLETE_RESULT. Choices are hard-clamped to
 * Discord's limits HERE rather than at each call site: exceeding any of them
 * makes Discord reject the whole response with a 400, which the user sees as an
 * autocomplete box that silently never populates.
 */
export function autocompleteReply(
  choices: readonly AutocompleteChoice[],
): InteractionResponse {
  return {
    type: DISCORD_RESPONSE_AUTOCOMPLETE_RESULT,
    data: {
      choices: choices.slice(0, AUTOCOMPLETE_MAX_CHOICES).map((c) => ({
        name: c.name.slice(0, AUTOCOMPLETE_CHOICE_NAME_MAX),
        value: c.value.slice(0, AUTOCOMPLETE_CHOICE_VALUE_MAX),
      })),
    },
  };
}
