/**
 * lib/discord/creator-join-gate.ts — "HAS THIS CREATOR JOINED THE RIPPLE
 * DISCORD, AND DID THEIR PRIVATE CHANNELS ACTUALLY GET CREATED?"
 *
 * Owner, verbatim (2026-08-14): *"make the creator join the discord in their
 * onboarding too, and they should have their own flow that creates a private
 * channel for them"*.
 *
 * ═══ THIS IS NOT A THIRD MEMBERSHIP CHECK ══════════════════════════════════
 * There is exactly ONE membership check in this repo,
 * `checkDiscordMembershipForUser` (./membership), and this module calls it —
 * the same call `auto-edit-gate.ts` and `payout-gate.ts` make. What lives here
 * is the ONBOARDING copy and one extra fact those two do not need: whether the
 * private channels the step PROMISES actually exist yet.
 *
 * ═══ WHY THE CHANNEL FACT HAD TO BE ADDED ══════════════════════════════════
 * The creator onboarding step's own copy is "join and we open your private
 * support and editing channels". Membership alone cannot back that sentence:
 *   - the channels are created by a RECONCILER on a 10-minute cron
 *     (worker/discord-member-provision.ts), so a creator who joins is a member
 *     for up to ten minutes BEFORE any channel exists, and
 *   - provisioning needs MORE config than membership does
 *     (DISCORD_COMMUNITY_STAFF_ROLE_IDS on top of the bot token and guild id),
 *     so a deployment can answer "yes, you are a member" forever while no
 *     channel will EVER be created.
 * Ticking the step on membership alone would therefore be the exact failure
 * the owner called out: telling a creator "you're in" when nothing was created.
 * So the gate carries `channels`, and the surface says which of the two it is.
 *
 * ═══ WHAT THIS MODULE DOES NOT DO ══════════════════════════════════════════
 * It NEVER creates a channel, never calls Discord to write, and never adds a
 * second provisioning path. `provisionMemberChannels` is the only writer, its
 * idempotency lives in the `@@unique([guildId, discordUserId])` index on
 * `DiscordMemberProvision`, and this module is a READER of that same row. A
 * per-creator "provision now" button would be a second writer racing the
 * sweep for the same unique key, which is how you get the duplicate the
 * schema was designed to prevent.
 *
 * PRISMA + FETCH, NO next/*: importable by the app and the Railway worker.
 */
import { prisma } from "@/lib/prisma";
import {
  discordCommunityInviteUrl,
  getDiscordProvisioningConfig,
  getDiscordMembershipConfig,
} from "./community-config";
import {
  checkDiscordMembershipForUser,
  type MembershipCheck,
  type MembershipReason,
} from "./membership";
import { isProvisionComplete, isProvisionParked } from "./provisioning";
import { loadEditingEligibleDiscordIds } from "./editing-entitlement";

/**
 * The state of THIS creator's private channel pair.
 *
 * Five values, and each one is a genuinely different sentence to a creator.
 * There is deliberately no "ok/not ok" boolean: "we are still opening them",
 * "we could not open them", and "this deployment cannot open them at all" are
 * three different truths and collapsing them is how a silent no-op happens.
 */
export type CreatorChannelState =
  /** Both channels exist. The promise in the step's copy is kept. */
  | "ready"
  /** Member, provisioning IS configured, the sweep has not finished yet. */
  | "pending"
  /**
   * ⚠️ THE SPLIT-DEPLOYMENT TRAP, AND IT IS LIVE RIGHT NOW (2026-08-14).
   *
   * The APP (Vercel) answers "are you a member?" and reads this state. The
   * SWEEP that actually creates the channels runs on the RAILWAY WORKER, a
   * separate service with its own environment. The owner has set the creator
   * ids on Vercel and NOT on Railway.
   *
   * So every config check the app can make comes back green, no channel is
   * ever created, and a naive reading reports `pending` — "about ten minutes"
   * — forever. That is the silent-success failure wearing a different hat, and
   * config alone cannot detect it because the app cannot see the worker's
   * environment.
   *
   * What it CAN see is evidence of work: the sweep stamps `lastSeenAt` on every
   * row it touches, every tick. No rows at all, or a newest row that has not
   * been touched in far longer than the tick interval, means the sweep is not
   * running against this guild whatever the app's own environment says.
   */
  | "stalled"
  /** The sweep tried and Discord refused enough times to park this member. */
  | "failed"
  /**
   * Provisioning is not configured on this deployment (most commonly
   * DISCORD_COMMUNITY_STAFF_ROLE_IDS), so no channel will ever be created no
   * matter how long anyone waits. An OPERATOR problem, never the creator's.
   */
  | "unavailable"
  /** Not a member yet, or we could not read the row. Nothing to claim. */
  | "unknown";

