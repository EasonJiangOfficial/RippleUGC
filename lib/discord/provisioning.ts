/**
 * lib/discord/provisioning.ts — idempotent private member channels. Creators
 * get support; only effective Pro/Max creators also get client-editor chat.
 * Ripple editors retain their separate private editor-admin room.
 *
 * Owner ask, verbatim: "build an automation with the discord bot where when
 * they join they automatically get created a support channel and editing
 * channel that are private channels."
 *
 * ═══ IDEMPOTENCY IS THE WHOLE DESIGN, NOT A GUARD ON TOP OF IT ═════════════
 * `DiscordMemberProvision` is UNIQUE on (guildId, discordUserId) and holds the
 * two channel ids. The sequence per member is:
 *
 *   1. upsert the row  — the unique index makes this the atomic CLAIM. Two
 *      concurrent attempts cannot both create a row.
 *   2. if supportChannelId is set, SKIP creating a support channel. Same for
 *      editing. WHICH of the two the member is owed at all is `channelPlanFor`
 *      — a Pro/Max creator is owed both, a Ripple editor only the editing one.
 *   3. create a channel, then persist its id IMMEDIATELY — one write per
 *      channel, not one write at the end. A crash between the two creations
 *      resumes on the next tick and creates only the missing one.
 *
 * So a rejoin, a duplicate event, a retry, a redeploy mid-run, and two worker
 * replicas all converge on exactly one set (a creator's pair, an editor's one). The property is enforced by a
 * database constraint plus a read-before-create, not by hoping the event
 * arrives once.
 *
 * ═══ LEAVE POLICY: KEEP. ═══════════════════════════════════════════════════
 * When a member disappears from the guild we stamp `leftAt` and change NOTHING
 * in Discord. No delete, no archive, no permission churn.
 *   - DELETE is unrecoverable and destroys a support transcript that is
 *     routinely the only record of what was promised to a creator.
 *   - ARCHIVE does not exist for a guild text channel (only threads archive),
 *     so "archiving" would really mean moving it to a category and stripping
 *     overwrites — churn with a failure mode (a half-applied move) and no
 *     benefit.
 *   - Doing nothing is also SAFE by construction: a person who has left the
 *     guild cannot see any channel in it, member overwrite or not.
 * A rejoin clears `leftAt` and REUSES the same pair, so their history is still
 * there when they come back. If the owner later wants tidy-up, the right shape
 * is an explicit staff-run sweep over rows with an old `leftAt` — not an
 * automatic deletion triggered by someone leaving.
 *
 * NO next/*, NO next-auth, NO react — the Railway worker imports this.
 */
import { prisma } from "@/lib/prisma";
import { withDiscordIdentityLock } from "./identity-lock";
import { createOwnedChannel } from "./create-owned-channel";
import { roomPurposePatch } from "./room-purpose";
import { ensureEligibleEditingRole, loadEditingEligibleDiscordIds, loadConfirmedLiteDiscordIds, removeConfirmedLiteEditingChannel } from "./editing-entitlement";
import {
  DISCORD_ACCESS_USER_SELECT,
  isCreatorCustomer,
  MAX_REVOCATIONS_PER_TICK,
  revokeFreeTierMembers,
  revokeUnlinkedMembers,
  type FreeTierRevocationPass,
} from "./free-tier-access";
import { getRetryDeadline, setRetryDeadline } from "@/lib/cron-lock";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import {
  categoryEnvVarFor,
  discordCreatorRoleId,
  discordEditorRoleId,
  discordFreeTierRevokeMode,
  discordUnlinkedRevokeMode,
  nextOverflowCategoryEnvVar,
  resolveChannelCategoryIds,
  getDiscordProvisioningConfig,
  warnOnWideDiscordStaffGrant,
  type DiscordProvisioningConfig,
} from "./community-config";
import {
  buildChannelCapacity,
  describeCategoryRoom,
  guildRoom,
  pickCategoryWithRoom,
  reserveChannelSlot,
  DISCORD_GUILD_CHANNEL_CAP,
  DISCORD_GUILD_WARN_ROOM,
  type DiscordChannelCapacity,
} from "./capacity";
import {
  buildChannelCreatePayload,
  buildPrivateChannelOverwrites,
  staffRoleIdsForKind,
  buildWelcomeMessage,
  memberDisplayName,
  type ProvisionedChannelKind,
} from "./channel-plan";
import {
  addGuildMemberRole,
  removeGuildMemberRole,
  replaceChannelOverwrites,
  fetchChannel,
  updateChannelPurpose,
  listGuildChannels,
  listGuildMembers,
  postChannelMessage,
  type DiscordFailure,
  type DiscordGuildMember,
} from "./rest";

/**
 * After this many consecutive failures a member is parked. A row Discord keeps
 * rejecting (a deleted account, a name that trips a server rule, a guild at the
 * 500-channel ceiling) would otherwise consume the tick's whole rate-limit
 * budget every 10 minutes, forever, starving members who WOULD succeed.
 *
 * ⚠️ PARKING IS ONE-WAY UNLESS THE ROW GETS ANOTHER ATTEMPT. The reset to 0
 * lives in the SUCCESS path, which the park check returns before reaching, so
 * a parked row can only be freed by not being parked in the first place. That
 * is why `isGuildWideFailureKind` matters so much: it is the only thing
 * standing between one operator mistake and a permanently parked guild.
 */
export const MAX_PROVISION_ATTEMPTS = 5;

/**
 * ⛔ A GUILD-WIDE FAILURE IS NOT THE MEMBER'S FAULT, SO IT MUST NOT SPEND THE
 * MEMBER'S RETRY BUDGET.
 *
 * `failedAttempts` exists for rejections that are ABOUT ONE MEMBER — a deleted
 * account, a display name that trips a server rule, a guild at the 500-channel
 * ceiling. Those genuinely will not fix themselves, so parking the row stops it
 * burning the tick's rate-limit budget forever.
 *
 * A 401/403 is a different animal entirely: the bot token is wrong, or the bot
 * is missing MANAGE_CHANNELS / MANAGE_ROLES in the guild. EVERY member fails
 * it identically, and `runDiscordMemberProvisioning` already ends the whole
 * tick on it ("bot is misconfigured"). Counting it against each member walked
 * the entire guild into a permanent park five ticks at a time — and because
 * `failedAttempts` is only ever reset inside the SUCCESS path, which the park
 * check returns before reaching, fixing the bot's permissions in Discord would
 * have changed nothing. The rows stay parked and there is no route, script or
 * decay that unparks them. Observed 2026-08-23: 13 of 13 guild members parked
 * at exactly 5 attempts, all with `forbidden`, and 65 ops alerts nobody could
 * have acted on because acting on them would not have helped.
 *
 * So guild-wide kinds are recorded but NOT counted, and a row already parked on
 * one is un-parked on sight — which self-heals the rows the old behaviour
 * stranded, with no migration and no manual data fix.
 *
 * ⚠️ `unavailable` IS ON THIS LIST FOR THE SAME REASON, ADDED 2026-08-24 AFTER
 * IT REPEATED THE TRAP IN A NEW COAT. `classifyDiscordError` folds THREE things
 * into that one kind: a network throw whose fate is unknown, any 5xx, and any
 * definite non-4xx status — which includes a guild that has hit a Discord
 * channel ceiling. NONE of those is the member's own problem, and the ceiling
 * case in particular fails EVERY member identically, exactly like a 403.
 * Observed the same day the 403 was fixed: the last two members of the last
 * tick, and only those two, parked at 5 attempts on `unavailable` while all 50
 * before them succeeded — the signature of a guild-level limit, not a poison
 * row. The poison-row guard that `failedAttempts` exists for is still real and
 * still armed: `not_found` (a member Discord no longer has) still parks.
 *
 * The cost of NOT parking these is bounded and deliberate: one retry per member
 * per tick, inside `MAX_PROVISIONS_PER_TICK`. The cost of parking them is a
 * member who never gets channels and no way to notice — which is strictly
 * worse, and is why `runDiscordMemberProvisioningSweep` now also refuses to
 * resolve its alert while `failed > 0`.
 */
/*
 * ⚠️ A CATEGORY-FULL 400 IS ALREADY ON THIS LIST, AND THAT IS THE WHOLE
 * RECOVERY MECHANISM FOR THE MEMBERS THE CEILING STRANDED.
 *
 * Discord answers a full category with HTTP 400, which `classifyDiscordError`
 * folds into `unavailable` — a kind this function has called guild-wide since
 * 2026-08-24. So a row that failed on capacity is NOT counted, and a row parked
 * on it before that fix is UN-PARKED the moment the sweep looks at it. Verified
 * against production 2026-08-28: of the three still-present rows without a full
 * pair, two sit at `failedAttempts: 5` and one at `0` — all three retried every
 * tick, all three failing only because there was nowhere to put the channel.
 *
 * The consequence is worth stating plainly, because it is the answer to "how do
 * we recover them": THE MOMENT AN OVERFLOW CATEGORY EXISTS THEY PROVISION
 * THEMSELVES, on the next tick, with no script, no migration and nobody being
 * asked to re-connect anything.
 *
 * Do NOT give capacity its own failure kind without adding it here too — that
 * would park every member behind the ceiling five ticks at a time, which is the
 * exact trap the 401/403 case and then the `unavailable` case each fell into.
 */
export function isGuildWideFailureKind(kind: string | null | undefined): boolean {
  return kind === "unauthorized" || kind === "forbidden" || kind === "unavailable";
}

