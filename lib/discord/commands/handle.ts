/**
 * lib/discord/commands/handle.ts — the slash-command DISPATCHER.
 *
 * Called by app/api/webhooks/discord AFTER the Ed25519 signature has already
 * been verified, for APPLICATION_COMMAND (type 2) and
 * APPLICATION_COMMAND_AUTOCOMPLETE (type 4). Returns the interaction-response
 * JSON; it performs no HTTP itself, so nothing here can ever call Discord.
 *
 * ═══ TIMING: IMMEDIATE, NOT DEFERRED — AND WHY ═════════════════════════════
 * Discord kills an interaction that is not answered within 3 seconds. Both
 * commands answer IMMEDIATELY with CHANNEL_MESSAGE_WITH_SOURCE rather than
 * DEFERRED + a follow-up PATCH, for three reasons:
 *   1. The work is 3–4 INDEXED queries (linked user → team seats → membership →
 *      one INSERT), which is the same shape and cost as the Approve BUTTON path
 *      already live on this very endpoint — that path calls
 *      handleApprovalDecision synchronously and has held up in production.
 *      Deferring commands but not buttons would be an inconsistency with no
 *      supporting evidence.
 *   2. Deferring means answering "thinking…" first and then PATCHing
 *      /webhooks/{app}/{token}/messages/@original — a SECOND network call to
 *      Discord, from a serverless function that has already returned its HTTP
 *      response. That is a new failure mode (the user is told "thinking…"
 *      forever if the follow-up is dropped) traded for a latency budget we are
 *      not actually near.
 *   3. Every failure is a REPLY. There is no path that answers nothing, so a
 *      slow request degrades to Discord's own "the application did not respond"
 *      rather than to a silently-lost reminder.
 * The residual risk is a cold Lambda + a cold Prisma connection on the very
 * first command after an idle period. If that bites, the escape hatch is
 * exactly this function returning a type-5 deferral and moving the body into a
 * follow-up — the handlers below are already pure enough to lift.
 *
 * ═══ EVERY REPLY IS EPHEMERAL ══════════════════════════════════════════════
 * Success and failure alike. These commands carry private org data about a
 * named person; a public confirmation would republish a manager's private note
 * to a whole server. See ephemeralReply.
 *
 * ═══ UNTRUSTED FREE TEXT ═══════════════════════════════════════════════════
 * `what:` / `text:` are validated by the SAME parsers the web routes use
 * (parseReminderBody, parseLogBody) — length-capped, trimmed, stored as plain
 * text, rendered through React's default escaping. Nothing is stripped or
 * rewritten: sanitising here would mangle a legitimate "ask about <brand>
 * deal". The echo back into Discord sets allowed_mentions.parse=[] so a name or
 * body containing "@everyone" cannot ping a server.
 *
 * ═══ WHO THE COMMAND IS ABOUT: EXPLICIT WINS, CHANNEL INFERS ═══════════════
 * `creator:` is OPTIONAL (owner, 2026-08-09: "depending on the discord channel
 * im in it should know which student to push the notes and reminders to"):
 *   1. supplied  -> resolved from the roster, and it ALWAYS WINS. You are often
 *      in one student's channel talking about another, so the channel must
 *      never override something you typed.
 *   2. omitted   -> inferred from CreatorApprovalChannel via
 *      lib/discord/commands/channel-map.ts.
 *   3. neither   -> a reply naming the problem, and NOTHING is written.
 * A channel-inferred target is NAMED in the confirmation and flagged as coming
 * from the channel, every time. An inference that resolves silently is exactly
 * how a private note lands on the wrong student's record.
 * Authorisation is NEVER taken from the channel — see channel-map.ts.
 *
 * ═══ /note IS PRIVATE ══════════════════════════════════════════════════════
 * Owner, 2026-08-09: "it should be private it only pushes to the website,
 * students shouldnt be able to see". The entry is written with
 * visibility=PRIVATE and is excluded from the creator-facing read
 * (CREATOR_VISIBLE_ENTRY_SCOPE). It is still an APPEND-ONLY INSERT, not a
 * write to BrandMembership.trackerNotes: that column is private too, but it is
 * ONE overwritable text field, so appending to it from a chat command is a
 * read-modify-write that loses a note whenever two managers type at once.
 */