export interface CreatorDiscordJoinGate {
  /** True ONLY on an affirmatively confirmed guild membership. */
  readonly allowed: boolean;
  /** Verbatim from the membership check, so callers can branch precisely. */
  readonly reason: MembershipReason;
  /** One honest sentence about the MEMBERSHIP, safe to render as-is. */
  readonly message: string;
  /** The community invite. Present on every outcome. */
  readonly joinUrl: string;
  readonly actionLabel: string;
  /**
   * TRUE  = the creator can fix this themselves (link, or join).
   * FALSE = we could not check, or it is our configuration. Never an accusation.
   */
  readonly userActionable: boolean;
  /** Set when reason === "rate_limited"; seconds, rounded up. */
  readonly retryAfterSeconds?: number;
  /** Whether the private channels exist. See {@link CreatorChannelState}. */
  readonly channels: CreatorChannelState;
  /**
   * One honest sentence about the CHANNELS, or null when there is nothing
   * truthful to say yet (they are not a member, so no channel is owed).
   */
  readonly channelMessage: string | null;
}

/**
 * Copy per membership outcome. Creator voice, and none of it blames a creator
 * for an outage or for configuration nobody told them about.
 */
function describe(reason: MembershipReason): {
  message: string;
  actionLabel: string;
  userActionable: boolean;
} {
  switch (reason) {
    case "member":
      return {
        message: "You're in the Ripple Discord.",
        actionLabel: "Open Discord",
        userActionable: false,
      };
    case "not_linked":
      return {
        message:
          "Connect your Discord account so we know which member is you. It takes a " +
          "few seconds, we only read your username, and we never post as you.",
        actionLabel: "Connect Discord",
        userActionable: true,
      };
    case "not_in_guild":
      return {
        message: "Join the Ripple Discord with the account you connected.",
        actionLabel: "Join the Discord",
        userActionable: true,
      };
    case "not_configured":
      return {
        message:
          "Our Discord isn't switched on for this deployment yet, so there's nothing " +
          "to join right now. Nothing you did, and nothing else in Ripple is affected.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    case "bot_misconfigured":
      return {
        message:
          "We couldn't check your Discord membership because our own Discord bot is " +
          "misconfigured. This is on us, not you. Everything else in Ripple keeps working.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    case "rate_limited":
      return {
        message:
          "Discord is rate limiting us, so we can't confirm your membership this " +
          "second. Try again in a moment. Nothing is wrong on your side.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    default:
      return {
        message:
          "We couldn't reach Discord to check your membership just now. Try again in " +
          "a moment. Nothing is wrong on your side.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
  }
}

/** The sentence for each channel state. `null` = say nothing, claim nothing. */
function describeChannels(state: CreatorChannelState): string | null {
  switch (state) {
    case "ready":
      return "Your private Discord access is ready.";
    case "pending":
      return "We're opening your private channels now. They usually appear within about ten minutes of joining.";
    case "failed":
      return "We couldn't open your private channels. Discord kept refusing, so the Ripple team has to look at it. Nothing is wrong with your account.";
    case "unavailable":
      return "Private channels aren't switched on for this deployment yet, so none will be created. Nothing you did.";
    case "stalled":
      return "We can't open your private channels right now: the service that creates them hasn't run recently. Nothing you did, and nothing else in Ripple is affected.";
    default:
      return null;
  }
}

/**
 * How long after the last sweep touch we stop calling it "pending".
 *
 * The cron is every 10 minutes, so three missed ticks is a confident signal
 * rather than a slow minute. Deliberately generous: calling a healthy sweep
 * stalled would be its own dishonesty, and the cost of waiting a bit longer to
 * say so is one more "about ten minutes" message.
 */
const SWEEP_STALE_MS = 35 * 60_000;

/**
 * Has the provisioning sweep touched THIS guild recently?
 *
 * Reads `lastSeenAt`, which the sweep stamps on every row it sees on every
 * tick. Returns TRUE on a database error: inventing an outage because one query
 * failed would be exactly the false alarm this state exists to avoid, and
 * "pending" is the safer thing to say when we do not know.
 */
async function sweepIsLive(guildId: string, now: number): Promise<boolean> {
  try {
    const latest = (await prisma.discordMemberProvision.findFirst({
      where: { guildId },
      orderBy: { lastSeenAt: "desc" },
      select: { lastSeenAt: true },
    })) as { lastSeenAt: Date } | null;
    // NO ROWS AT ALL means the sweep has never successfully run against this
    // guild — not that this creator is early. The sweep upserts a row for
    // EVERY member it lists, so a single completed tick leaves hundreds.
    if (!latest) return false;
    return now - latest.lastSeenAt.getTime() < SWEEP_STALE_MS;
  } catch {
    return true;
  }
}

/** The provisioning row's fields this module reads. Declared locally so there
 *  is no compile-time dependency on a client that may not be regenerated. */
interface ProvisionSnapshot {
  supportChannelId: string | null;
  editingChannelId: string | null;
  provisionedAt: Date | null;
  failedAttempts: number;
  /** ⚠️ READ WITH `failedAttempts`, NEVER WITHOUT IT — see `isProvisionParked`.
   *  The kind recorded here is what decides whether the ceiling is a park or a
   *  retry, so selecting the counter alone can only produce the wrong copy. */
  lastError: string | null;
}

/**
 * Resolve the channel state for a CONFIRMED member.
 *
 * Looked up by `(guildId, discordUserId)` — the unique index — and NOT by
 * `DiscordMemberProvision.userId`. That column is attached opportunistically at
 * the END of a successful provision (`attachRippleUser`), so keying on it would
 * report "pending" forever for anyone whose provision failed before that write,
 * which is precisely the case that most needs to read "failed".
 *
 * Never throws: a database blip resolves to "unknown", which says nothing
 * rather than something false.
 */
export async function resolveCreatorChannelState(
  discordUserId: string | null,
  now: number = Date.now(),
): Promise<CreatorChannelState> {
  const provisioning = getDiscordProvisioningConfig();
  if (!provisioning.configured) return "unavailable";
  if (typeof discordUserId !== "string" || discordUserId.length === 0) return "unknown";
  const editingEligible = (await loadEditingEligibleDiscordIds([discordUserId], new Date(now))).has(discordUserId);
  let suppressSupport = false;
  try {
    suppressSupport = Boolean(await prisma.editorProfile.findFirst({
      where: {
        active: true,
        status: { in: ["PENDING", "APPROVED"] },
        user: { discordUserId },
      },
      select: { id: true },
    }));
  } catch {
    return "unknown";
  }
  // A pending applicant on Lite/Free is owed no room. Membership can still be
  // confirmed, but no channel existence claim is possible or needed.
  if (suppressSupport && !editingEligible) return "unknown";

  // ⚠️ NO CREATOR CATEGORY ⇒ UNAVAILABLE, NOT PENDING (owner, 2026-08-14:
  // *"for their prviate channel I dont thin you have any discord ids for
  // that"* — and production confirms DISCORD_COMMUNITY_MEMBER_CATEGORY_ID is
  // unset while the editor one is set).
  //
  // `provisionMemberChannels` now REFUSES to create a loose channel at the
  // guild root when there is no category to file it under, so in this state no
  // channel is ever coming. Reporting "pending" would tell the creator to wait
  // ten minutes, forever. This is the half-configured trap the `unavailable`
  // state exists for, and it is a DIFFERENT missing id from the one the
  // `configured` check above covers, which is why it needs its own line.
  //
  // Pro/Max creators need both categories, except active editor applicants:
  // their creator editing room is allowed while support is suppressed. Lite/
  // Free creators need support unless they are applicants.
  //
  // NOTE it deliberately reads neither DISCORD_EDITOR_CATEGORY_ID nor any
  // editor id. A Ripple editor whose own channels are filed under "Editors" is
  // served by the EDITOR roadmap, not by this creator gate; counting that as
  // "configured" would report a working staff setup as availability to a
  // creator for whom nothing will be created.
  if (
    (!suppressSupport && !provisioning.value.creatorSupportCategoryId) ||
    (editingEligible && !provisioning.value.creatorEditorChatCategoryId)
  ) {
    return "unavailable";
  }

  let row: ProvisionSnapshot | null = null;
  try {
    row = (await prisma.discordMemberProvision.findUnique({
      where: {
        guildId_discordUserId: { guildId: provisioning.value.guildId, discordUserId },
      },
      select: {
        supportChannelId: true,
        editingChannelId: true,
        provisionedAt: true,
        failedAttempts: true,
        lastError: true,
      },
    })) as ProvisionSnapshot | null;
  } catch {
    return "unknown";
  }

  // No row at all: EITHER the sweep has not reached them yet, or it is not
  // running at all against this guild (the split-deployment trap — see the
  // `stalled` docblock). Those need different sentences, so ask.
  if (row === null) {
    return (await sweepIsLive(provisioning.value.guildId, now)) ? "pending" : "stalled";
  }

  // Same entitlement-aware completion rule as the writer: support is enough
  // for Lite/Free, while Pro/Max must wait for their editing room as well.
  if (isProvisionComplete(row, false, editingEligible, suppressSupport)) return "ready";

  // Parked. `provisionMemberChannels` skips a row it calls parked, so it will
  // NOT self-heal on the next tick and telling the creator to wait would be a lie.
  //
  // ⚠️ ASKED, NEVER RESTATED. The ceiling ALONE is not the parked condition: a
  // row sitting at 5 attempts on a GUILD-WIDE failure (the bot lost
  // MANAGE_CHANNELS) is un-parked by the sweep on sight and retried every ten
  // minutes, and `failedAttempts` is only reset in the SUCCESS path — so it
  // stays at 5 for the whole outage. Restating the ceiling here told every
  // creator in the guild their channels had FAILED, terminally, while the sweep
  // was actively self-healing their row (owner-observed, 2026-08-23). One
  // predicate, `isProvisionParked`, now answers for both.
  if (isProvisionParked(row)) return "failed";

  // A HALF-PROVISIONED row, or one claimed but never finished. Same question
  // as above: is anything still working on it, or did the sweep stop?
  return (await sweepIsLive(provisioning.value.guildId, now)) ? "pending" : "stalled";
}

/** Turn a membership answer plus a channel state into the gate payload. PURE. */
export function toCreatorJoinGate(
  check: MembershipCheck,
  channels: CreatorChannelState,
): CreatorDiscordJoinGate {
  const copy = describe(check.reason);
  const allowed = check.member === true && check.reason === "member";
  return {
    allowed,
    reason: check.reason,
    message: copy.message,
    joinUrl: discordCommunityInviteUrl(),
    actionLabel: copy.actionLabel,
    userActionable: copy.userActionable,
    ...(check.retryAfterMs !== undefined
      ? { retryAfterSeconds: Math.ceil(check.retryAfterMs / 1000) }
      : {}),
    // A non-member is owed no channel, so no channel claim is made about them.
    // This is the one place the two facts are allowed to interact.
    channels: allowed ? channels : "unknown",
    channelMessage: allowed ? describeChannels(channels) : null,
  };
}

/**
 * THE call for the creator onboarding roadmap.
 *
 * NEVER THROWS: a rejected promise here would 500 the roadmap, which every
 * creator surface reads. An unexpected error resolves to a closed gate with the
 * honest "couldn't reach Discord" sentence.
 *
 * ⚠️ ONE EXTRA DATABASE READ, AND ONLY WHEN IT CAN SAY SOMETHING. The channel
 * lookup is skipped entirely unless the creator is a CONFIRMED member, so the
 * overwhelmingly common cases (not linked, not configured) cost nothing beyond
 * what the membership check already did, and `not_linked` still short-circuits
 * without touching Discord at all.
 */
export async function assertCreatorDiscordJoin(
  userId: string,
): Promise<CreatorDiscordJoinGate> {
  try {
    const check = await checkDiscordMembershipForUser(userId);
    if (!(check.member === true && check.reason === "member")) {
      return toCreatorJoinGate(check, "unknown");
    }
    const discordUserId = await readLinkedDiscordUserId(userId);
    return toCreatorJoinGate(check, await resolveCreatorChannelState(discordUserId));
  } catch {
    return toCreatorJoinGate({ member: false, reason: "unreachable" }, "unknown");
  }
}

/** The creator's linked Discord snowflake, or null. Never throws. */
async function readLinkedDiscordUserId(userId: string): Promise<string | null> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { discordUserId: true },
    });
    return user?.discordUserId ?? null;
  } catch {
    return null;
  }
}

