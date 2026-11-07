/**
 * lib/discord/commands/handle.ts — the slash-command DISPATCHER.
 *
 * Called by app/api/webhooks/discord AFTER the Ed25519 signature has already
 * been verified, for APPLICATION_COMMAND (type 2) and
 * APPLICATION_COMMAND_AUTOCOMPLETE (type 4). Returns the interaction-response
 * JSON; it performs no HTTP itself, so nothing here can ever call Discord.
 * Roster commands: /remind, /note and /goal. /trending and /paid have their
 * own authorization paths below.
 *
 * ═══ TIMING: IMMEDIATE, NOT DEFERRED — AND WHY ═════════════════════════════
 * Discord kills an interaction that is not answered within 3 seconds. Roster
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
 * /goal's confirmation is ephemeral too; the assigned goal itself is visible
 * to the student in their weekly goals on Ripple.
 *
 * ═══ UNTRUSTED FREE TEXT ═══════════════════════════════════════════════════
 * `what:` / `text:` are validated by the SAME parsers the web routes use
 * (parseReminderBody, parseLogBody) — length-capped, trimmed, stored as plain
 * text, rendered through React's default escaping. Nothing is stripped or
 * rewritten: sanitising here would mangle a legitimate "ask about <brand>
 * deal". The echo back into Discord sets allowed_mentions.parse=[] so a name or
 * body containing "@everyone" cannot ping a server.
 * `goal:` follows the web goal title rules: trimmed, 1–200 characters.
 *
 * ═══ WHO MAY RUN A COMMAND: THE GUILD IS THE TENANT, ROLES ARE THE CREDENTIAL ═
 * Owner, 2026-08-09, on being asked to link his personal Discord account:
 * he pushed back, and with reminders now ORG-VISIBLE he is right — the commands
 * need to know WHICH ORG, not WHICH PERSON. So `requireActor` below resolves the
 * org from `interaction.guild_id` and NO LONGER REQUIRES `User.discordUserId`.
 *
 * The authorisation hole that opens up is the whole risk of that change, and it
 * is closed in lib/discord/commands/guild-org.ts: guild membership is NOT staff
 * authority (the per-creator channels exist so STUDENTS can be in the server),
 * so a caller in a connected guild must hold a role from the configured
 * DISCORD_STAFF_ROLE_IDS allowlist. Unconfigured ⇒ REFUSED, never "anyone in the
 * guild". Read that file before touching requireActor.
 *
 * The personal link is KEPT and still matters twice over: it is how a write is
 * ATTRIBUTED to a real human, and it is the whole path in a DM (where there is
 * no guild to resolve). What changed is only that it stopped being REQUIRED.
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
  addCalendarDays,
  MAX_LIVE_REMINDERS_PER_CREATOR,
  parseReminderBody,
} from "@/lib/org/creator-reminders";
import { parseLogBody, parseEntryDate } from "@/lib/org/progress-log";
import { createAssignedWeeklyGoal } from "@/lib/community/weekly-goals";
import { milestoneTimes } from "@/lib/community/goal-milestones";
import { isTodosAndWeeklyGoalsEnabledForOrg } from "@/lib/org/todos-weekly-goals-guard";
import { getTrendingDropsEnabled } from "@/lib/site-settings";
import { getPublisher } from "@/lib/redis-pubsub";
import { enqueueTrendManualTrigger } from "@/lib/queue";
import { getDiscordMembershipConfig } from "@/lib/discord/community-config";
import { resolveCreatorFromChannel } from "./channel-map";
import {
  STAFF_ROLE_ENV,
  checkStaffRole,
  resolveOrgFromGuild,
} from "./guild-org";
import { handlePaid } from "./paid";
import {
  CREATOR_OPTION,
  DEADLINE_OPTION,
  GOAL_COMMAND_NAME,
  GOAL_OPTION,
  NOTE_COMMAND_NAME,
  PAID_COMMAND_NAME,
  REMIND_COMMAND_NAME,
  TRENDING_COMMAND_NAME,
  TEXT_OPTION,
  WHAT_OPTION,
  WHEN_OPTION,
} from "./definitions";
import {
  autocompleteReply,
  commandActorId,
  commandName,
  deferredEphemeralReply,
  ephemeralReply,
  focusedOption,
  stringOption,
  AUTOCOMPLETE_MAX_CHOICES,
  type AutocompleteChoice,
  type CommandInteraction,
  type InteractionResponse,
} from "./interaction";
import { MAX_RELATIVE_DAYS, parseWhenPhrase, utcCalendarDate } from "./when";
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
      "Then run the command again: it takes one click and you only do it once.",
    ].join("\n"),
  );
}

/** The reply when the account is linked but holds no org authority anywhere. */
function noOrgsReply(): InteractionResponse {
  return ephemeralReply(
    "Your Ripple account is linked, but it isn't an owner or manager of any brand or community, so there's no roster for me to write to. Ask an owner to add you to the team.",
  );
}

