/**
 * lib/discord/commands/definitions.ts — the Discord slash-command SURFACE.
 *
 * ONE source of truth, deliberately data-only (no Prisma, no fetch, no React),
 * shared by three consumers that would otherwise drift:
 *   · scripts/register-discord-commands.ts, which PUTs this array to Discord;
 *   · the runtime dispatcher (lib/discord/commands/handle.ts), which switches
 *     on these names and reads these option names;
 *   · the tests, which assert the two agree.
 * A command whose registered option name differs from the one the handler reads
 * fails silently in production (the option is simply absent) — that is exactly
 * the class of bug this module and its structure test exist to prevent.
 *
 * ═══ WHY THIS SHAPE ════════════════════════════════════════════════════════
 *   /remind creator:<autocomplete> when:<text> what:<text>
 *   /note   creator:<autocomplete> text:<text>
 *   /goal   goal:<text> deadline:<text, optional> creator:<autocomplete>
 *
 * · TOP-LEVEL COMMANDS, not one `/ripple <sub>` group. The owner asked for
 *   `/remind`, `/note` and `/goal` and those are the fewest keystrokes for the thing
 *   they do many times a day. Discord namespaces commands per APPLICATION, so
 *   another bot's `/remind` is a separate entry in the picker rather than a
 *   collision; there is nothing to disambiguate.
 *
 * · CREATOR IS AN AUTOCOMPLETE STRING, and that is the important decision.
 *   Plain free-text matching would make "sam" mean one of three people and
 *   force a guess on the one input where guessing is unacceptable. Autocomplete
 *   costs one extra interaction TYPE on an endpoint that already dispatches by
 *   type — no new endpoint, no gateway connection, no discord.js — and in
 *   exchange the value the handler receives is an OPAQUE, UNAMBIGUOUS
 *   `<orgId>:<creatorId>` pair chosen from the caller's OWN roster. Renaming a
 *   creator cannot break a queued command, and a manager who holds seats in two
 *   orgs disambiguates the ORG in the same keystroke (the choice label carries
 *   the org name) instead of needing an extra `org:` option.
 *   Typed-but-not-picked text still resolves by name — see
 *   lib/discord/commands/roster.ts — and an unknown or ambiguous name is
 *   ALWAYS answered, never silently dropped.
 *
 * · CREATOR IS OPTIONAL, AND THEREFORE LISTED LAST (owner, 2026-08-09:
 *   "depending on the discord channel im in it should know which student to
 *   push the notes and reminders to"). In a channel mapped to one creator
 *   (CreatorApprovalChannel — see lib/discord/commands/channel-map.ts) it is
 *   inferred, so the whole command becomes `/note text: …`. Anywhere else it
 *   is effectively required: the handler refuses and asks for it, and NOTHING
 *   is written.
 *   Discord requires every optional option to come AFTER every required one,
 *   which is why `creator` is at the end of every roster command. That ordering is
 *   also the better ergonomics for the owner's actual use: standing in a
 *   student's channel you type only what you want to say. An explicit
 *   `creator:` ALWAYS wins over the channel — you may well be in one student's
 *   channel talking about another.
 *
 * · `when` IS FREE TEXT, not a set of choices. "tomorrow", "friday", "3d" and
 *   "2026-08-14" all parse (lib/discord/commands/when.ts) and the resolved
 *   absolute date is echoed back in the confirmation, so a misread is visible
 *   immediately rather than three days later.
 *
 * ═══ NOT SET HERE, ON PURPOSE ══════════════════════════════════════════════
 * No `dm_permission` / `contexts` / `integration_types` / `default_member_permissions`.
 * Discord's defaults apply, and the registration script can target either the
 * global scope or one guild. Pinning `dm_permission` would make the SAME array
 * invalid for a guild-scoped registration (guild commands are never usable in
 * DMs), so the one array stays valid for both. Access is NOT enforced by
 * Discord permissions in any case: it is enforced server-side, per call, from
 * `User.discordUserId` + a fresh BrandTeamMember/role read.
 */

/** Discord application command type: CHAT_INPUT (a slash command). */
export const APPLICATION_COMMAND_TYPE_CHAT_INPUT = 1;