/**
 * The single writer of `lastError`: `"<kind>: [HTTP <status>] <message>"`, with
 * the bracket omitted when the failure carries no status (a network throw,
 * whose fate is genuinely unknown). Kept as one function so the format
 * `failureKindOf` parses has exactly one place it can drift from.
 */
export function formatLastError(failure: DiscordFailure): string {
  const status = "status" in failure && typeof failure.status === "number" ? `[HTTP ${failure.status}] ` : "";
  return `${failure.kind}: ${status}${failure.message}`.slice(0, 500);
}

/**
 * The `kind` prefix `recordFailure` writes into `lastError` (`"<kind>: <msg>"`),
 * or null when the column is empty or shaped unexpectedly.
 */
export function failureKindOf(lastError: string | null | undefined): string | null {
  if (typeof lastError !== "string") return null;
  const i = lastError.indexOf(":");
  if (i <= 0) return null;
  return lastError.slice(0, i).trim() || null;
}

/**
 * ⛳ IS THIS ROW PARKED? THE ONE READING, FOR THE SWEEP **AND** FOR THE
 * CREATOR-FACING GATE.
 *
 * ⚠️ DERIVED, NEVER RESTATED — the same rule {@link channelPlanFor} states for
 * the DONE-condition, applied to the PARKED condition. `failedAttempts >=
 * MAX_PROVISION_ATTEMPTS` **on its own is not it**: a row parked on a
 * guild-wide kind is un-parked on sight and retried every ten minutes (see
 * {@link isGuildWideFailureKind}), and `failedAttempts` is only ever reset
 * inside the SUCCESS path — so a guild-wide outage leaves rows sitting at
 * exactly 5 for the whole of it, and for the window between the permission
 * being restored and the next SUCCESSFUL tick.
 *
 * `lib/discord/creator-join-gate.ts` restated the ceiling without the exemption
 * and therefore told creators their channels had FAILED — a terminal sentence —
 * while the sweep was actively self-healing the very same row. Both callers now
 * ask this function, so the copy and the sweep cannot disagree again.
 */
export function isProvisionParked(row: {
  readonly failedAttempts: number;
  readonly lastError: string | null;
}): boolean {
  return (
    row.failedAttempts >= MAX_PROVISION_ATTEMPTS &&
    !isGuildWideFailureKind(failureKindOf(row.lastError))
  );
}

/**
 * Cap on how many members one tick will provision. A first run against an
 * existing server would otherwise try to create 2 channels for every member at
 * once. Discord's channel-create bucket is small and guild-wide, so a slow
 * backfill across ticks is strictly better than one tick that 429s and
 * accomplishes nothing.
 */
export const MAX_PROVISIONS_PER_TICK = 20;

/**
 * Cap on ROLE WRITES per tick, counted separately from channel creates.
 *
 * Its own budget because it is a different bucket and a different failure: a
 * first run against an existing 1,000-member guild has 1,000 members needing a
 * role and 0 needing channels, so the channel cap would not bound it at all.
 * That is precisely how the hammering shipped — see `reconcileMemberRole`.
 *
 * 50 is a slow, deliberate backfill: a 1,000-member guild converges in about
 * 20 ticks (~3.5 hours) and then costs ZERO writes per tick forever, because
 * the reconciler only writes on a real difference. Spending hours to reach a
 * steady state that is free is strictly better than one tick that 429s and
 * takes the user-facing membership check down with it.
 */
export const MAX_ROLE_WRITES_PER_TICK = 50;

/** Bounded pagination — 20 pages x 1000 = 20k members, far past any real need. */
const MAX_MEMBER_PAGES = 20;

/**
 * Redis deadline name for "do not hit Discord again before X" — same logical
 * name as the `safeWithCronLock("discord-member-provision", …)` lock this
 * sweep already runs under, in a separate `deadline:cron:` namespace so the
 * two never collide. A rate limit does not sleep the tick (a worker tick
 * budget is not something to burn on a wait): it PERSISTS the deadline Discord
 * asked for and ends the tick, so the run 10 minutes from now — on whichever
 * replica's node-cron fires it — skips instead of re-hitting Discord early
 * and compounding the penalty.
 */
const RATE_LIMIT_DEADLINE_NAME = "discord-member-provision";

export interface ProvisionSummary {
  /** Members the guild listing returned. */
  readonly seen: number;
  /** Members whose pair was created (fully) on this tick. */
  readonly provisioned: number;
  /** Members skipped because they already had both channels. */
  readonly alreadyProvisioned: number;
  /** Members whose provisioning failed on this tick. */
  readonly failed: number;
  /** Rows marked as having left the guild on this tick. */
  readonly departed: number;
  /** Set when the tick stopped early; a human-readable reason. */
  readonly stoppedReason?: string;
  /**
   * Editors handed the Discord editor role on this tick. OPTIONAL, so every
   * existing construction of this type (including the worker's catch-all) keeps
   * compiling — and absent means "the role half is not configured", which is a
   * different statement from `0`.
   */
  readonly editorRolesGranted?: number;
  /**
   * Role WRITES issued this tick (grants + revokes). The number an operator
   * should watch: a healthy steady-state guild reports 0 here forever, and a
   * non-zero reading every tick means the reconciler and Discord disagree about
   * something (most often the bot's role sitting below the role it is trying to
   * manage, which 403s every attempt).
   */
  readonly roleWrites?: number;
  /** Channels whose permission overwrites were re-applied this tick. */
  readonly overwriteRepairs?: number;
  /**
   * Members this tick could not provision because there was nowhere to put the
   * channel — every configured category full, or the guild at 500.
   *
   * SEPARATE FROM `failed` on purpose: nothing was attempted and nothing is
   * wrong with these members, so they must not read as poison rows. But they
   * must not read as a clean tick either, which is why a non-zero count sets
   * `stoppedReason` and therefore raises the ops alert.
   */
  readonly capacityBlocked?: number;
  /** Live channel occupancy at the START of the tick. Absent = not read. */
  readonly channelsUsed?: number;
  /** Free-tier / expired-trial members removed from the guild this tick. */
  readonly membersRemoved?: number;
  /** Unlinked members removed after the link deadline this tick. */
  readonly unlinkedRemoved?: number;
  /**
   * Set when Discord refused a free-tier or unlinked removal with 401/403 (the bot lacks
   * Kick Members or ranks below the member). Provisioning for everyone else
   * continues and `stoppedReason` stays unset; the worker raises the ops alert.
   */
  readonly freeTierRevokeBlocked?: "unauthorized" | "forbidden";
  /** How many members hit that 401/403 this tick. Set with freeTierRevokeBlocked. */
  readonly freeTierRevokeBlockedCount?: number;
}

const EMPTY_SUMMARY: ProvisionSummary = {
  seen: 0,
  provisioned: 0,
  alreadyProvisioned: 0,
  failed: 0,
  departed: 0,
  roleWrites: 0,
  overwriteRepairs: 0,
};

/** Row shape this module reads/writes. Declared locally so the module has no
 *  compile-time dependency on a generated type that may not exist yet in a
 *  worktree whose client has not been regenerated. */
interface ProvisionRow {
  id: string;
  discordUserId: string;
  supportChannelId: string | null;
  editingChannelId: string | null;
  provisionedAt: Date | null;
  failedAttempts: number;
  lastError: string | null;
}

/** One step of the plan: the kind of channel and the column that holds its id. */
export interface ProvisionChannelStep {
  readonly kind: ProvisionedChannelKind;
  readonly field: "supportChannelId" | "editingChannelId";
}

/**
 * ⛳ HOW MANY CHANNELS DOES THIS MEMBER GET — ONE, OR TWO?
 *
 * A Ripple editor gets one private admin room. Since 2026-09-06, creators get
 * support plus editing ONLY while their effective plan is Pro or Max. A live
 * effective-Max trial follows the existing trial access policy. A downgrade
 * removes the client editing room after a confirmed Lite decision.
 *
 * Historical editor-room ruling:
 * Owner, 2026-08-28, verbatim: *"why did it create a support one and editing
 * one, it shouldve just created the editing one"*.
 *
 * A creator's two rooms answer two different questions and both are needed: the
 * SUPPORT chat is theirs with the Ripple team (account, billing, payouts) and
 * the EDITING chat is theirs with their editor. A Ripple editor is STAFF — the
 * people on the other end of a support chat are their own colleagues — so a
 * second room adds nothing to talk about and everything to ignore. Their
 * editing channel is their one room with the admins, and it is where their
 * money notices land (`resolveUserMoneyChannel`, ./user-channel.ts).
 *
 * ⚠️ THE DONE-CONDITION IS DERIVED FROM THIS, NEVER RESTATED. See
 * {@link isProvisionComplete}: a hard-coded "both columns set" test can never
 * be true for an editor, which re-provisions every editor on every tick,
 * forever. Adding a kind here must not need an edit anywhere else.
 *
 * ⛔ NOTHING IS DELETED. An editor provisioned before this ruling keeps the
 * stray support channel they already have — this stops NEW ones being created.
 * Removing live channels is a hand operation the owner owns.
 */
export function channelPlanFor(isEditor: boolean, editingEligible: boolean = false, suppressSupport: boolean = false): readonly ProvisionChannelStep[] {
  const editing = { kind: "editing", field: "editingChannelId" } as const;
  return isEditor
    ? [editing]
    : [...(suppressSupport ? [] : [{ kind: "support", field: "supportChannelId" } as const]), ...(editingEligible ? [editing] : [])];
}