/**
 * THE FAIL-CLOSED REPLY: this server IS connected to a Ripple org, but no staff
 * role has been configured, so the bot cannot tell staff from students.
 *
 * It refuses and says exactly how to fix it. It deliberately does NOT fall back
 * to "anyone in this guild" (that would let a student write private notes about
 * another student) and does NOT silently fall back to the personal-link flow
 * (which reads as "the feature is broken" and hides the real cause).
 */
function staffRoleUnconfiguredReply(): InteractionResponse {
  return ephemeralReply(
    [
      "I can see which org this server belongs to, but I don't know who counts as staff here, so I haven't saved anything.",
      "",
      `Set \`${STAFF_ROLE_ENV}\` to your staff Discord role id(s) (comma-separated) in the Ripple deployment, then run this again.`,
      "",
      "I won't guess: students are in this server too, and their notes are not for each other to write.",
    ].join("\n"),
  );
}

/** The reply when the caller holds none of the configured staff roles. */
function notStaffReply(): InteractionResponse {
  return ephemeralReply(
    "You don't have a staff role in this server, so I haven't saved anything. If that's wrong, ask an admin to give you the staff role, or link your Ripple account if you're already an owner or manager there.",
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
    `No one on your roster matches \`${typed.slice(0, 60)}\`, so I haven't saved anything. Start typing the name and pick them from the list that appears; that list only ever shows your own members.`,
  );
}

/** The reply when several members match. Lists them; still saves nothing. */
function ambiguousCreatorReply(
  typed: string,
  candidates: readonly RosterTarget[],
): InteractionResponse {
  const lines = candidates.map(
    (c) => `• ${creatorLabel(c)}, ${c.org.orgName}`,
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
    "I don't know who this is about, so I haven't saved anything. This channel isn't linked to anyone on your roster. Add `creator:` and pick them from the list, or map this channel to a creator in your brand's Discord settings.",
  );
}