/** Discord application command OPTION type: STRING. */
export const COMMAND_OPTION_TYPE_STRING = 3;

/** `/remind` — set a dated reminder about one roster creator. */
export const REMIND_COMMAND_NAME = "remind";
/** `/note` — append a note to one roster creator's progress log. */
export const NOTE_COMMAND_NAME = "note";
/** `/goal` — assign a student-visible goal with a deadline. */
export const GOAL_COMMAND_NAME = "goal";
/** `/trending` — on-demand trending-video drop for THIS channel (U8 of
 *  tmp/PLAN-discord-trending-drops.md). No options: the channel it is run
 *  in IS the target, resolved via DiscordTrendingFeedConfig.channelId. */
export const TRENDING_COMMAND_NAME = "trending";

/** The option every command uses to pick a creator (autocompleted). */
export const CREATOR_OPTION = "creator";
/** `/remind`'s date phrase option. */
export const WHEN_OPTION = "when";
/** `/remind`'s free-text body option. */
export const WHAT_OPTION = "what";
/** `/note`'s free-text body option. */
export const TEXT_OPTION = "text";
/** `/goal`'s student-visible title. */
export const GOAL_OPTION = "goal";
/** `/goal`'s optional deadline phrase. */
export const DEADLINE_OPTION = "deadline";

/** One registered command option, as Discord's REST API accepts it. */
export interface DiscordCommandOption {
  readonly type: number;
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
  readonly autocomplete?: boolean;
  /** Discord's own minimum for a STRING option value. */
  readonly min_length?: number;
  /** Discord's own hard cap for a STRING option value. */
  readonly max_length?: number;
}

/** One registered command, as Discord's REST API accepts it. */
export interface DiscordCommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly type: number;
  readonly options: readonly DiscordCommandOption[];
  /** Omitted (Discord defaults to usable-in-DM) on `/remind`, `/note` and `/goal` —
   *  see this file's "NOT SET HERE" note above. `/trending` sets this
   *  explicitly `false`: its whole authorization model is "which channel",
   *  which a DM has none of. */
  readonly dm_permission?: boolean;
}

/**
 * Discord's own maximum for a STRING option's value. Declared on the option so
 * Discord rejects an over-long value in its OWN client before it ever reaches
 * us; the server still re-validates every field (a length declared to Discord
 * is a UX affordance, never a trust boundary).
 */
const DISCORD_STRING_OPTION_MAX = 1000;

/**
 * The creator picker, identical on every command that needs one.
 *
 * OPTIONAL — and Discord's own rule that optional options must follow required
 * ones is why it is spread LAST in every roster command below. Omitted, it is inferred
 * from the channel; supplied, it wins.
 */
const creatorOption: DiscordCommandOption = {
  type: COMMAND_OPTION_TYPE_STRING,
  name: CREATOR_OPTION,
  description: "Who it's about, defaults to this channel's creator",
  required: false,
  autocomplete: true,
  // No max_length: the value is an <orgId>:<creatorId> pair when picked from
  // the dropdown, and a typed name otherwise. Both are short; the server caps
  // what it will actually search on.
};