/**
 * Has this member got every channel their plan calls for?
 *
 * Derived from {@link channelPlanFor} on purpose — see the ⚠️ there. Exported
 * so the creator-facing gate and the tests read the SAME rule as the sweep.
 */
export function isProvisionComplete(
  row: Pick<ProvisionRow, "supportChannelId" | "editingChannelId">,
  isEditor: boolean,
  editingEligible: boolean = false,
  suppressSupport: boolean = false,
): boolean {
  return channelPlanFor(isEditor, editingEligible, suppressSupport).every((step) => Boolean(row[step.field]));
}

/**
 * ⛳ WHICH RECORDED CHANNEL IDS POINT AT A CHANNEL THAT NO LONGER EXISTS?
 *
 * The hole this closes: the owner deleted their two private channels in
 * Discord. The row still held both ids, so {@link isProvisionComplete} said
 * "already", nothing was created, and the person was permanently without
 * channels. Nothing in the tree noticed, and no future tick ever would.
 *
 * ═══ FREE: NO EXTRA DISCORD CALL ═══════════════════════════════════════════
 * `runDiscordMemberProvisioning` already fetches the guild's channel listing
 * ONCE per tick for capacity, and `capacity.channelIds` is that same response.
 * A per-member `GET /channels/{id}` would make the sweep O(members) against a
 * rate-limit bucket shared with the user-facing membership check — it was never
 * on the table for capacity and it is not on the table here.
 *
 * ═══ "DELETED" vs "INVISIBLE TO THE BOT" — THE WHOLE DANGER ════════════════
 * `GET /guilds/{id}/channels` returns only channels the BOT can see. On
 * 2026-08-29 `Ripple-Creator-support-2` returned 403 to this bot, so every
 * channel filed under it is absent from the listing while being perfectly
 * alive. Nulling those ids would delete good state and re-create a duplicate
 * channel for EVERY member in that category, all at once.
 *
 * So absence alone is never enough. A channel counts as gone only when the bot
 * can see every category it could be filed under — each configured category id
 * for that kind is ITSELF in the listing (categories are channels, so they
 * appear there too). A category the bot cannot see is a category missing from
 * the listing, which makes the whole question unanswerable and the answer "no".
 * And `capacity === null` (no listing at all this tick — outage, 401/403,
 * network) clears NOTHING, which is the same degradation the capacity path
 * already chose.
 *
 * ⛔ NEVER TOUCHES DISCORD. This is our database catching up to Discord, never
 * the reverse; the module's LEAVE POLICY (never delete a channel) is unchanged.
 */
function deadChannelSteps(
  config: DiscordProvisioningConfig,
  row: Pick<ProvisionRow, "supportChannelId" | "editingChannelId">,
  isEditor: boolean,
  capacity: DiscordChannelCapacity | null,
  editingEligible: boolean,
  suppressSupport: boolean,
): readonly ProvisionChannelStep[] {
  if (!capacity) return [];
  // Derived from `channelPlanFor` like `isProvisionComplete` is, so the
  // done-condition, the create-plan and the staleness check cannot disagree.
  return channelPlanFor(isEditor, editingEligible, suppressSupport).filter((step) => {
    const id = row[step.field];
    if (!id || capacity.channelIds.has(id)) return false;
    const categoryIds = resolveChannelCategoryIds(config, step.kind, isEditor);
    return (
      categoryIds.length > 0 && categoryIds.every((c) => capacity.channelIds.has(c))
    );
  });
}

/**
 * Page through the guild's member list. Discord paginates by the HIGHEST user
 * id seen (`after`), never by offset, so the cursor is the last id of the page.
 * A rate limit mid-listing returns what we have PLUS the failure — a partial
 * list is safe here because the reconciler is idempotent and the next tick
 * picks up the rest; the only thing a partial list must NOT do is look like a
 * complete one (see `fetchAllGuildMembers().complete`).
 */
export async function fetchAllGuildMembers(
  botToken: string,
  guildId: string,
): Promise<{ members: DiscordGuildMember[]; complete: boolean; failure?: DiscordFailure }> {
  const members: DiscordGuildMember[] = [];
  let after: string | undefined;

  for (let page = 0; page < MAX_MEMBER_PAGES; page++) {
    const res = await listGuildMembers(botToken, guildId, { limit: 1000, after });
    if (!res.ok) return { members, complete: false, failure: res.failure };
    if (res.value.length === 0) return { members, complete: true };

    members.push(...res.value);

    // Cursor = the numerically-largest id on this page. Discord returns them
    // ascending, but sorting defensively costs nothing and a wrong cursor is
    // an infinite loop.
    let maxId = after ?? "0";
    for (const m of res.value) {
      const id = m.user?.id;
      if (typeof id === "string" && id.length > 0) {
        if (id.length > maxId.length || (id.length === maxId.length && id > maxId)) maxId = id;
      }
    }
    if (maxId === after) return { members, complete: true }; // no progress — stop
    after = maxId;

    if (res.value.length < 1000) return { members, complete: true };
  }

  return { members, complete: false, failure: { kind: "unavailable", message: "member list exceeded the page cap" } };
}

/**
 * Every Ripple EDITOR who has linked a Discord account, as
 * `discordUserId -> Ripple userId`.
 *
 * ⚠️ ONE QUERY PER TICK, NOT ONE PER MEMBER. The sweep walks the whole guild —
 * up to 20k members — and asking "is this one an editor?" per member would be
 * 20k round trips every ten minutes to answer a question about a few dozen
 * people. Editors are a tiny set, so the small side is the one to load.
 *
 * An EDITOR is a `BrandTeamMember` whose role is in `EDITOR_STAFF_ROLES` — the
 * SAME definition `lib/editor/auth.ts` gates every editor surface on, imported
 * from the pure `lib/editor/session` (no next-auth, no server imports), so the
 * worker can use it and the two can never drift into two different ideas of
 * who an editor is.
 */
export async function loadRippleEditorsByDiscordId(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const rows = await prisma.brandTeamMember.findMany({
      where: {
        role: { in: [...EDITOR_STAFF_ROLES] },
        user: { discordUserId: { not: null } },
      },
      select: { user: { select: { id: true, discordUserId: true } } },
    });
    for (const row of rows) {
      const discordUserId = row.user?.discordUserId;
      if (typeof discordUserId === "string" && discordUserId.length > 0) {
        out.set(discordUserId, row.user.id);
      }
    }
  } catch {
    // Unknown staff identity must never revoke an editor role or make their
    // private staff room readable by the creator editing role. Retry the tick.
    throw new Error("Discord staff identity lookup failed; no role repair is safe.");
  }
  return out;
}

/**
 * Give one editor the Discord editor role.
 *
 * Owner, 2026-08-14: *"there should be an automation that assigns them an
 * editor role"*.
 *
/**
 * ⛳ WHAT ROLE SHOULD THIS MEMBER HAVE, AND WHAT DO THEY ACTUALLY HAVE?
 *
 * ═══ THIS RUNS FOR EVERY MEMBER ON EVERY TICK, DELIBERATELY ════════════════
 * Somebody becomes an editor LONG AFTER they join the Discord — that is the
 * normal case, not the edge one — so a role granted only at first provisioning
 * would never reach them, and a role revoked in Ripple would never be taken
 * back in Discord. The reconciler therefore considers everybody, every tick.
 *
 * ═══ READ BEFORE WRITE, USING A READ WE ALREADY PAID FOR ═══════════════════
 * "Idempotent at Discord" is the WRONG argument for calling anyway: a no-op
 * PUT returns 204 but still spends the rate-limit bucket that
 * `lib/discord/membership.ts` — the user-facing check — shares. One PUT per
 * member per tick is linear in guild size (1,000 members = 144,000 requests a
 * day to change nothing) and would degrade the membership check for real
 * people at the exact moment they are signing up.
 *
 * `listGuildMembers` already returns each member's `roles` array, so the
 * desired-vs-actual diff costs NOTHING extra: no per-member GET, no new
 * request. STEADY STATE IS ZERO WRITES, and that is the property to protect.
 *
 * ═══ AND IT IS THE REVOCATION PATH, FOR FREE ══════════════════════════════
 * The same diff revokes. A member holding a role the desired state says they
 * should not have gets it REMOVED: an editor who is revoked in Ripple loses
 * the editor role, and a member who becomes an editor loses the creator role,
 * on the next tick, without anything new having to notice the change.
 *
 * ⚠️ THE REVOKE PREDICATE IS DELIBERATELY NARROW. A role is removed ONLY when
 * Discord's own member listing PROVES the member holds it and our own database
 * says they should hold the other one. Absent/garbled `roles` is treated as
 * UNKNOWN and nothing is written (see below); a member who is not in the
 * listing at all is never reached by this function; and if the editors query
 * fails, the tick stops before any role repair. Unknown staff identity must
 * never turn into creator access or an editor-role revocation.
 *
 * ⚠️ NEVER FAILS A PROVISION. A missing role id means the owner has not created
 * the role yet; a 403 means the bot's own role sits below it in the hierarchy.
 * Both are operator problems, and neither is a reason to deny somebody the
 * support channel they came for.
 */
interface RoleReconcileResult {
  /** Writes actually issued (0, 1 or 2). Counts against the per-tick budget. */
  readonly writes: number;
  /** True when the member ended up holding their desired role. */
  readonly granted: boolean;
  /** Set when a write failed; a rate limit here must stop the tick. */
  readonly failure?: DiscordFailure;
}