import { prisma } from "@/lib/prisma";
import { appUrl } from "@/lib/email/app-url";
import {
  MAX_LIVE_REMINDERS_PER_CREATOR,
  parseReminderBody,
} from "@/lib/org/creator-reminders";
import { parseLogBody, parseEntryDate } from "@/lib/org/progress-log";
import { resolveCreatorFromChannel } from "./channel-map";
import {
  CREATOR_OPTION,
  NOTE_COMMAND_NAME,
  REMIND_COMMAND_NAME,
  TEXT_OPTION,
  WHAT_OPTION,
  WHEN_OPTION,
} from "./definitions";
import {
  autocompleteReply,
  commandActorId,
  commandName,
  ephemeralReply,
  focusedOption,
  stringOption,
  AUTOCOMPLETE_MAX_CHOICES,
  type AutocompleteChoice,
  type CommandInteraction,
  type InteractionResponse,
} from "./interaction";
import { parseWhenPhrase } from "./when";
import {
  encodeTargetValue,
  resolveDiscordActor,
  resolveTargetCreator,
  searchRosterCreators,
  type ActingOrg,
  type DiscordActor,
  type RosterTarget,
} from "./roster";

/** Where an unlinked Discord user is sent to link their Ripple account. */
export function discordLinkUrl(): string {
  return `${appUrl()}/api/oauth/discord/link`;
}

/**
 * THE reply for an unlinked Discord account — the single most important
 * failure message in this feature.
 *
 * It is never a silent no-op and never a guess at who the person is: the bot
 * genuinely cannot know, and says so, with the one-click fix inline. The URL is
 * session-gated, so following it from the wrong browser account links the wrong
 * user — which is why the copy names what is about to happen.
 */
function unlinkedReply(): InteractionResponse {
  return ephemeralReply(
    [
      "I don't know who you are on Ripple yet, so I can't act on your roster.",
      "",
      `Link this Discord account to your Ripple login (sign in first, then approve): ${discordLinkUrl()}`,
      "",
      "Then run the command again — it takes one click and you only do it once.",
    ].join("\n"),
  );
}

/** The reply when the account is linked but holds no org authority anywhere. */
function noOrgsReply(): InteractionResponse {
  return ephemeralReply(
    "Your Ripple account is linked, but it isn't an owner or manager of any brand or community, so there's no roster for me to write to. Ask an owner to add you to the team.",
  );
}

/** Label a creator for a reply. Never bare — an unnamed member still needs one. */
function creatorLabel(target: RosterTarget): string {
  return target.creatorName?.trim() || "that member";
}

/** "Acme" / "Acme (community)" — the org suffix only matters on multi-org accounts. */
function orgSuffix(actor: DiscordActor, org: ActingOrg): string {
  return actor.orgs.length > 1 ? ` in ${org.orgName}` : "";
}

/** The reply when no roster member matches what was typed. Never a no-op. */
function unknownCreatorReply(typed: string): InteractionResponse {
  return ephemeralReply(
    `No one on your roster matches \`${typed.slice(0, 60)}\`, so I haven't saved anything. Start typing the name and pick them from the list that appears — that list only ever shows your own members.`,
  );
}

/** The reply when several members match. Lists them; still saves nothing. */
function ambiguousCreatorReply(
  typed: string,
  candidates: readonly RosterTarget[],
): InteractionResponse {
  const lines = candidates.map(
    (c) => `• ${creatorLabel(c)} — ${c.org.orgName}`,
  );
  return ephemeralReply(
    [
      `\`${typed.slice(0, 60)}\` matches ${candidates.length} people, so I haven't saved anything:`,
      ...lines,
      "",
      "Type a bit more of the name and pick one from the list.",
    ].join("\n"),
  );
}

