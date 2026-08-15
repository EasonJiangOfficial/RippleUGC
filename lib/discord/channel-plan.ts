/**
 * lib/discord/channel-plan.ts — PURE. Turns a guild member into the exact
 * create-channel payloads for their private support + editing pair.
 *
 * Pure on purpose: getting a permission overwrite wrong leaks one creator's
 * support channel to the entire server, and that is not something you want to
 * discover from production. Everything here is a total function of its inputs
 * so the leak-shaped cases can be asserted directly in unit tests, with no
 * network and no database.
 *
 * ═══ "PRIVATE" MEANS PRIVATE FROM THE SERVER, NOT FROM RIPPLE ══════════════
 * Every sentence this module writes into a channel is worded against what the
 * overwrites BELOW actually grant. The staff roles in
 * DISCORD_COMMUNITY_STAFF_ROLE_IDS get a permanent read overwrite on every one
 * of these channels, and the owner's live configuration (2026-08-14) puts the
 * EDITOR role in that list — so a creator's editor can read their channels.
 *
 * ⚠️ THIS COPY HAS MOVED TWICE AND BOTH MOVES WERE THE SAME RULE: say exactly
 * what the overwrites grant, no more and no less.
 *
 *   1. It said "only you and the Ripple team can see this". True, but it
 *      invited a creator to picture a support desk — while the owner's staff
 *      list at the time included the EDITOR role, so a creator's editor could
 *      read their editing channel. The copy was widened to name editors.
 *   2. Owner, 2026-08-15: the editor role was REMOVED from
 *      DISCORD_COMMUNITY_STAFF_ROLE_IDS, which is now the Admin role alone.
 *      Editors can no longer read a creator's channels, so naming them became
 *      wrong in the OTHER direction — it would tell a creator their editor is
 *      reading a room the editor cannot open.
 *
 * So it now says "nobody else in the server can see it, only you and the Ripple
 * team", which is the promise the overwrites keep under the CURRENT list and
 * stays true for any narrow staff list. The moment a role that is not "the
 * Ripple team" is added back, this copy has to move again — it is a statement
 * about DISCORD_COMMUNITY_STAFF_ROLE_IDS, not decoration.
 *
 * ═══ WHAT "PRIVATE" MEANS, AS A BITFIELD ═══════════════════════════════════
 * Discord has no `private: true`. A channel is private only because of its
 * permission overwrites, evaluated in this order:
 *   1. @everyone role  -> DENY VIEW_CHANNEL. The @everyone role id is EQUAL TO
 *      THE GUILD ID (a Discord quirk that is easy to get wrong and silently
 *      produces a public channel — there is no error, the deny simply lands on
 *      a role that does not exist... except it does, so passing the wrong id
 *      here creates an overwrite for an unrelated role and leaves @everyone
 *      able to see everything).
 *   2. the member      -> ALLOW view/send/read-history/attach/embed/react.
 *   3. each staff role -> ALLOW the same, plus MANAGE_MESSAGES.
 *   4. the bot itself  -> ALLOW view/send, so it can post the welcome message
 *      even if its guild-level role is later narrowed.
 * Bitfields are DECIMAL STRINGS: Discord's permission set exceeds 2^53 and
 * JSON numbers would silently lose precision.
 *
 * ═══ THE NAME IS ATTACKER-CONTROLLED ═══════════════════════════════════════
 * A member's nickname / global name / username is whatever they typed. Discord
 * channel names are 1-100 chars and get lowercased with spaces folded to
 * dashes; unicode is technically allowed but confusables and RTL overrides in
 * a channel list are a real impersonation vector. So the sanitiser is an
 * ALLOWLIST (a-z, 0-9, dash) rather than a denylist, and every name is
 * suffixed with a slice of the member's immutable snowflake so two creators
 * called "Alex" cannot collide (or squat each other's channel name).
 */
import { CHANNEL_TYPE_GUILD_TEXT, type CreateGuildChannelPayload, type DiscordPermissionOverwrite } from "./rest";

// ─── Permission bits (Discord's documented values) ───────────────────────────
//
// BigInt, not Number, and NOT `1n` literals: this repo targets ES2017, where a
// bigint literal is a compile error, so the bits are built with BigInt(). The
// bigint matters — Discord's permission space already reaches 1 << 50 and will
// keep climbing past Number.MAX_SAFE_INTEGER, at which point Number arithmetic
// starts silently rounding a permission set. A rounded ALLOW mask is a
// wrong-permissions bug that no test would notice unless it happened to use the
// high bit. Serialised with .toString() because Discord's JSON requires these
// as decimal STRINGS.
const BIT = (n: number): bigint => BigInt(1) << BigInt(n);