export async function reconcileMemberRole(
  config: DiscordProvisioningConfig,
  member: DiscordGuildMember,
  discordUserId: string,
  isEditor: boolean,
  budget: number,
  /**
   * A seated editor who is ALSO a creator customer (`isCreatorCustomer`) keeps
   * the creator role beside the editor role (owner 2026-10-17). Ignored for a
   * non-editor, who always holds the creator role. The editor role stays the
   * seat's alone: it reads every creator's editing channel, so nothing else
   * may grant it, and a hand-added one on an unseated member is still removed.
   */
  alsoCreator: boolean = false,
): Promise<RoleReconcileResult> {
  const editorRole = discordEditorRoleId();
  const creatorRole = discordCreatorRoleId();
  const wantsCreator = !isEditor || alsoCreator;
  const desired = [isEditor ? editorRole : null, wantsCreator ? creatorRole : null]
    .filter((id): id is string => id !== null);
  const stale = [isEditor ? null : editorRole, wantsCreator ? null : creatorRole]
    .filter((id): id is string => id !== null && !desired.includes(id));

  // ⚠️ ABSENT `roles` IS NOT "HAS NO ROLES". Discord always sends the array on
  // a guild member, but a partial/garbled payload must not be read as "they
  // are missing everything" — that is the reading that would re-issue a write
  // for every member and bring the hammering straight back. Unknown ⇒ do
  // nothing, and let the next tick decide on a well-formed payload.
  const actual = member.roles;
  if (!Array.isArray(actual)) {
    return { writes: 0, granted: desired.length > 0 };
  }

  const toGrant = desired.filter((id) => !actual.includes(id));
  const toRevoke = stale.filter((id) => actual.includes(id));
  if (toGrant.length === 0 && toRevoke.length === 0) {
    // The overwhelmingly common case, and the whole point: no request at all.
    return { writes: 0, granted: desired.length > 0 };
  }
  if (budget <= 0) {
    // Out of per-tick budget. Not a failure and not an error — the next tick
    // picks this member up. Bounded work is the property; finishing in one
    // tick is not.
    return { writes: 0, granted: false };
  }

  let writes = 0;
  // True once every desired role is held. A revoke that fails or runs out of
  // budget leaves it as the listing said.
  let granted = desired.length > 0 && toGrant.length === 0;

  // REVOKE FIRST. If the budget runs out between the two, the safer half to
  // have completed is the one that removes access, not the one that adds it.
  // Each role is either desired or stale, never both, so this is still at most
  // one revoke plus one grant.
  for (const role of toRevoke) {
    if (writes >= budget) return { writes, granted };
    writes++;
    const res = await removeGuildMemberRole(config.botToken, config.guildId, discordUserId, role);
    if (!res.ok) {
      console.error(
        `[discord/provisioning] could not remove a stale role from ${discordUserId}: ` +
          `${res.failure.kind}. Check that the bot's own role is ABOVE it.`,
      );
      return { writes, granted, failure: res.failure };
    }
  }

  for (const role of toGrant) {
    if (writes >= budget) return { writes, granted };
    writes++;
    const res = await addGuildMemberRole(config.botToken, config.guildId, discordUserId, role);
    if (!res.ok) {
      const which = role === editorRole ? "editor" : "creator";
      console.error(
        `[discord/provisioning] could not grant the ${which} role to ${discordUserId}: ` +
          `${res.failure.kind}. Check DISCORD_${which.toUpperCase()}_ROLE_ID and that ` +
          "the bot's own role is ABOVE it in the guild's role list.",
      );
      return { writes, granted, failure: res.failure };
    }
  }

  return { writes, granted: desired.length > 0 };
}

/**
 * Ensure ONE member has both channels. Returns what happened. Never throws.
 *
 * `now` is injected so tests can assert timestamps without faking the clock.
 *
 * The historical `editors` argument is retained for callers. A fresh database
 * read under the shared identity lock governs every role and room decision.
 */
export function provisionMemberChannels(...args: Parameters<typeof provisionMemberChannelsLocked>): ReturnType<typeof provisionMemberChannelsLocked> {
  const id = args[1].user?.id;
  return id ? withDiscordIdentityLock(id, () => provisionMemberChannelsLocked(...args)) : provisionMemberChannelsLocked(...args);
}

async function provisionMemberChannelsLocked(
  config: DiscordProvisioningConfig,
  member: DiscordGuildMember,
  now: Date = new Date(),
  editors: ReadonlyMap<string, string> = new Map(),
  /**
   * Remaining ROLE writes this tick may spend on this member (see
   * MAX_ROLE_WRITES_PER_TICK). Defaults to 2 — enough for one revoke plus one
   * grant — so every existing caller and test keeps its old single-member
   * behaviour without having to know the budget exists.
   */
  roleBudget: number = 2,
  /**
   * The tick's live channel occupancy, from ONE `listGuildChannels` call (see
   * `lib/discord/capacity.ts`). Omitted/null = no listing this tick, and the
   * member is provisioned into the FIRST configured category exactly as before:
   * a read we could not make is not a reason to deny somebody their channels.
   *
   * MUTATED as channels are created, so the 40th create in a tick is measured
   * against the 39 before it and not against the snapshot.
   */
  capacity: DiscordChannelCapacity | null = null,
  editingEligibleDiscordIds?: ReadonlySet<string>,
  confirmedLiteDiscordIds?: ReadonlySet<string>,
): Promise<
  | { status: "created"; editorRoleGranted?: boolean; roleWrites?: number }
  | { status: "already"; editorRoleGranted?: boolean; roleWrites?: number; editingChannelRemoved?: boolean }
  | {
      status: "skipped";
      reason: string;
      /** Set when the ONLY thing missing is somewhere to put the channel. */
      capacityBlocked?: boolean;
      editorRoleGranted?: boolean;
      roleWrites?: number;
    }
  | { status: "failed"; failure: DiscordFailure; editorRoleGranted?: boolean; roleWrites?: number }