/**
 * The reply when `creator:` was omitted and this channel maps to nobody.
 * Explicitly a refusal — it says what it did NOT do.
 */
function noChannelCreatorReply(): InteractionResponse {
  return ephemeralReply(
    "I don't know who this is about, so I haven't saved anything. This channel isn't linked to anyone on your roster — add `creator:` and pick them from the list, or map this channel to a creator in your brand's Discord settings.",
  );
}

/** The reply when the channel maps to SEVERAL creators. Saves nothing. */
function ambiguousChannelReply(
  candidates: readonly RosterTarget[],
): InteractionResponse {
  return ephemeralReply(
    [
      `This channel is linked to ${candidates.length} people, so I won't guess and haven't saved anything:`,
      ...candidates.map((c) => `• ${creatorLabel(c)} — ${c.org.orgName}`),
      "",
      "Add `creator:` to say which one you mean.",
    ].join("\n"),
  );
}

/**
 * How the target was arrived at — carried into the confirmation so a
 * channel-inferred write always announces that it inferred.
 */
type TargetSource = "explicit" | "channel";

/**
 * Resolve WHO the command is about: the typed `creator:` if there is one,
 * otherwise the channel's mapped creator. Returns a ready-made refusal reply
 * instead of a target whenever it cannot land on exactly one person.
 */
async function resolveSubject(
  interaction: CommandInteraction,
  actor: DiscordActor,
  creatorRaw: string | null,
): Promise<
  | { target: RosterTarget; source: TargetSource; reply: null }
  | { target: null; source: null; reply: InteractionResponse }
> {
  // 1) EXPLICIT WINS. Never second-guessed by the channel.
  if (creatorRaw) {
    const resolved = await resolveTargetCreator(actor, creatorRaw);
    if (resolved.kind === "no-orgs") {
      return { target: null, source: null, reply: noOrgsReply() };
    }
    if (resolved.kind === "none") {
      return { target: null, source: null, reply: unknownCreatorReply(creatorRaw) };
    }
    if (resolved.kind === "ambiguous") {
      return {
        target: null,
        source: null,
        reply: ambiguousCreatorReply(creatorRaw, resolved.candidates),
      };
    }
    return { target: resolved.target, source: "explicit", reply: null };
  }

  // 2) INFER from the channel — authorisation is re-checked inside, never
  //    taken from the caller's presence in the channel.
  const fromChannel = await resolveCreatorFromChannel(
    actor,
    interaction.channel_id,
    interaction.guild_id,
  );
  if (fromChannel.kind === "ambiguous") {
    return {
      target: null,
      source: null,
      reply: ambiguousChannelReply(fromChannel.candidates),
    };
  }
  if (fromChannel.kind === "none") {
    return { target: null, source: null, reply: noChannelCreatorReply() };
  }
  return { target: fromChannel.target, source: "channel", reply: null };
}

/** "(picked up from this channel)" — only when the target was inferred. */
function sourceNote(source: TargetSource): string {
  return source === "channel" ? " _(from this channel)_" : "";
}

/**
 * Resolve identity + authority for a command. Returns either an actor with at
 * least one org, or the ready-made reply explaining why not.
 */
async function requireActor(
  interaction: CommandInteraction,
): Promise<
  { actor: DiscordActor; reply: null } | { actor: null; reply: InteractionResponse }
> {
  const snowflake = commandActorId(interaction);
  if (!snowflake) {
    // No plausible user id on the payload at all. Refuse rather than invent a
    // placeholder identity — this id IS the identity.
    return { actor: null, reply: unlinkedReply() };
  }
  const actor = await resolveDiscordActor(snowflake);
  if (!actor) return { actor: null, reply: unlinkedReply() };
  if (actor.orgs.length === 0) return { actor: null, reply: noOrgsReply() };
  return { actor, reply: null };
}