/** The reply when the channel maps to SEVERAL creators. Saves nothing. */
function ambiguousChannelReply(
  candidates: readonly RosterTarget[],
): InteractionResponse {
  return ephemeralReply(
    [
      `This channel is linked to ${candidates.length} people, so I won't guess and haven't saved anything:`,
      ...candidates.map((c) => `• ${creatorLabel(c)}, ${c.org.orgName}`),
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
 * How the write will be attributed, so the confirmation can say so out loud.
 *   · "self"      — a linked Ripple account with real authority on this org.
 *   · "org-owner" — the caller has no linked account (or no Ripple authority
 *                   here), so the ORG ACCOUNT is recorded as the author.
 */
type Attribution = "self" | "org-owner";

/** An authorised caller: who to write as, and which org they may write to. */
interface ResolvedActor {
  actor: DiscordActor;
  attribution: Attribution;
}

/**
 * "— recorded as Acme (link your Discord account to sign these as you)".
 * Appended to every confirmation written under org-owner attribution, because a
 * note whose author is silently the brand account, when a human typed it, is a
 * timeline that lies about who said what.
 */
function attributionNote(
  resolved: ResolvedActor,
  org: ActingOrg,
): string {
  if (resolved.attribution === "self") return "";
  return `\n_Recorded as **${org.orgName}**. Your Discord account isn't linked to a Ripple login, so I can't sign it as you. Link it here if you'd like your name on these: ${discordLinkUrl()}_`;
}

/**
 * Resolve identity + authority for a command. Returns either an authorised
 * actor, or the ready-made reply explaining why not.
 *
 * ═══ THE ORDER OF THE CHECKS IS THE SECURITY MODEL — DO NOT REORDER ════════
 * TWO independent ways to be authorised. They are tried in this order because
 * the second one is the one that can be wrong:
 *
 *  A) IN A CONNECTED GUILD (interaction.guild_id resolves to an org):
 *       A1. A LINKED account with real OWNER/MANAGER authority on THAT org is
 *           allowed immediately, with NO Discord-role check. Proven Ripple
 *           authority is strictly stronger evidence than a server role, and
 *           making a genuine manager also hold a Discord role would lock real
 *           people out of their own org for a config they may not control.
 *       A2. Otherwise the caller's DISCORD ROLES are the only credential, and
 *           they must intersect DISCORD_STAFF_ROLE_IDS. Unconfigured ⇒ refuse
 *           (fail closed). No intersection ⇒ refuse. Guild membership alone is
 *           NEVER enough: students are in these servers.
 *           The write is then attributed to the ORG ACCOUNT.
 *     Either way the actor's org list is EXACTLY [that guild's org] — the guild
 *     is what vouched for the caller, so it is also what bounds them. A manager
 *     of two orgs standing in org A's server acts for org A.
 *
 *  B) NO GUILD (a DM), or a guild connected to no org: the ORIGINAL path,
 *     unchanged — the personal `User.discordUserId` link plus a fresh
 *     BrandTeamMember read. Nothing here got weaker; there is simply no guild
 *     to derive an org from, so the link is still required.
 */
async function requireActor(
  interaction: CommandInteraction,
): Promise<
  { resolved: ResolvedActor; reply: null }
  | { resolved: null; reply: InteractionResponse }
> {
  const snowflake = commandActorId(interaction);
  // The linked account, when there is one. Looked up FIRST because branch A1
  // needs it, but it is no longer a precondition for acting.
  const linked = snowflake ? await resolveDiscordActor(snowflake) : null;

  const guildOrg = await resolveOrgFromGuild(interaction.guild_id);
  if (guildOrg) {
    // A1 — proven Ripple authority on this exact org.
    const own = linked?.orgs.find((o) => o.orgId === guildOrg.org.orgId);
    if (linked && own) {
      return {
        resolved: {
          actor: { userId: linked.userId, userName: linked.userName, orgs: [own] },
          attribution: "self",
        },
        reply: null,
      };
    }

    // A2 — the Discord staff role is the only credential left.
    const staff = checkStaffRole(interaction);
    if (staff.kind === "unconfigured") {
      return { resolved: null, reply: staffRoleUnconfiguredReply() };
    }
    if (staff.kind === "not-staff") {
      return { resolved: null, reply: notStaffReply() };
    }

    return {
      resolved: {
        actor: {
          // THE ORG ACCOUNT'S OWN User id. Both write targets take a real User
          // FK (CreatorReminder.createdByUserId, ProgressLogEntry.authorUserId)
          // and `Campaign.userId` — which is what guild-org.ts resolved — IS
          // that row. Never a Discord snowflake, and never a placeholder.
          userId: guildOrg.ownerUserId,
          userName: guildOrg.org.orgName,
          orgs: [guildOrg.org],
        },
        attribution: "org-owner",
      },
      reply: null,
    };
  }

  // B — DM, or a server we don't recognise. The personal link is still the way.
  if (!snowflake) {
    // No plausible user id on the payload at all. Refuse rather than invent a
    // placeholder identity — with no guild to fall back on, this id IS the
    // identity.
    return { resolved: null, reply: unlinkedReply() };
  }
  if (!linked) return { resolved: null, reply: unlinkedReply() };
  if (linked.orgs.length === 0) return { resolved: null, reply: noOrgsReply() };
  return { resolved: { actor: linked, attribution: "self" }, reply: null };
}

/** `/remind creator: when: what:` */
async function handleRemind(
  interaction: CommandInteraction,
  resolved: ResolvedActor,
): Promise<InteractionResponse> {
  const { actor } = resolved;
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

  // The same cap the web POST enforces, counted over the SAME scope — now
  // ORG-WIDE for this creator, not per author, because reminders are org-visible
  // and both surfaces render every manager's rows. A per-author cap would let
  // five managers stack 500 live reminders on one person and defeat the bound.
  const live = await prisma.creatorReminder.count({
    where: {
      membershipId: target.membershipId,
      doneAt: null,
    },
  });
  if (live >= MAX_LIVE_REMINDERS_PER_CREATOR) {
    return ephemeralReply(
      `${creatorLabel(target)} already has ${MAX_LIVE_REMINDERS_PER_CREATOR} open reminders. Clear some on the site first.`,
    );
  }

  await prisma.creatorReminder.create({
    data: {
      membershipId: target.membershipId,
      dueOn: when.date,
      body: body.body,
      // ATTRIBUTION, not audience — the column stopped being the audience on
      // 2026-08-09 (lib/org/creator-reminders.ts). It is the real signed-in
      // person behind a LINKED Discord account, and the ORG ACCOUNT's own User
      // id when the caller was authorised by their Discord staff role instead.
      // Both are real User rows, which is all the FK requires; the confirmation
      // says which one was used.
      createdByUserId: actor.userId,
    },
  });

  // Echo the RESOLVED ABSOLUTE DATE and the RESOLVED PERSON, always. "friday"
  // is a guess about the reader's timezone (see when.ts) and a channel-inferred
  // creator is a guess about intent; naming both is what makes either one
  // correctable in the same second rather than three days later.
  return ephemeralReply(
    `Reminder set for **${creatorLabel(target)}**${orgSuffix(actor, target.org)}${sourceNote(source)} on **${when.date}**: “${body.body}”.\nIt'll show on your team's dashboard that morning, with a Complete button. **Everyone on your team can see it; ${creatorLabel(target)} cannot.**${attributionNote(resolved, target.org)}`,
  );
}

/** `/note creator: text:` */
async function handleNote(
  interaction: CommandInteraction,
  resolved: ResolvedActor,
): Promise<InteractionResponse> {
  const { actor } = resolved;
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
      // A REAL User id, always — this is an FK. It is the linked human's own
      // userId when their Discord account is linked and holds authority here,
      // and the ORG ACCOUNT's User id (Campaign.userId, resolved from the
      // guild) when the caller was authorised by a Discord staff role instead.
      // The confirmation NAMES which of the two happened, because a timeline
      // entry silently signed by the brand account when a human typed it is a
      // timeline that lies about who said what.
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
    `Private note added to **${creatorLabel(target)}**'s timeline${orgSuffix(actor, target.org)}${sourceNote(source)}: “${body.body}”.\nYou and your team can see it on the website. **${creatorLabel(target)} cannot.**${attributionNote(resolved, target.org)}`,
  );
}

/** `/goal goal: deadline: creator:` — visible to the student on Ripple. */
async function handleGoal(
  interaction: CommandInteraction,
  resolved: ResolvedActor,
): Promise<InteractionResponse> {
  const { actor } = resolved;
  const title = stringOption(interaction, GOAL_OPTION);
  if (!title) return ephemeralReply("The goal can't be empty.");
  if (title.length > 200) {
    return ephemeralReply("The goal must be 200 characters or fewer.");
  }

  // Pin the UTC day for parsing and writing, even across a midnight lookup.
  const now = new Date();
  const today = utcCalendarDate(now);
  const deadlineRaw = stringOption(interaction, DEADLINE_OPTION);
  const hasDeadline = Array.isArray(interaction.data?.options) &&
    interaction.data.options.some((option: unknown) =>
      typeof option === "object" && option !== null &&
      "name" in option && option.name === DEADLINE_OPTION,
    );
  let dueDate: string | undefined;
  if (hasDeadline) {
    const deadline = parseWhenPhrase(deadlineRaw, today);
    if (deadline.error !== null) return ephemeralReply(deadline.error);
    if (deadline.date < today) {
      return ephemeralReply("The goal deadline can't be before today (UTC). I haven't saved anything.");
    }
    if (deadline.date > addCalendarDays(today, MAX_RELATIVE_DAYS)) {
      return ephemeralReply(`That's more than ${MAX_RELATIVE_DAYS} days out. Choose an earlier deadline. I haven't saved anything.`);
    }
    dueDate = deadline.date;
  }

  const creatorRaw = stringOption(interaction, CREATOR_OPTION);
  const subject = await resolveSubject(interaction, actor, creatorRaw);
  if (subject.reply) return subject.reply;
  const { target, source } = subject;
  if (!(await isTodosAndWeeklyGoalsEnabledForOrg(target.org.orgId))) {
    return ephemeralReply("To-dos & Weekly goals is switched off for this org. Turn it on in Settings → Features, then try again. I haven't saved anything.");
  }
  const org = await prisma.user.findUnique({
    where: { id: target.org.orgId },
    select: { showMemberDashboardTodos: true },
  });

  const goal = await createAssignedWeeklyGoal(
    target.org.orgId,
    target.creatorId,
    { title, dueDate },
    now,
  );
  const deadlineLabel = new Date(goal.dueDate).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const visibility = org?.showMemberDashboardTodos === false
    ? 'Students can\'t see weekly goals right now: "Show to-dos & weekly goals on team member dashboards" is off in Settings.'
    : `${creatorLabel(target)} sees it in their weekly goals on Ripple.`;
  return ephemeralReply(
    `Goal set for **${creatorLabel(target)}**${orgSuffix(actor, target.org)}${sourceNote(source)}: “${title}”. Deadline **${deadlineLabel}**.\n${visibility} If goal pings are on in your Discord alert settings, their channel gets one ${goalPingSchedule(goal, now)}.${attributionNote(resolved, target.org)}`,
  );
}

/** Only the milestone pings this goal will actually get (the sweep's own rule). */
function goalPingSchedule(goal: { weekStartDate: string; dueDate: string }, createdAt: Date): string {
  const { halfway, dayBefore } = milestoneTimes({
    createdAt,
    weekStartDate: new Date(goal.weekStartDate),
    dueDate: new Date(goal.dueDate),
  });
  if (halfway && dayBefore) return "within a few minutes, halfway through, and the day before";
  if (dayBefore) return "within a few minutes and the day before";
  return "within a few minutes";
}

// ═══════════════════════════════════════════════════════════════════════
// `/trending` — U8 of tmp/PLAN-discord-trending-drops.md, plan §8.3.
//
// A DELIBERATELY DIFFERENT authorization shape from /remind and /note: this
// command has NOTHING to do with the roster or `requireActor`'s
// guild-resolves-an-org model. It resolves by CHANNEL (channelId is
// @unique on DiscordTrendingFeedConfig, so this is exactly one config or
// none — resolveOrgFromGuild is deliberately NOT used here, see plan I-8),
// and its authority check is the SAME staff-role gate /remind and /note
// fall back to when there's no linked Ripple account — reused verbatim,
// not re-implemented.
//
// This route does the CHEAP checks only (kill switch, staff role, config
// lookup, cooldown — all DB/Redis reads, no Discord HTTP calls) and then
// hands the real work (selection + claim + per-video enqueue + the
// interaction follow-up) to the worker via `discordTrendDropQueue`,
// returning a type-5 DEFERRED reply immediately. See lib/queue.ts's queue
// doc comment and worker/trending-drops.ts's `runManualTrigger` for why:
// even though the selection/claim work is normally fast, it is NOT
// guaranteed to fit Discord's 3-second window on a cold Lambda + cold
// Prisma connection (plan §8.3), and — more importantly — a route handler
// cannot reliably keep running after it returns a response, so anything
// that must happen AFTER a deferred ack has to live in a durable queue.
// ═══════════════════════════════════════════════════════════════════════

/** Redis `SET ... EX ... NX` cooldown window (plan §8.3 step 4) — the same
 *  primitive lib/transcribe-budget.ts's once-per-day alert dedupe uses. Stops
 *  one staff member burning ASR budget and rate-limit headroom on repeat
 *  invocations. */
const TRENDING_COOLDOWN_SECONDS = 300;

/** Resolve just the GUILD ID backing a feed config, for the defense-in-depth
 *  cross-guild comparison (plan §8.3 step 3: "should never fire" — snowflakes
 *  are globally unique). Deliberately does NOT decrypt a bot token or make
 *  any Discord call; it only needs the guild id to compare. */
async function resolveTrendingFeedGuildId(
  config: { readonly brandId: string | null },
): Promise<string | null> {
  if (config.brandId) {
    const row = await prisma.campaignMessaging.findFirst({
      where: {
        platform: "DISCORD",
        campaign: { brandId: config.brandId, userId: config.brandId, archivedAt: null },
      },
      select: { guildId: true },
    });
    return row?.guildId ?? null;
  }
  const membership = getDiscordMembershipConfig();
  return membership.configured ? membership.value.guildId : null;
}

async function handleTrending(interaction: CommandInteraction): Promise<InteractionResponse> {
  // 1) Kill switch — fresh, before anything else (plan §8.3 step 1).
  const dropsEnabled = await getTrendingDropsEnabled({ fresh: true });
  if (!dropsEnabled) {
    return ephemeralReply("Trending drops are turned off right now.");
  }

  // 2) Authorization — the SAME staff-role gate /remind and /note fall back
  // to (checkStaffRole, guild-org.ts). Guild membership is NEVER
  // authorization on its own — see that file's docstring.
  const staff = checkStaffRole(interaction);
  if (staff.kind === "unconfigured") return staffRoleUnconfiguredReply();
  if (staff.kind === "not-staff") return notStaffReply();

  const channelId = interaction.channel_id;
  if (!channelId) {
    return ephemeralReply("I can't tell which channel this is, so I haven't queued anything.");
  }

  // 3) Config resolution — BY CHANNEL. channelId is @unique, so this is
  // exactly one config or none (plan §8.3 step 3, I-8).
  const config = await prisma.discordTrendingFeedConfig.findFirst({
    where: { channelId, enabled: true },
  });
  if (!config) {
    return ephemeralReply(
      "This channel doesn't have a trending-drops feed set up. Ask an admin to add one in Discord settings.",
    );
  }
  if (config.blockedAt) {
    return ephemeralReply(
      "This feed is currently blocked (a permission or token problem) — ask an admin to check Discord settings and retry.",
    );
  }
  const configGuildId = await resolveTrendingFeedGuildId(config);
  if (configGuildId && interaction.guild_id && configGuildId !== interaction.guild_id) {
    // Defense-in-depth only — should never fire (plan §8.3 step 3).
    return ephemeralReply("This channel's trending feed doesn't belong to this server.");
  }

  // 4) Cooldown (plan §8.3 step 4).
  const claimed = await getPublisher().set(
    `trending:cooldown:${channelId}`,
    "1",
    "EX",
    TRENDING_COOLDOWN_SECONDS,
    "NX",
  );
  if (claimed !== "OK") {
    return ephemeralReply("A drop is already queued for this channel — give it a few minutes.");
  }

  // 5) Hand off + defer. This route NEVER selects, claims, or writes
  // lastDropDay — see prisma/__tests__/discord-trending-drops-spine-migration.test.ts.
  const applicationId =
    interaction.application_id || process.env.DISCORD_APP_ID || process.env.DISCORD_CLIENT_ID;
  const interactionToken = interaction.token;
  if (!applicationId || !interactionToken) {
    console.error("[discord/trending] missing application_id or interaction token on the payload");
    return ephemeralReply("Something's misconfigured on my end — try again in a bit.");
  }

  await enqueueTrendManualTrigger({
    feedConfigId: config.id,
    interactionToken,
    applicationId,
    requestedAt: new Date().toISOString(),
  });

  return deferredEphemeralReply();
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

  // /trending has its OWN authorization model (channel + staff role, not
  // requireActor's guild-resolves-an-org roster model) — handled before
  // requireActor is ever called.
  if (name === TRENDING_COMMAND_NAME) return handleTrending(interaction);

  // ⚠️ /paid LIKEWISE BYPASSES requireActor, AND THAT IS NOT A LOOSENING.
  // requireActor grants authority from ORG membership or a guild STAFF ROLE —
  // both of which an editor or a brand manager can hold. Settling a payout
  // needs strictly more than that: Ripple `adminRole === "ADMIN"`, in the
  // Ripple guild, in a mapped editor channel. lib/discord/commands/paid.ts
  // checks all three itself, so routing it through requireActor first would
  // add a WEAKER gate in front of a stronger one, not a second one.
  if (name === PAID_COMMAND_NAME) return handlePaid(interaction);

  if (name !== REMIND_COMMAND_NAME && name !== NOTE_COMMAND_NAME && name !== GOAL_COMMAND_NAME) {
    return ephemeralReply("I don't know that command.");
  }

  const gate = await requireActor(interaction);
  if (gate.reply) return gate.reply;

  if (name === REMIND_COMMAND_NAME) return handleRemind(interaction, gate.resolved);
  if (name === NOTE_COMMAND_NAME) return handleNote(interaction, gate.resolved);
  return handleGoal(interaction, gate.resolved);
}

/** A dropdown row: "Sam Smith — Acme" (the org half only when it matters). */
function choiceFor(actor: DiscordActor, target: RosterTarget): AutocompleteChoice {
  const base = creatorLabel(target);
  return {
    name: actor.orgs.length > 1 ? `${base}, ${target.org.orgName}` : base,
    value: encodeTargetValue(target.org.orgId, target.creatorId),
  };
}

/**
 * Handle an APPLICATION_COMMAND_AUTOCOMPLETE (type 4) on the `creator:` option.
 *
 * Autocomplete CANNOT be deferred and fires on every keystroke, so this stays
 * at a small number of indexed reads and a bounded `take`.
 *
 * IT GOES THROUGH THE SAME `requireActor` AS THE COMMAND, on purpose. If it
 * kept its own looser rule the two would drift, and the drift would be visible
 * as either (a) a staff member being told to "link your Ripple account" in the
 * dropdown and then being served fine by the command — the exact friction the
 * owner objected to — or, far worse, (b) the dropdown listing a roster the
 * command would have refused, which leaks member NAMES to anyone who can type
 * in the server. The roster is private data; the picker must be gated exactly
 * like the write.
 *
 * A refused caller gets ONE explanatory row rather than an empty box: there is
 * no way to send an ephemeral message from an autocomplete, and an empty
 * dropdown is indistinguishable from "the bot is broken". Its value is the text
 * they typed, so selecting it lands on the command path, which answers with the
 * full ephemeral reason (link URL, staff-role instructions, whatever applies).
 */
export async function handleDiscordAutocomplete(
  interaction: CommandInteraction,
): Promise<InteractionResponse> {
  const focused = focusedOption(interaction);
  // Only `creator:` is autocompleted; anything else gets an empty list, which
  // is the correct "no suggestions" answer for a plain text field.
  if (!focused || focused.name !== CREATOR_OPTION) return autocompleteReply([]);

  const gate = await requireActor(interaction);
  if (gate.reply) {
    return autocompleteReply([
      {
        name: "I can't reach a roster for you here. Press Enter to see why",
        value: focused.query || "?",
      },
    ]);
  }
  const { actor } = gate.resolved;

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