> {
  const discordUserId = member.user?.id;
  if (typeof discordUserId !== "string" || discordUserId.length === 0) {
    return { status: "skipped", reason: "member has no user id" };
  }

  // ── 0. BOTS ARE NOT PEOPLE. Every application in the guild is returned by
  //       the member list exactly like a human, so without this the sweep
  //       opened a private support channel AND a private editing channel for
  //       each one, and granted it the creator role.
  //
  //       Not a security problem (the channels are private and correctly
  //       scoped) but a CAPACITY one: Discord caps a category at 50 channels,
  //       and on 2026-08-24 that ceiling is what parked the last two members
  //       of the tick on `unavailable: [HTTP 400]` — one of them after its
  //       support channel had already been created. Two wasted slots per bot
  //       come straight out of the budget real creators need.
  //
  //       ⚠️ BEFORE THE UPSERT, deliberately. Skipping later would still mint
  //       a DiscordMemberProvision row per bot; skipping here means a bot
  //       leaves no trace at all. And `=== true` is the only safe read —
  //       Discord OMITS the flag on humans rather than sending `false`, so a
  //       truthiness test on a garbled payload must fall to "human", which is
  //       the direction that can only cost a channel, never deny one.
  if (member.user?.bot === true) {
    return { status: "skipped", reason: "member is a bot" };
  }

  // An application records editor intent before approval grants a staff seat.
  // Keep the applicant out of creator support rooms, while the seat remains
  // the only authority for the editor role and private staff room. Approved
  // profiles awaiting a seat are retried by the next sweep.
  const isEditor = (await loadRippleEditorsByDiscordId()).has(discordUserId);
  const applicant = isEditor ? null : await prisma.editorProfile.findFirst({
    where: {
      active: true,
      status: { in: ["PENDING", "APPROVED"] },
      user: { discordUserId },
    },
    select: { id: true },
  });
  const suppressSupport = Boolean(applicant);


  // ── 1. Atomic claim. The unique index on (guildId, discordUserId) is what
  //       makes this safe against a duplicate event or a second replica.
  const row = (await prisma.discordMemberProvision.upsert({
    where: { guildId_discordUserId: { guildId: config.guildId, discordUserId } },
    create: {
      guildId: config.guildId,
      discordUserId,
      firstSeenAt: now,
      lastSeenAt: now,
    },
    update: { lastSeenAt: now, leftAt: null },
    select: {
      id: true,
      discordUserId: true,
      supportChannelId: true,
      editingChannelId: true,
      provisionedAt: true,
      failedAttempts: true,
      lastError: true,
    },
  })) as ProvisionRow;

  // ── 1b. THE EDITOR ROLE. Owner 2026-08-14. Deliberately BEFORE the
  //        "already provisioned" exit below: an existing member who is
  //        promoted to editor next month must still get the role, and that
  //        member's channels already exist. See `grantEditorRole`.
  // An editor gets the EDITOR role; everybody else gets the CREATOR role
  // (owner-supplied id, 2026-08-14). The one exception is a seated editor who
  // is ALSO a creator customer (paying or on a live trial): they are on both
  // sides of the marketplace, so they hold both roles (owner 2026-10-17). An
  // editor APPLICANT holds no seat yet, so they keep the creator role and lose
  // a hand-added editor role until the owner approves them in Admin > Editors.
  //
  // ⚠️ RECONCILED, NOT GRANTED. It runs on EVERY tick including for members
  // whose channels already exist — somebody's first Ripple campaign happens
  // long after they join, and a role granted only at first provisioning would
  // never reach them — but it issues a write ONLY when Discord's own member
  // listing says the state differs. See `reconcileMemberRole`.
  // The caller's tick/OAuth snapshot is not authority for role or room access.
  const editingEligible = !isEditor &&
    (await loadEditingEligibleDiscordIds([discordUserId], now)).has(discordUserId);
  const alsoCreator = isEditor && isCreatorCustomer(
    await prisma.user.findUnique({ where: { discordUserId }, select: DISCORD_ACCESS_USER_SELECT }),
    now,
  );
  const roleResult = await reconcileMemberRole(
    config,
    member,
    discordUserId,
    isEditor,
    roleBudget,
    alsoCreator,
  );
  const editorRoleGranted = roleResult.granted;
  // ⚠️ ONLY A RATE LIMIT STOPS THE TICK. The distinction is load-bearing in
  // BOTH directions and it took a red test to get it right:
  //
  //   · A 429 is guild-wide and about the BUCKET, which is shared with the
  //     user-facing membership check. Swallowing it would mean the deadline is
  //     never set and the next tick hits the same limited bucket immediately.
  //     It must propagate.
  //   · Anything else — a 403 because the bot's role sits below the role it is
  //     managing, a deleted role, a network blip — is an OPERATOR problem, and
  //     it must NOT deny this member the channels they came for. A FAILED role
  //     write never costs anybody their channels.
  //
  // So: back off on 429, log and carry on otherwise.
  if (roleResult.failure?.kind === "rate_limited") {
    return {
      status: "failed",
      failure: roleResult.failure,
      editorRoleGranted,
      roleWrites: roleResult.writes,
    };
  }

  // ── 2. Already done? Nothing to do — this is the rejoin / duplicate path.
  //
  // ⚠️ "DONE" IS NOT THE SAME SHAPE FOR BOTH AUDIENCES, AND IT MOVED WITH THE
  // PLAN BELOW (owner, 2026-08-28: *"why did it create a support one and
  // editing one, it shouldve just created the editing one"*). A Ripple editor
  // is provisioned with ONE channel, so a `supportChannelId && editingChannelId`
  // test would NEVER be true for them: every editor would fall through to the
  // plan on every ten-minute tick forever, spending provisioning budget and
  // re-running the role reconcile to change nothing. The done-condition has to
  // be read against the same plan that decides what gets created — see
  // `channelPlanFor`.
  // ── 1c. HAS A RECORDED CHANNEL BEEN DELETED IN DISCORD? Clear the column so
  //        the plan below re-creates it. Done BEFORE the "already" exit on
  //        purpose: that exit is exactly where a deleted channel used to make
  //        the member permanently unprovisionable. See `deadChannelSteps` for
  //        how a DELETED channel is told apart from one the bot merely cannot
  //        see — and why no listing means no change.
  //
  // ⚠️ WRITTEN TO THE DATABASE, not just ignored in memory. `resolveUserMoneyChannel`,
  // ./support-link.ts and /paid's `resolveEditorFromChannel` all read these
  // columns, and a column pointing at a dead channel is a lie to every one of
  // them. Clearing one also un-completes the row, so `provisionedAt` is nulled
  // rather than left claiming a completion that is no longer true.
  const missing = deadChannelSteps(config, row, isEditor, capacity, editingEligible, suppressSupport);
  const dead: ProvisionChannelStep[] = [];
  for (const step of missing) {
    const current = await fetchChannel(config.botToken, row[step.field]!);
    // A stale listing or 403 is never evidence that a conversation vanished.
    if (!current.ok && current.failure.kind === "not_found") dead.push(step);
  }
  if (dead.length > 0) {
    const cleared: Record<string, null> = { provisionedAt: null };
    for (const step of dead) {
      cleared[step.field] = null;
      row[step.field] = null;
    }
    row.provisionedAt = null;
    await prisma.discordMemberProvision.update({ where: { id: row.id }, data: cleared });
  }

  // Only the client room is removable. Staff rooms and support never enter this path.
  // Recheck a Lite decision under a User lock; an eligibility lookup failure is
  // never evidence for deleting a conversation.
  let editingChannelRemoved = false;
  if (!isEditor && !editingEligible && row.editingChannelId &&
      (confirmedLiteDiscordIds ?? await loadConfirmedLiteDiscordIds([discordUserId])).has(discordUserId)) {
    const removed = await removeConfirmedLiteEditingChannel(config, discordUserId, row.id, row.editingChannelId);
    if (!removed.ok) return { status: "failed", failure: removed.failure, editorRoleGranted, roleWrites: roleResult.writes };
    if (removed.value) { row.editingChannelId = null; editingChannelRemoved = true; }
  }

  if (!isEditor && editingEligible && row.editingChannelId) {
    const ensured = await ensureEligibleEditingRole(config, discordUserId, row.editingChannelId);
    if (!ensured.ok) return { status: "failed", failure: ensured.failure, editorRoleGranted, roleWrites: roleResult.writes };
  }

  // Existing staff-room names came from the old shared editing- prefix.
  // Preserve history and ACLs; a valid manual editor- name remains untouched.
  if (isEditor && row.editingChannelId) {
    const room = await fetchChannel(config.botToken, row.editingChannelId);
    if (room.ok) {
      const categories = resolveChannelCategoryIds(config, "editing", true);
      const patch = roomPurposePatch(room.value, {guildId:config.guildId,discordUserId,kind:"editing",isEditor:true,categoryIds:categories,availableCategoryId:pickCategoryWithRoom(categories, capacity)});
      if (patch) {
        const repaired = await updateChannelPurpose(config.botToken, row.editingChannelId, patch);
        if (!repaired.ok) return {status:"failed",failure:repaired.failure,editorRoleGranted,roleWrites:roleResult.writes};
      }
    }
  }

  // An applicant with no creator editing entitlement is owed no room. Keep
  // the presence row (including rejoin updates), but do not mark a zero-room
  // row provisioned: overwrite repair rotates completed rows and must spend
  // its slots on actual channels. Existing room IDs and timestamps stay put.
  if (channelPlanFor(isEditor, editingEligible, suppressSupport).length === 0) {
    return { status: "already", editorRoleGranted, roleWrites: roleResult.writes, ...(editingChannelRemoved ? { editingChannelRemoved: true } : {}) };
  }

  if (isProvisionComplete(row, isEditor, editingEligible, suppressSupport)) {
    if (!row.provisionedAt) {
      await prisma.discordMemberProvision.update({
        where: { id: row.id },
        data: { provisionedAt: now, failedAttempts: 0, lastError: null },
      });
    }
    return { status: "already", editorRoleGranted, roleWrites: roleResult.writes, ...(editingChannelRemoved ? { editingChannelRemoved: true } : {}) };
  }

  // See `isGuildWideFailureKind`: a row parked on a 401/403 is un-parked the
  // moment we look at it, so fixing the bot's guild permissions is all the
  // operator has to do.
  if (isProvisionParked(row)) {
    return {
      status: "skipped",
      reason: `parked after ${row.failedAttempts} failed attempts`,
      editorRoleGranted,
      roleWrites: roleResult.writes,
    };
  }

  // ── 2b. EVERY CHANNEL NEEDS A CATEGORY, AND THE TWO ARE NOT THE SAME ONE.
  //
  // Owner, 2026-08-15: a creator's support chat and their editor chat live in
  // DIFFERENT categories. `resolveChannelCategoryIds` is the only thing that
  // decides which, precisely so no caller has to choose between three
  // similarly-named ids ("Ripple-Creator", "Editor-chats", "Editors") — see
  // that function's docblock for the trap.
  //
  // ⚠️ REFUSE BOTH OR CREATE BOTH, NEVER HALF A PAIR. `buildChannelCreatePayload`
  // OMITS `parent_id` when the category is absent — it does not send null — so
  // Discord accepts it and the channel is created successfully at the TOP
  // LEVEL of the guild. Nothing errors, the sweep reports success, and the row
  // is stamped `provisionedAt`, so the honest "we could not open your channels"
  // state never fires. Hundreds of loose channels, discovered only when the
  // guild's channel list becomes unusable, and undone only by hand.
  //
  // Half a pair is WORSE than none: the creator sees one channel and assumes
  // that is all they get, so the missing one is never reported. So this checks
  // BOTH categories up front and provisions neither until both are set.
  //
  // ⚠️ NOT A FAILURE. `failedAttempts` is untouched — nothing was attempted and
  // nothing is wrong with this member. The moment the id is set the next tick
  // provisions them normally, and nothing tells the
  // creator a channel is coming that is not.
  //
  // ⚠️ ONLY THE KINDS STILL MISSING ARE CHECKED. A row with `supportChannelId`
  // set and `editingChannelId` null is HALF PROVISIONED — a real production
  // state, created when the support channel succeeded and the editing one hit
  // the category ceiling — and it needs exactly one more channel. Judging it on
  // both categories would let an unrelated support-side problem hold its
  // missing channel hostage forever. "Refuse both or create both" still holds
  // for a fresh row, where both kinds are missing and both are checked.
  const needed = channelPlanFor(isEditor, editingEligible, suppressSupport).filter((step) => !row[step.field]);

  const missingCategory = needed.find(
    (step) => resolveChannelCategoryIds(config, step.kind, isEditor).length === 0,
  );
  if (missingCategory) {
    return {
      status: "skipped",
      reason:
        `no category configured for the ${missingCategory.kind} channel — set ` +
        `${categoryEnvVarFor(missingCategory.kind, isEditor)} ` +
        "(refusing to create a loose channel at the guild root)",
      editorRoleGranted,
      roleWrites: roleResult.writes,
    };
  }

  // ── 2c. IS THERE ANYWHERE TO PUT IT? Overflow categories buy 50 slots each;
  //        the GUILD's own 500 cap they do not move at all. Both are refused
  //        HERE, in a sentence naming the variable to set, rather than being
  //        discovered as an opaque `[HTTP 400] Invalid Form Body` after one of
  //        the pair has already been created.
  //
  // ⚠️ NOT A FAILURE, exactly like the missing-category branch above:
  // `failedAttempts` is untouched, because nothing is wrong with this member.
  // The tick that first has room provisions them, and nothing has to un-park.
  if (capacity && guildRoom(capacity) < needed.length) {
    return {
      status: "skipped",
      capacityBlocked: true,
      reason:
        `the SERVER is at Discord's ${DISCORD_GUILD_CHANNEL_CAP}-channel ceiling ` +
        `(${capacity.guildTotal} used, ${guildRoom(capacity)} free, ${needed.length} needed). ` +
        "Adding an overflow category does NOT raise this — delete channels the " +
        "server no longer needs, or split into a second guild",
      editorRoleGranted,
      roleWrites: roleResult.writes,
    };
  }

  const targets = new Map<ProvisionedChannelKind, string>();
  for (const step of needed) {
    const ids = resolveChannelCategoryIds(config, step.kind, isEditor);
    const target = pickCategoryWithRoom(ids, capacity);
    if (target === null) {
      const rooms = capacity
        ? ids.map((id) => `${id} (${describeCategoryRoom(capacity, id)})`).join(", ")
        : ids.join(", ");
      return {
        status: "skipped",
        capacityBlocked: true,
        reason:
          `every category for the ${step.kind} channel is at Discord's 50-channel ` +
          `limit: ${rooms}. Create another category in Discord and set ` +
          `${nextOverflowCategoryEnvVar(step.kind, isEditor)} to its id`,
        editorRoleGranted,
        roleWrites: roleResult.writes,
      };
    }
    targets.set(step.kind, target);
  }

  const displayName = memberDisplayName(member);

  // ── 3. Create only what is MISSING, persisting each id the instant it exists.
  for (const step of needed) {
    const created = await createOwnedChannel(
      config, discordUserId, row.id, step.field, isEditor,
      buildChannelCreatePayload({
        kind: step.kind,
        guildId: config.guildId,
        discordUserId,
        displayName,
        staffRoleIds: config.staffRoleIds,
        // Owner, 2026-08-24: the EDITOR role reads every CREATOR's editing
        // channel. Scoped inside `staffRoleIdsForKind` — the support channel
        // (account, billing, payouts) is untouched, and so is a Ripple
        // editor's OWN editing channel, which is their room with the admins.
        editorRoleId: discordEditorRoleId(),
        isRippleEditor: isEditor,
        // PER KIND, not per member: a creator's support chat and their editor
        // chat go to DIFFERENT categories. Guaranteed non-null by the 2b guard
        // above, which refuses the whole member unless BOTH are configured.
        //
        // The PRIVACY of a channel still comes from its permission overwrites
        // (`buildPrivateChannelOverwrites`), never from where it is filed —
        // the category decides findability, not who can read it.
        categoryId: targets.get(step.kind) ?? null,
        botUserId: config.botUserId,
      }),
    );

    if (!created.ok) {
      await recordFailure(row.id, created.failure);
      // ⚠️ `roleWrites` IS REPORTED HERE TOO, AND IT IS NOT BOOKKEEPING. The
      // caller spends ONE tick-wide MAX_ROLE_WRITES_PER_TICK budget across the
      // whole listing (`roleWrites += result.roleWrites ?? 0`), so an exit that
      // omits it books this member's role writes as ZERO. On a guild where
      // every create fails `unavailable` — a category at the 50-channel
      // ceiling, a 5xx, a network throw, all folded into that one kind — the
      // tick does NOT break (only rate_limited/unauthorized/forbidden do) and
      // walks every member with a budget that never moves. That is the exact
      // hammering `reconcileMemberRole`'s "steady state is zero writes" and
      // lib/discord/membership.ts's shared bucket exist to prevent.
      return {
        status: "failed",
        failure: created.failure,
        editorRoleGranted,
        roleWrites: roleResult.writes,
      };
    }

    if (!created.value) return { status: "skipped", reason: "Discord room eligibility changed; retrying fresh", editorRoleGranted, roleWrites: roleResult.writes };

    // Book the slot BEFORE the next iteration reads it, so a tick that creates
    // 40 channels does not measure all 40 against the count from before the
    // first one and walk into the ceiling it just made room around.
    const usedCategory = targets.get(step.kind);
    if (capacity && usedCategory) reserveChannelSlot(capacity, usedCategory);

    row[step.field] = created.value.id;


    // Best-effort welcome. A failure here must NOT undo a real channel or
    // count as a provisioning failure — the channel exists and is correct.
    if (!created.value.adopted) await postChannelMessage(
      config.botToken,
      created.value.id,
      buildWelcomeMessage(step.kind, discordUserId),
      [discordUserId],
    );
  }

  await prisma.discordMemberProvision.update({
    where: { id: row.id },
    data: { provisionedAt: now, failedAttempts: 0, lastError: null },
  });

  // Opportunistically attach the Ripple account, if this Discord user linked
  // one. Best-effort: an unlinked member still keeps their channels.
  await attachRippleUser(row.id, discordUserId);

  return { status: "created", editorRoleGranted, roleWrites: roleResult.writes };
}