/** `/remind creator: when: what:` */
async function handleRemind(
  interaction: CommandInteraction,
  actor: DiscordActor,
): Promise<InteractionResponse> {
  const creatorRaw = stringOption(interaction, CREATOR_OPTION);
  const whenRaw = stringOption(interaction, WHEN_OPTION);
  const whatRaw = stringOption(interaction, WHAT_OPTION);

  // The DATE and the BODY are validated BEFORE any lookup so a typo in either
  // costs no database work — and, more importantly, so the reply names the
  // thing that was actually wrong instead of the first thing checked.
  const when = parseWhenPhrase(whenRaw);
  if (when.error !== null) return ephemeralReply(when.error);

  const body = parseReminderBody(whatRaw);
  if (body.error !== null) return ephemeralReply(body.error);

  const subject = await resolveSubject(interaction, actor, creatorRaw);
  if (subject.reply) return subject.reply;
  const { target, source } = subject;

  // The same cap the web POST enforces, counted over the SAME scope (my own
  // live reminders for this creator) so the two surfaces cannot disagree about
  // whether the limit is reached.
  const live = await prisma.creatorReminder.count({
    where: {
      membershipId: target.membershipId,
      createdByUserId: actor.userId,
      doneAt: null,
    },
  });
  if (live >= MAX_LIVE_REMINDERS_PER_CREATOR) {
    return ephemeralReply(
      `You already have ${MAX_LIVE_REMINDERS_PER_CREATOR} open reminders for ${creatorLabel(target)} — clear some on the site first.`,
    );
  }

  await prisma.creatorReminder.create({
    data: {
      membershipId: target.membershipId,
      dueOn: when.date,
      body: body.body,
      // The REAL signed-in person behind the Discord account, never the org id:
      // this column is the AUDIENCE (a reminder fires at whoever set it), so a
      // manager seat's own userId is the only correct value.
      createdByUserId: actor.userId,
    },
  });

  // Echo the RESOLVED ABSOLUTE DATE and the RESOLVED PERSON, always. "friday"
  // is a guess about the reader's timezone (see when.ts) and a channel-inferred
  // creator is a guess about intent; naming both is what makes either one
  // correctable in the same second rather than three days later.
  return ephemeralReply(
    `Reminder set for **${creatorLabel(target)}**${orgSuffix(actor, target.org)}${sourceNote(source)} on **${when.date}** — “${body.body}”.\nIt'll show on your dashboard that morning. Only you can see it.`,
  );
}

/** `/note creator: text:` */
async function handleNote(
  interaction: CommandInteraction,
  actor: DiscordActor,
): Promise<InteractionResponse> {
  const creatorRaw = stringOption(interaction, CREATOR_OPTION);
  const textRaw = stringOption(interaction, TEXT_OPTION);

  const body = parseLogBody(textRaw);
  if (body.error !== null) return ephemeralReply(body.error);

  const subject = await resolveSubject(interaction, actor, creatorRaw);
  if (subject.reply) return subject.reply;
  const { target, source } = subject;

  // Today, UTC midnight — the same default the leader web route applies when no
  // entryDate is given. A chat command has no business backdating.
  const entryDate = parseEntryDate(undefined);
  if (entryDate.error !== null) return ephemeralReply(entryDate.error);

  // APPEND-ONLY INSERT, and PRIVATE.
  //
  // Append-only because the private single-column alternative
  // (BrandMembership.trackerNotes) is a read-modify-write: two managers typing
  // at once lose one note permanently and silently, and a chat command is
  // exactly where that happens. An INSERT has no such race.
  //
  // PRIVATE because the owner asked for it (2026-08-09) — the row is excluded
  // from the ONLY creator-facing read of this table
  // (CREATOR_VISIBLE_ENTRY_SCOPE in lib/community/member-progress-log.ts), so
  // the student never sees it while every manager on the org does, badged.
  await prisma.progressLogEntry.create({
    data: {
      brandId: target.org.orgId,
      creatorId: target.creatorId,
      authorRole: "LEADER",
      visibility: "PRIVATE",
      // The REAL person, never org.brandId — a MANAGER seat's userId differs
      // from the org owner's, and the timeline shows the author's name.
      authorUserId: actor.userId,
      entryDate: entryDate.entryDate,
      body: body.body,
    },
  });

  // Say WHO CAN SEE IT, in the confirmation, every time — and be precise about
  // it. A private entry is STAFF-visible, not author-only (any manager on the
  // org sees the whole timeline), which is a different promise from a reminder's
  // "only you". Wording it exactly is what stops someone writing something here
  // they believed no colleague would read.
  return ephemeralReply(
    `Private note added to **${creatorLabel(target)}**'s timeline${orgSuffix(actor, target.org)}${sourceNote(source)} — “${body.body}”.\nYou and your team can see it on the website. **${creatorLabel(target)} cannot.**`,
  );
}

