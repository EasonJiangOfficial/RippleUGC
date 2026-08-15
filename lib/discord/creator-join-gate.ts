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
import { MAX_PROVISION_ATTEMPTS } from "./provisioning";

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
        message:
          "Join the Ripple Discord with the account you connected. Once you're in, we " +
          "open your own private channels there.",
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
      return "Your private support and editing channels are open in the server. Only you and the Ripple team can see them.";
    case "pending":
      return "We're opening your private channels now. They usually appear within about ten minutes of joining.";
    case "failed":
      return "We couldn't open your private channels. Discord kept refusing, so the Ripple team has to look at it. Nothing is wrong with your account.";
    case "unavailable":
      return "Private channels aren't switched on for this deployment yet, so none will be created. Nothing you did.";
    default:
      return null;
  }
}

/** The provisioning row's fields this module reads. Declared locally so there
 *  is no compile-time dependency on a client that may not be regenerated. */
interface ProvisionSnapshot {
  supportChannelId: string | null;
  editingChannelId: string | null;
  provisionedAt: Date | null;
  failedAttempts: number;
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
): Promise<CreatorChannelState> {
  const provisioning = getDiscordProvisioningConfig();
  if (!provisioning.configured) return "unavailable";
  if (typeof discordUserId !== "string" || discordUserId.length === 0) return "unknown";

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
      },
    })) as ProvisionSnapshot | null;
  } catch {
    return "unknown";
  }

  // No row at all: the sweep has simply not reached them yet. That IS pending —
  // provisioning is configured, so the next tick will claim them.
  if (row === null) return "pending";

  // BOTH channels, not either: a half-provisioned member (support created,
  // editing 429'd) must not read as done. `provisionedAt` alone is not enough
  // either, since it is stamped by the same update that could race a partial.
  if (row.supportChannelId && row.editingChannelId) return "ready";

  // Parked. `provisionMemberChannels` skips a row past this ceiling, so it will
  // NOT self-heal on the next tick and telling the creator to wait would be a lie.
  if (row.failedAttempts >= MAX_PROVISION_ATTEMPTS) return "failed";

  return "pending";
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