/** Bump the failure counter and record WHY, without leaking anything sensitive. */
async function recordFailure(rowId: string, failure: DiscordFailure): Promise<void> {
  try {
    await prisma.discordMemberProvision.update({
      where: { id: rowId },
      data: {
        // Recorded either way — the operator needs to see WHY. Counted only
        // when it is this member's own problem; see `isGuildWideFailureKind`.
        ...(isGuildWideFailureKind(failure.kind)
          ? {}
          : { failedAttempts: { increment: 1 } }),
        // ⚠️ THE STATUS IS PART OF THE RECORD, NOT DECORATION. `unavailable`
        // is three different problems wearing one name (see
        // `isGuildWideFailureKind`), and without the HTTP status nobody can
        // tell a transient 502 from a definite 400 "you have hit a limit"
        // without calling Discord — which is exactly the position two parked
        // production rows left us in on 2026-08-24. The status goes AFTER the
        // colon so `failureKindOf` still reads the kind unchanged.
        lastError: formatLastError(failure),
      },
    });
  } catch {
    // A bookkeeping write failing must not mask the real failure.
  }
}

/** Link the provision row to a Ripple account when one claims this Discord id. */
async function attachRippleUser(rowId: string, discordUserId: string): Promise<void> {
  try {
    const user = await prisma.user.findUnique({
      where: { discordUserId },
      select: { id: true },
    });
    if (!user) return;
    await prisma.discordMemberProvision.update({
      where: { id: rowId },
      data: { userId: user.id },
    });
  } catch {
    // Purely informational linkage — never fail a provision over it.
  }
}

/**
 * ⛔ THE REVOCATION PATH FOR PERMISSION OVERWRITES.
 *
 * ═══ THE HOLE THIS CLOSES ══════════════════════════════════════════════════
 * A role in DISCORD_COMMUNITY_STAFF_ROLE_IDS gets a read overwrite on EVERY
 * creator's private support and editing channel at CREATE time. Nothing ever
 * removed it. So taking a role out of that list changed what NEW channels look
 * like and left every existing channel exactly as it was: a permanent,
 * invisible read grant on hundreds of private rooms, held by people the owner
 * believed he had just removed. Same for a role that is deleted, renamed, or
 * handed to someone new.
 *
 * That is the widest grant this product makes and it had no revoker at all,
 * which is the more serious half of the Codex review.
 *
 * ═══ WHY A ROTATING REPAIR RATHER THAN A DIFF ══════════════════════════════
 * Detecting drift would mean GET /channels/{id} for every channel every tick —
 * 2 reads per member, i.e. exactly the hammering just removed. Instead this
 * REPLACES the overwrites on a small, fixed number of channels per tick with
 * the desired set from the same pure builder the create path uses. No read, no
 * diff, and the cost is CONSTANT rather than proportional to guild size.
 *
 * `updatedAt` is the rotation cursor and it is free: repairing a row touches
 * it, so `orderBy: updatedAt asc` naturally cycles through every row without a
 * new column. At 5 channels/tick and 6 ticks/hour a 500-channel guild fully
 * converges in about 8 hours, and every channel is re-asserted at least daily
 * whether or not anyone noticed it had drifted.
 *
 * ═══ IT IS DESTRUCTIVE IN THE OTHER DIRECTION, AND THAT IS ARGUED ══════════
 * A PATCH replaces rather than merges, so a mistyped
 * DISCORD_COMMUNITY_STAFF_ROLE_IDS will actively STRIP staff access instead of
 * merely failing to add it, and support requests would land in rooms nobody
 * watches. Shipped anyway, because:
 *   · the alternative is a permanent unrevocable grant, which is worse and
 *     cannot be noticed at all, while missing staff access is loud (staff stop
 *     seeing messages) and is fixed by correcting one env var;
 *   · `getDiscordProvisioningConfig` already refuses to run on an EMPTY or
 *     unparseable list, so the whole-list-typo case never reaches here;
 *   · `parseSnowflakeList` drops non-snowflake junk rather than passing it on,
 *     so a malformed entry cannot become a real overwrite for a wrong role.
 * The remaining risk is a VALID-but-wrong snowflake, which no amount of code
 * can distinguish from an intended one.
 *
 * ⚠️ IT DOES NOT TOUCH THE CHANNEL OR ITS HISTORY. Only the overwrites are
 * replaced. The LEAVE POLICY in the module docblock is unchanged: channels are
 * never deleted and a departure still stamps `leftAt` and nothing else.
 */