/**
 * Handle an APPLICATION_COMMAND (type 2). Unknown command names are answered
 * politely rather than ignored — an unregistered-but-invoked command means the
 * registration and the code have drifted, and silence would hide that.
 */
export async function handleDiscordCommand(
  interaction: CommandInteraction,
): Promise<InteractionResponse> {
  const name = commandName(interaction);
  if (name !== REMIND_COMMAND_NAME && name !== NOTE_COMMAND_NAME) {
    return ephemeralReply("I don't know that command.");
  }

  const gate = await requireActor(interaction);
  if (gate.reply) return gate.reply;

  return name === REMIND_COMMAND_NAME
    ? handleRemind(interaction, gate.actor)
    : handleNote(interaction, gate.actor);
}

/** A dropdown row: "Sam Smith — Acme" (the org half only when it matters). */
function choiceFor(actor: DiscordActor, target: RosterTarget): AutocompleteChoice {
  const base = creatorLabel(target);
  return {
    name: actor.orgs.length > 1 ? `${base} — ${target.org.orgName}` : base,
    value: encodeTargetValue(target.org.orgId, target.creatorId),
  };
}

/**
 * Handle an APPLICATION_COMMAND_AUTOCOMPLETE (type 4) on the `creator:` option.
 *
 * Autocomplete CANNOT be deferred and fires on every keystroke, so this stays
 * at two indexed reads and a bounded `take`.
 *
 * An unlinked user gets ONE explanatory row rather than an empty box: there is
 * no way to send an ephemeral message from an autocomplete, and an empty
 * dropdown is indistinguishable from "the bot is broken". Its value is the text
 * they typed, so selecting it lands on the command path, which answers with the
 * real link URL.
 */
export async function handleDiscordAutocomplete(
  interaction: CommandInteraction,
): Promise<InteractionResponse> {
  const focused = focusedOption(interaction);
  // Only `creator:` is autocompleted; anything else gets an empty list, which
  // is the correct "no suggestions" answer for a plain text field.
  if (!focused || focused.name !== CREATOR_OPTION) return autocompleteReply([]);

  const snowflake = commandActorId(interaction);
  const actor = snowflake ? await resolveDiscordActor(snowflake) : null;

  if (!actor) {
    return autocompleteReply([
      {
        name: "Link your Ripple account first — press Enter to see how",
        value: focused.query || "?",
      },
    ]);
  }
  if (actor.orgs.length === 0) {
    return autocompleteReply([
      {
        name: "You have no brand or community roster on Ripple",
        value: focused.query || "?",
      },
    ]);
  }

  const matches = await searchRosterCreators(
    actor,
    focused.query,
    AUTOCOMPLETE_MAX_CHOICES,
  );
  if (matches.length === 0) {
    return autocompleteReply([
      {
        name: `No one on your roster matches “${focused.query}”`.slice(0, 100),
        value: focused.query || "?",
      },
    ]);
  }
  return autocompleteReply(matches.map((m) => choiceFor(actor, m)));
}