/**
 * ⛔ MAY THIS REFUSAL BE USED TO BLOCK A CREATOR?
 *
 * Owner, 2026-08-14: *"joining discord should just be mandatory across all
 * creators"*. Joining is a REQUIRED onboarding step for everyone, keyed to
 * nothing — not plan, not boosted campaigns, not tenure. That makes the
 * question below the single most load-bearing line in this feature: it is what
 * decides whether "mandatory" is safe to ship at all.
 *
 * ═══ ONLY A DEFINITIVE NO FROM DISCORD BLOCKS ══════════════════════════════
 * `allowed` is false for SEVEN reasons and only TWO of them are statements
 * about the creator:
 *
 *   not_linked   — they have not told us which Discord account is theirs.
 *   not_in_guild — Discord affirmatively answered 404: they are not a member.
 *
 * The other five (`not_configured`, `bot_misconfigured`, `rate_limited`,
 * `unreachable`, and anything unforeseen) are statements about US or about
 * Discord's uptime. Treating those as "not joined" would mean:
 *   · Discord rate-limits us or has an outage ⇒ EVERY new creator is stuck in
 *     onboarding, including ones who have just paid us;
 *   · a stale bot token or an unset guild id ⇒ the same, permanently. AND
 *     THAT IS THE STATE OF SEVERAL ENVIRONMENTS RIGHT NOW — the creator half
 *     of the Discord configuration is unset in production. Without this split,
 *     making the step mandatory today would wall every single new creator on
 *     day one.
 *
 * So this FAILS OPEN on infrastructure and CLOSED only on a real answer. The
 * cost of failing open is a creator who is briefly not in the Discord, which
 * the provisioning sweep reconciles the moment the outage ends. The cost of
 * failing closed is an unrecoverable dead end on a product they pay for.
 *
 * ⚠️ ONE PREDICATE, ONE MEANING. The onboarding roadmap reads it to decide
 * whether the step is ENFORCED (`discordIndeterminate` is its negation for a
 * closed gate). Anything else that ever wants to refuse a creator over Discord
 * must read THIS, never re-derive it from `reason` — two hand-written copies of
 * "which failures are real" is how one surface blocks somebody another surface
 * has already let through.
 */
export function discordJoinBlocks(
  gate: Pick<CreatorDiscordJoinGate, "allowed" | "reason">,
): boolean {
  if (gate.allowed) return false;
  return gate.reason === "not_linked" || gate.reason === "not_in_guild";
}

/**
 * Is the Discord JOIN step meaningful on this deployment at all?
 *
 * ⚠️ THIS IS THE MEMBERSHIP CONFIG, NOT THE LINK CONFIG, AND THAT IS THE FIX.
 * The creator roadmap used to skip this step on `isDiscordLinkConfigured()`
 * (DISCORD_CLIENT_ID + NEXTAUTH_SECRET), which answers "can a creator START
 * the OAuth link?" — a different question. A deployment with the OAuth app
 * configured but no bot token would show the step, let a creator complete it
 * by linking, and never put them in a guild or open a channel.
 *
 * Mirrors the EDITOR roadmap's rule exactly (`discord.reason ===
 * "not_configured"` ⇒ skip), so the two roadmaps cannot drift into two
 * different ideas of when the Discord step exists.
 */
export function isDiscordJoinConfigured(): boolean {
  return getDiscordMembershipConfig().configured;
}