export const MAX_OVERWRITE_REPAIRS_PER_TICK = 5;

/**
 * ⛔ THE ROTATION CURSOR MUST NOT BE `updatedAt`. The obvious choice
 * (`orderBy: { updatedAt: "asc" }`)
 * is BROKEN here, because
 * `provisionMemberChannels` upserts EVERY present member before this repair
 * step ever runs, bumping every row's `updatedAt` on every tick. The
 * ordering therefore collapsed to whatever tiebreak the DB uses among
 * simultaneous timestamps (stable — member-listing/snowflake order), so
 * `take: 5` returned the SAME 5 rows forever: not a rotation, a permanent
 * partial repair. Removing a staff role left ~295 of 300 creators with
 * permanent read access to private channels while `overwriteRepairs: 5`
 * reported a healthy-looking sweep.
 *
 * The fix: rotate over a STABLE ordering (`id asc` — a cuid, never touched
 * by the member upsert) using a window computed purely from the CLOCK. No
 * per-row write can ever re-pin it, because nothing about the window depends
 * on any row's own state.
 *
 * `REPAIR_ROTATION_TICK_MS` matches the provisioning cron's own cadence
 * (worker/index.ts registers this sweep on a ten-minute cron), so a fresh
 * window opens on every tick.
 */
export const REPAIR_ROTATION_TICK_MS = 10 * 60 * 1000;

export async function repairChannelOverwrites(
  config: DiscordProvisioningConfig,
  limit: number = MAX_OVERWRITE_REPAIRS_PER_TICK,
  now: Date = new Date(),
  /**
   * Historical caller argument retained for compatibility. Never authority:
   * staff identity is re-read under the identity lock before each repair.
   */
  rippleEditorsByDiscordId?: ReadonlyMap<string, string>,
): Promise<{ repaired: number; failure?: DiscordFailure }> {
  if (limit <= 0) return { repaired: 0 };

  const where = { guildId: config.guildId, provisionedAt: { not: null } };
  const select = {
    id: true,
    discordUserId: true,
    supportChannelId: true,
    editingChannelId: true,
  } as const;
  let rows: Array<{ id: string; discordUserId: string; supportChannelId: string | null; editingChannelId: string | null }>;
  try {
    const total = await prisma.discordMemberProvision.count({ where });
    if (total === 0) return { repaired: 0 };

    const tick = Math.floor(now.getTime() / REPAIR_ROTATION_TICK_MS);
    const skip = (tick * limit) % total;

    rows = (await prisma.discordMemberProvision.findMany({
      where,
      orderBy: { id: "asc" },
      skip,
      take: limit,
      select,
    })) as typeof rows;

    // The window can run past the end of the stable ordering — wrap around
    // to the front rather than under-filling the tick.
    if (rows.length < limit) {
      const wrapped = (await prisma.discordMemberProvision.findMany({
        where,
        orderBy: { id: "asc" },
        take: limit - rows.length,
        select,
      })) as typeof rows;
      const already = new Set(rows.map((r) => r.id));
      rows = [...rows, ...wrapped.filter((r) => !already.has(r.id))];
    }
  } catch {
    // A bookkeeping read failing must not fail the sweep.
    return { repaired: 0 };
  }

  // Read ONCE per tick, not per channel: it is env, and a value that changed
  // mid-loop would repair half the rotation window against a different rule.
  const editorRoleId = discordEditorRoleId();

  // ⚠️ THE REPAIR NEEDS TO KNOW WHO IS A RIPPLE EDITOR, because a creator's
  // editing channel and an editor's own editing channel are the SAME `kind`
  // and get DIFFERENT overwrites — see `staffRoleIdsForKind`. Repairing
  // without this would re-assert the over-broad grant on every tick forever.
  //
  // Reload staff identity under each member lock. A failed lookup stops repair
  // instead of treating a private staff room as a creator room.
  let repaired = 0;
  for (const snapshot of rows) {
    const result = await withDiscordIdentityLock(snapshot.discordUserId, async () => {
      // A cached channel id or staff map must not retarget a permission repair.
      const row = await prisma.discordMemberProvision.findUnique({
        where: {id:snapshot.id},
        select: {guildId:true,discordUserId:true,supportChannelId:true,editingChannelId:true},
      });
      if (!row || row.guildId !== config.guildId || row.discordUserId !== snapshot.discordUserId) return {repaired:0};
      const isRippleEditor = (await loadRippleEditorsByDiscordId()).has(row.discordUserId);
      let count = 0;
      for (const [kind, channelId] of [["support",row.supportChannelId],["editing",row.editingChannelId]] as const) {
        if (!channelId) continue;
        const desired = buildPrivateChannelOverwrites({
          guildId:config.guildId,discordUserId:row.discordUserId,
          staffRoleIds:staffRoleIdsForKind(kind,config.staffRoleIds,editorRoleId,isRippleEditor),botUserId:config.botUserId,
        });
        const response = await replaceChannelOverwrites(config.botToken,channelId,desired);
        if (!response.ok) return {repaired:count,failure:response.failure};
        count++;
      }
      return {repaired:count};
    });
    repaired += result.repaired;
    if (result.failure) return {repaired,failure:result.failure};
  }

  return { repaired };
}

/**
 * Mark rows whose member is no longer in the guild. See the LEAVE POLICY in
 * the module docblock: this stamps `leftAt` and touches NOTHING in Discord.
 *
 * Only runs on a COMPLETE member listing. On a partial list (a rate limit
 * mid-pagination) every unlisted member would look like a departure, and we
 * would stamp `leftAt` on people who never left.
 */
export async function markDepartedMembers(
  guildId: string,
  presentDiscordUserIds: readonly string[],
  now: Date = new Date(),
): Promise<number> {
  const present = new Set(presentDiscordUserIds);
  const rows = await prisma.discordMemberProvision.findMany({
    where: { guildId, leftAt: null },
    select: { id: true, discordUserId: true },
  });
  const departed = rows.filter((r) => !present.has(r.discordUserId)).map((r) => r.id);
  if (departed.length === 0) return 0;

  const res = await prisma.discordMemberProvision.updateMany({
    where: { id: { in: departed } },
    data: { leftAt: now },
  });
  return res.count;
}

/**
 * One reconciliation pass: list the guild, provision anyone missing a pair,
 * and stamp anyone who left. This is the whole feature; the worker cron is
 * just a clock attached to it.
 *
 * Returns a summary instead of throwing so the caller can log it. Fail-closed
 * on config: unset env => a no-op with a reason, never a partial run.
 */