/** THE registered command surface. Exactly what the script PUTs to Discord. */
export const DISCORD_COMMAND_DEFINITIONS: readonly DiscordCommandDefinition[] = [
  {
    name: REMIND_COMMAND_NAME,
    description: "Remind yourself to do something with a creator on a date",
    type: APPLICATION_COMMAND_TYPE_CHAT_INPUT,
    options: [
      {
        type: COMMAND_OPTION_TYPE_STRING,
        name: WHEN_OPTION,
        description: "today, tomorrow, friday, 3d, 2w, or 2026-08-14",
        required: true,
        max_length: 40,
      },
      {
        type: COMMAND_OPTION_TYPE_STRING,
        name: WHAT_OPTION,
        description: "What to do, only you ever see this",
        required: true,
        max_length: DISCORD_STRING_OPTION_MAX,
      },
      creatorOption,
    ],
  },
  {
    name: NOTE_COMMAND_NAME,
    description: "Add a private note to a creator's timeline (staff only)",
    type: APPLICATION_COMMAND_TYPE_CHAT_INPUT,
    options: [
      {
        type: COMMAND_OPTION_TYPE_STRING,
        name: TEXT_OPTION,
        description: "The note: staff only, the creator never sees it",
        required: true,
        max_length: DISCORD_STRING_OPTION_MAX,
      },
      creatorOption,
    ],
  },
  {
    name: GOAL_COMMAND_NAME,
    description: "Set a goal with a deadline for a creator (staff only)",
    type: APPLICATION_COMMAND_TYPE_CHAT_INPUT,
    options: [
      {
        type: COMMAND_OPTION_TYPE_STRING,
        name: GOAL_OPTION,
        description: "What they should achieve. The student sees it",
        required: true,
        min_length: 1,
        max_length: 200,
      },
      {
        type: COMMAND_OPTION_TYPE_STRING,
        name: DEADLINE_OPTION,
        description: "today, tomorrow, friday, 3d, 2w, or 2026-11-20. Default: end of this week",
        required: false,
        max_length: 40,
      },
      creatorOption,
    ],
  },
  {
    name: TRENDING_COMMAND_NAME,
    description: "Drop a trending video into this channel now (staff only)",
    type: APPLICATION_COMMAND_TYPE_CHAT_INPUT,
    options: [],
    // `dm_permission: false` — a feed is a channel thing; a DM has no config
    // to resolve. Set HERE (unlike /remind, /note) because this command's
    // authorization is channel-bound by construction — see U8's handler.
    dm_permission: false,
  },
] as const;

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ─── `/paid` — A SEPARATE SURFACE, ON PURPOSE ──────────────────────────────
 *
 * Owner, 2026-08-14: *"when they hit request turn it to pending until I've done
 * a slash paid command in the discord channel with the editor"*, and — the
 * scoping decision that makes this its own array — *"remind and note are on
 * community and brand side only and those work, /paid is only for the ripple
 * ugc discord server"*.
 *
 * ⛔ IT IS DELIBERATELY **NOT** IN `DISCORD_COMMAND_DEFINITIONS` ABOVE.
 * Registration is a bulk PUT of a whole array to one target, and those shared
 * commands are registered against BRAND and COMMUNITY guilds. Adding `/paid` to
 * that array would publish a payout-settlement command into every server the
 * bot is in — in front of every brand and every community — which is precisely
 * the failure this split prevents. `/remind` and `/note` work today and their
 * registration is untouched by this file's addition.
 *
 * ⚠️ REGISTRATION SCOPE IS NOT AUTHORISATION. Keeping the command out of other
 * guilds' pickers only controls VISIBILITY. Nothing stops a crafted interaction
 * arriving from elsewhere, so `lib/discord/commands/paid.ts` independently
 * re-checks the guild, the caller's Ripple admin rights, and the channel
 * mapping on every single call. This array is defence in depth, not the fence.
 *
 * NO `creator:`-style option, and no editor option at all: WHO is being paid
 * comes from the CHANNEL (the private editor channel the provisioning sweep
 * created), never from something the caller types. An option would be a way to
 * name somebody else's withdrawal.
 */
export const PAID_COMMAND_NAME = "paid";
/** `/paid`'s optional free-text reference (a PayPal transaction id, a date). */
export const REFERENCE_OPTION = "reference";

export const RIPPLE_ONLY_COMMAND_DEFINITIONS: readonly DiscordCommandDefinition[] = [
  {
    name: PAID_COMMAND_NAME,
    description: "Mark this editor's pending withdrawal as paid (owner only)",
    type: APPLICATION_COMMAND_TYPE_CHAT_INPUT,
    options: [
      {
        type: COMMAND_OPTION_TYPE_STRING,
        name: REFERENCE_OPTION,
        description: "Optional: PayPal transaction id or a note for the record",
        required: false,
        max_length: 200,
      },
    ],
    // `dm_permission: false` for the same reason `/trending` sets it: the
    // editor is resolved FROM THE CHANNEL, and a DM has no editor channel to
    // resolve. A DM invocation would refuse anyway; this keeps it out of the
    // picker there too.
    dm_permission: false,
  },
] as const;