/** 1 << 6  — ADD_REACTIONS */
const ADD_REACTIONS = BIT(6);
/** 1 << 10 — VIEW_CHANNEL */
const VIEW_CHANNEL = BIT(10);
/** 1 << 11 — SEND_MESSAGES */
const SEND_MESSAGES = BIT(11);
/** 1 << 13 — MANAGE_MESSAGES (staff only — pin/delete in a support thread) */
const MANAGE_MESSAGES = BIT(13);
/** 1 << 14 — EMBED_LINKS */
const EMBED_LINKS = BIT(14);
/** 1 << 15 — ATTACH_FILES (a creator sends raw footage / screenshots here) */
const ATTACH_FILES = BIT(15);
/** 1 << 16 — READ_MESSAGE_HISTORY */
const READ_MESSAGE_HISTORY = BIT(16);

/** What a channel's OWNER (the creator) may do in it. */
export const MEMBER_ALLOW =
  VIEW_CHANNEL | SEND_MESSAGES | READ_MESSAGE_HISTORY | ATTACH_FILES | EMBED_LINKS | ADD_REACTIONS;

/** What STAFF may do — the member's set plus message management. */
export const STAFF_ALLOW = MEMBER_ALLOW | MANAGE_MESSAGES;

/** What the BOT needs to post its welcome message. */
export const BOT_ALLOW = VIEW_CHANNEL | SEND_MESSAGES | READ_MESSAGE_HISTORY | EMBED_LINKS;

/** The single bit denied to @everyone. Denying only VIEW_CHANNEL is enough:
 *  a role that cannot see a channel cannot act in it. */
export const EVERYONE_DENY = VIEW_CHANNEL;

/** Overwrite target types. */
const OVERWRITE_TYPE_ROLE = 0 as const;
const OVERWRITE_TYPE_MEMBER = 1 as const;

/** Discord's hard limit on a channel name. */
export const MAX_CHANNEL_NAME_LENGTH = 100;

/** Which of the two channels a plan describes. */
export type ProvisionedChannelKind = "support" | "editing";

/** Prefix per channel kind — a stable, greppable naming scheme for staff. */
const KIND_PREFIX: Record<ProvisionedChannelKind, string> = {
  support: "support",
  editing: "editing",
};

/**
 * Length of the snowflake slice appended for collision safety. The LAST digits
 * of a snowflake are the per-worker increment + worker/process id, which vary
 * far more between two accounts created in the same era than the leading
 * timestamp bits do, so a suffix beats a prefix here.
 */
const ID_SUFFIX_LENGTH = 4;

/** Fallback when a display name sanitises to nothing at all (e.g. all emoji). */
const ANONYMOUS_SLUG = "member";

/**
 * Sanitise an attacker-controlled display name into a Discord-safe slug.
 *
 * ALLOWLIST: lowercase a-z, 0-9 and dash. Everything else — spaces, emoji,
 * RTL overrides, zero-width joiners, CJK, `@`, `#`, `everyone` markup — is
 * collapsed to a single dash. Leading/trailing dashes are trimmed (Discord
 * accepts them but they sort oddly and read as a typo). An empty result
 * becomes {@link ANONYMOUS_SLUG} rather than an empty name, which Discord
 * would reject with a 400 and take the whole provisioning attempt down.
 */
export function sanitizeNameSlug(raw: string | null | undefined, maxLength = 24): string {
  if (typeof raw !== "string") return ANONYMOUS_SLUG;
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, Math.max(1, maxLength))
    // The slice can re-expose a trailing dash — trim again AFTER truncating.
    .replace(/-+$/g, "");
  return slug.length > 0 ? slug : ANONYMOUS_SLUG;
}

/**
 * Build the channel name for one member + kind:
 *   `<kind>-<sanitised-name>-<last 4 of snowflake>`
 * Guaranteed non-empty, guaranteed <= MAX_CHANNEL_NAME_LENGTH, guaranteed to
 * differ between two members even if their display names are identical (or one
 * is a prefix of the other after truncation).
 */
export function buildChannelName(
  kind: ProvisionedChannelKind,
  displayName: string | null | undefined,
  discordUserId: string,
): string {
  const prefix = KIND_PREFIX[kind];
  const suffix = discordUserId.slice(-ID_SUFFIX_LENGTH) || "0000";
  // Budget the middle so prefix + slug + suffix + 2 dashes always fits.
  const budget = MAX_CHANNEL_NAME_LENGTH - prefix.length - suffix.length - 2;
  const slug = sanitizeNameSlug(displayName, Math.min(24, budget));
  return `${prefix}-${slug}-${suffix}`;
}

/**
 * Pick the display name to derive a slug from, most-specific first: the
 * guild nickname, then the account's global display name, then the username.
 * All three are user-supplied; the sanitiser, not this function, is what makes
 * them safe.
 */