export async function runDiscordMemberProvisioning(
  now: Date = new Date(),
): Promise<ProvisionSummary> {
  const config = getDiscordProvisioningConfig();
  // One line, once per tick, and it never throws: surface a staff-read role
  // that also has a narrower job (e.g. the EDITOR role) instead of letting the
  // widest grant this product makes become permanent by default. See
  // `overlappingDiscordStaffRoles`.
  warnOnWideDiscordStaffGrant();
  if (!config.configured) {
    return { ...EMPTY_SUMMARY, stoppedReason: `not configured: ${config.missing.join(", ")}` };
  }

  // A previous tick (possibly on a different replica) already got rate
  // limited and persisted a deadline — honour it rather than re-hitting
  // Discord before the interval it actually asked for has elapsed.
  const deadline = await getRetryDeadline(RATE_LIMIT_DEADLINE_NAME);
  if (deadline > now.getTime()) {
    return {
      ...EMPTY_SUMMARY,
      stoppedReason: `waiting out a Discord rate limit until ${new Date(deadline).toISOString()}`,
    };
  }

  const listing = await fetchAllGuildMembers(config.value.botToken, config.value.guildId);
  // ⛳ A RATE LIMIT ENDS THE TICK — IT DOES NOT MERELY GET RECORDED. The
  // tempting shape is "persist the deadline, then carry on with the members we
  // did get". That is wrong: a PARTIAL listing (page 1 returns 1000 members,
  // page 2 takes the 429) would persist "Discord told us to back off until T"
  // and then immediately make up to `MAX_PROVISIONS_PER_TICK` channel-create
  // calls against the very token that was told to stop. The per-member loop
  // below breaks correctly ON a 429, but nothing would stop it STARTING under
  // one. Partial members are not worth violating the interval; the next tick
  // resumes from here.
  if (listing.failure?.kind === "rate_limited") {
    await setRetryDeadline(
      RATE_LIMIT_DEADLINE_NAME,
      now.getTime() + listing.failure.retryAfterMs,
    );
    return {
      ...EMPTY_SUMMARY,
      stoppedReason: `rate limited by Discord while listing members (retry after ~${Math.ceil(
        listing.failure.retryAfterMs / 1000,
      )}s${listing.failure.global ? ", global — whole token paused" : ""})`,
    };
  }
  if (listing.members.length === 0 && !listing.complete) {
    return {
      ...EMPTY_SUMMARY,
      stoppedReason: `member listing failed: ${listing.failure?.kind ?? "unknown"}`,
    };
  }

  // ── ONE channel listing for the whole tick — see lib/discord/capacity.ts.
  //     This is the only new Discord request the ceiling fix adds, and it is
  //     O(1) per tick rather than O(members) precisely because the sweep's
  //     bucket is shared with the user-facing membership check.
  //
  // ⚠️ A FAILED LISTING DEGRADES, IT DOES NOT STOP THE TICK — except on a 429,
  // which must propagate exactly like every other rate limit here. Without a
  // listing `capacity` is null and every member is filed into the FIRST
  // configured category, which is precisely today's behaviour: honest, and
  // never a reason to deny somebody a channel over a read we could not make.
  let capacity: DiscordChannelCapacity | null = null;
  const channelListing = await listGuildChannels(config.value.botToken, config.value.guildId);
  if (channelListing.ok) {
    capacity = buildChannelCapacity(channelListing.value);
  } else if (channelListing.failure.kind === "rate_limited") {
    await setRetryDeadline(
      RATE_LIMIT_DEADLINE_NAME,
      now.getTime() + channelListing.failure.retryAfterMs,
    );
    return {
      ...EMPTY_SUMMARY,
      seen: listing.members.length,
      stoppedReason: `rate limited by Discord while listing channels (retry after ~${Math.ceil(
        channelListing.failure.retryAfterMs / 1000,
      )}s)`,
    };
  } else {
    console.warn(
      `[discord/provisioning] could not read the guild's channel list (${channelListing.failure.kind}); ` +
        "provisioning this tick without capacity checks.",
    );
  }

  // ── FREE TIER / EXPIRED TRIAL LOSE ACCESS (owner, 2026-10-11). Only on a
  //    COMPLETE listing, and BEFORE provisioning, so a member about to be
  //    removed is never given a room or the creator role first. Their existing
  //    channels stay (LEAVE POLICY); a paid rejoin reuses them.
  const noPass: FreeTierRevocationPass = { removed: 0, attempts: 0, withheld: new Set<string>() };
  const revokeMode = discordFreeTierRevokeMode();
  const revocation: FreeTierRevocationPass = revokeMode !== "off" && listing.complete
    ? await revokeFreeTierMembers(config.value, listing.members, now, revokeMode)
    : noPass;
  // ── UNLINKED AFTER THE LINK DEADLINE (owner, 2026-10-12). Same rules, run
  //    second on what is left of the shared budget; never after a 429. A
  //    dry-run free-tier pass removes nobody, so its attempts are not charged
  //    to the budget a real pass gets.
  const unlinkedMode = discordUnlinkedRevokeMode();
  const freeTierSpent = revokeMode === "enforce" ? revocation.attempts : 0;
  const unlinked: FreeTierRevocationPass = unlinkedMode !== "off" && listing.complete && !revocation.rateLimited
    ? await revokeUnlinkedMembers(config.value, listing.members, now, unlinkedMode,
      Math.max(0, MAX_REVOCATIONS_PER_TICK - freeTierSpent))
    : noPass;
  const withheld = new Set([...revocation.withheld, ...unlinked.withheld]);
  const removalRateLimit = revocation.rateLimited ?? unlinked.rateLimited;
  let stoppedReason: string | undefined;
  if (removalRateLimit) {
    await setRetryDeadline(RATE_LIMIT_DEADLINE_NAME, now.getTime() + removalRateLimit.retryAfterMs);
    stoppedReason = `rate limited by Discord while removing ${revocation.rateLimited ? "free-tier" : "unlinked"} members (retry after ~${Math.ceil(
      removalRateLimit.retryAfterMs / 1000,
    )}s${removalRateLimit.global ? ", global — whole token paused" : ""})`;
  }

  // ONE query for the whole tick — see loadRippleEditorsByDiscordId.
  const editors = await loadRippleEditorsByDiscordId();
  const editingEligibleDiscordIds = await loadEditingEligibleDiscordIds(
    listing.members.flatMap((member) => member.user?.id && !member.user.bot ? [member.user.id] : []),
    now,
  );

  const confirmedLiteDiscordIds = await loadConfirmedLiteDiscordIds(
    listing.members.flatMap((member) => member.user?.id && !member.user.bot ? [member.user.id] : []),
  );

  let capacityBlocked = 0;
  let capacityReason: string | undefined;
  let provisioned = 0;
  let channelRemovals = 0;
  let alreadyProvisioned = 0;
  let failed = 0;
  let editorRolesGranted = 0;
  let roleWrites = 0;

  // A rate limit in the removal pass ends the tick: no member is provisioned.
  for (const member of stoppedReason ? [] : listing.members) {
    if (provisioned + channelRemovals >= MAX_PROVISIONS_PER_TICK) {
      stoppedReason = `hit the per-tick cap of ${MAX_PROVISIONS_PER_TICK}`;
      break;
    }
    if (withheld.has(member.user?.id ?? "")) continue;

    // ⚠️ THE ROLE BUDGET IS SEPARATE FROM THE CHANNEL CAP, AND THAT SEPARATION
    // IS LOAD-BEARING. The channel cap above only bites when `provisioned`
    // increments, which never happens on a guild that is already provisioned —
    // so it bounds nothing for role writes. Role writes get their own budget,
    // spent across the whole tick rather than per member.
    const result = await provisionMemberChannels(
      config.value,
      member,
      now,
      editors,
      Math.max(0, MAX_ROLE_WRITES_PER_TICK - roleWrites),
      capacity,
      editingEligibleDiscordIds,
      confirmedLiteDiscordIds,
    );
    roleWrites += result.roleWrites ?? 0;
    if (result.editorRoleGranted) editorRolesGranted++;
    if (result.status === "created") provisioned++;
    else if (result.status === "already") {
      alreadyProvisioned++;
      if (result.editingChannelRemoved) channelRemovals++;
    }
    else if (result.status === "skipped" && result.capacityBlocked) {
      capacityBlocked++;
      // The FIRST one, kept verbatim: it already names the exact env var to
      // set. Every later member hits the same wall for the same reason, so
      // repeating it would only make the alert longer.
      capacityReason ??= result.reason;
    }
    else if (result.status === "failed") {
      failed++;
      // A rate limit is guild-wide, not per-member: continuing would just burn
      // through the remaining members collecting 429s. Stop the tick; the next
      // one resumes exactly where this left off.
      if (result.failure.kind === "rate_limited") {
        await setRetryDeadline(RATE_LIMIT_DEADLINE_NAME, now.getTime() + result.failure.retryAfterMs);
        stoppedReason = `rate limited by Discord (retry after ~${Math.ceil(
          result.failure.retryAfterMs / 1000,
        )}s${result.failure.global ? ", global — whole token paused" : ""})`;
        break;
      }
      // Likewise a bad token / missing intent is not going to fix itself
      // member-by-member.
      if (result.failure.kind === "unauthorized" || result.failure.kind === "forbidden") {
        stoppedReason = `bot is misconfigured (${result.failure.kind})`;
        break;
      }
    }
  }

  // ── Overwrite repair. Bounded, rotating, and skipped entirely when the
  //    tick already hit a rate limit — the whole point is not to spend the
  //    bucket the user-facing membership check shares.
  let overwriteRepairs = 0;
  if (!stoppedReason) {
    const repair = await repairChannelOverwrites(
      config.value,
      MAX_OVERWRITE_REPAIRS_PER_TICK,
      now,
      // Reuse the set the member loop already loaded — one query per tick.
      editors,
    );
    overwriteRepairs = repair.repaired;
    if (repair.failure?.kind === "rate_limited") {
      await setRetryDeadline(
        RATE_LIMIT_DEADLINE_NAME,
        now.getTime() + repair.failure.retryAfterMs,
      );
      stoppedReason = `rate limited by Discord while repairing overwrites (retry after ~${Math.ceil(
        repair.failure.retryAfterMs / 1000,
      )}s)`;
    }
  }

  // Departure marking requires a COMPLETE listing — see markDepartedMembers.
  let departed = 0;
  if (listing.complete) {
    const presentIds = listing.members
      .map((m) => m.user?.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    departed = await markDepartedMembers(config.value.guildId, presentIds, now);
  }

  // ⛳ THE CEILING MUST NEVER AGAIN BE DISCOVERED FROM A HALF-PROVISIONED
  //    MEMBER. A tick where nothing FAILED but N members had nowhere to go is
  //    not a clean tick, and `stoppedReason` is what the worker alerts on.
  if (!stoppedReason && capacityBlocked > 0) {
    stoppedReason =
      `${capacityBlocked} member(s) have nowhere to put a channel — ${capacityReason}`;
  }

  // And the warning BEFORE the wall, once per tick, from a count we already have.
  if (capacity && guildRoom(capacity) <= DISCORD_GUILD_WARN_ROOM) {
    console.warn(
      `[discord/provisioning] this server holds ${capacity.guildTotal} of Discord's ` +
        `${DISCORD_GUILD_CHANNEL_CAP} channels — only ${guildRoom(capacity)} left. ` +
        "Overflow categories do NOT raise this ceiling.",
    );
  }

  return {
    seen: listing.members.length,
    provisioned,
    alreadyProvisioned,
    failed,
    departed,
    editorRolesGranted,
    roleWrites,
    overwriteRepairs,
    capacityBlocked,
    membersRemoved: revocation.removed,
    unlinkedRemoved: unlinked.removed,
    ...(revocation.authBlocked ?? unlinked.authBlocked
      ? {
        freeTierRevokeBlocked: (revocation.authBlocked ?? unlinked.authBlocked)!,
        freeTierRevokeBlockedCount: (revocation.authBlockedCount ?? 0) + (unlinked.authBlockedCount ?? 0),
      }
      : {}),
    ...(capacity ? { channelsUsed: capacity.guildTotal } : {}),
    ...(stoppedReason ? { stoppedReason } : {}),
  };
}