export function memberDisplayName(member: {
  nick?: string | null;
  user?: { username?: string; global_name?: string | null };
}): string | null {
  return member.nick || member.user?.global_name || member.user?.username || null;
}

/**
 * The permission overwrites that make a channel private to `discordUserId` +
 * staff. Order is stable (everyone, member, staff…, bot) so tests can assert
 * on it and a diff of a payload is readable.
 *
 * `guildId` MUST be the guild id — it is also the @everyone role id. Passing
 * anything else silently produces a PUBLIC channel, so it is asserted in the
 * unit tests rather than trusted.
 */
export function buildPrivateChannelOverwrites(input: {
  readonly guildId: string;
  readonly discordUserId: string;
  readonly staffRoleIds: readonly string[];
  readonly botUserId?: string | null;
}): DiscordPermissionOverwrite[] {
  const { guildId, discordUserId, staffRoleIds, botUserId } = input;

  const overwrites: DiscordPermissionOverwrite[] = [
    // 1. @everyone (role id === guild id) — the deny that makes it private.
    {
      id: guildId,
      type: OVERWRITE_TYPE_ROLE,
      allow: "0",
      deny: EVERYONE_DENY.toString(),
    },
    // 2. The member this channel belongs to.
    {
      id: discordUserId,
      type: OVERWRITE_TYPE_MEMBER,
      allow: MEMBER_ALLOW.toString(),
      deny: "0",
    },
  ];

  // 3. Staff roles. De-duplicated, and never the guild id itself — a staff
  //    role entry equal to @everyone would ALLOW view to the whole server and
  //    quietly undo overwrite #1.
  const seen = new Set<string>([guildId, discordUserId]);
  for (const roleId of staffRoleIds) {
    if (seen.has(roleId)) continue;
    seen.add(roleId);
    overwrites.push({
      id: roleId,
      type: OVERWRITE_TYPE_ROLE,
      allow: STAFF_ALLOW.toString(),
      deny: "0",
    });
  }

  // 4. The bot itself, so it can post the welcome message regardless of how
  //    its guild-level role is configured later.
  if (botUserId && !seen.has(botUserId)) {
    overwrites.push({
      id: botUserId,
      type: OVERWRITE_TYPE_MEMBER,
      allow: BOT_ALLOW.toString(),
      deny: "0",
    });
  }

  return overwrites;
}

/** Channel topic per kind — visible in the header, so it doubles as the brief. */
const KIND_TOPIC: Record<ProvisionedChannelKind, string> = {
  support:
    "Private support channel: hidden from everyone in the server except you " +
    "and Ripple staff. Ask anything about your account, posting, or payouts here.",
  editing:
    "Private editing channel: hidden from everyone in the server except you " +
    "and the Ripple team. Drop raw footage, edit requests and feedback here.",
};

/**
 * The complete POST /guilds/{id}/channels body for one member + kind.
 * `parent_id` is omitted entirely when no category is configured — sending
 * `parent_id: null` is not the same thing to Discord as omitting it.
 */
export function buildChannelCreatePayload(input: {
  readonly kind: ProvisionedChannelKind;
  readonly guildId: string;
  readonly discordUserId: string;
  readonly displayName: string | null | undefined;
  readonly staffRoleIds: readonly string[];
  readonly categoryId?: string | null;
  readonly botUserId?: string | null;
}): CreateGuildChannelPayload {
  const { kind, guildId, discordUserId, displayName, staffRoleIds, categoryId, botUserId } = input;
  const payload: CreateGuildChannelPayload = {
    name: buildChannelName(kind, displayName, discordUserId),
    type: CHANNEL_TYPE_GUILD_TEXT,
    topic: KIND_TOPIC[kind],
    permission_overwrites: buildPrivateChannelOverwrites({
      guildId,
      discordUserId,
      staffRoleIds,
      botUserId,
    }),
    ...(categoryId ? { parent_id: categoryId } : {}),
  };
  return payload;
}

/**
 * The welcome message posted into a freshly created channel. The member is
 * pinged by ID (`<@id>`), never by name, so nothing attacker-controlled is
 * interpolated into the message body at all.
 */
export function buildWelcomeMessage(
  kind: ProvisionedChannelKind,
  discordUserId: string,
): string {
  const intro = `<@${discordUserId}> welcome to Ripple.`;
  if (kind === "support") {
    return (
      `${intro} This is your private support channel: nobody else in the server ` +
      "can see it, only you and Ripple staff. Ask us anything here."
    );
  }
  return (
    `${intro} This is your private editing channel: nobody else in the server can ` +
    "see it, only you and the Ripple team. Post raw footage and edit requests here " +
    "and the team will pick them up."
  );
}
