/**
 * lib/discord/community-config.ts — FAIL-CLOSED CONFIG FOR THE RIPPLE GUILD.
 *
 * Two owner features need to know things about "our" Discord server that the
 * repo has never recorded anywhere:
 *   - which guild is ours (to ask "is this user a member?"), and
 *   - which roles count as staff (so an auto-provisioned private channel is
 *     visible to the member AND to the people who answer them).
 *
 * ═══ NOTHING HERE IS SET IN ANY ENVIRONMENT TODAY, AND THAT IS EXPECTED ════
 * `.env.example` documents DISCORD_BOT_TOKEN / DISCORD_APP_ID /
 * DISCORD_PUBLIC_KEY / DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET and nothing
 * about a guild. So on every deployment as it stands — local, preview,
 * production — `getDiscordCommunityConfig()` returns `configured: false`, the
 * auto-editing gate refuses (fail CLOSED), and the provisioning sweep is a
 * no-op that logs why. It never guesses a guild id and never half-runs.
 *
 * This mirrors `lib/sheets/handoff-config.ts` deliberately: a whole feature
 * gated on config that is absent, reporting exactly WHICH names are missing,
 * with absent/empty/whitespace all treated identically (a whitespace-only
 * secret is the shape a half-finished deployment actually produces).
 *
 * PRISMA-FREE / FETCH-FREE / next-FREE: this module reads process.env and
 * nothing else, so both the Next app and the Railway worker can import it.
 */

/** Env var names for the MEMBERSHIP check, in the order a failure reports them. */
export const DISCORD_MEMBERSHIP_ENV_VARS = [
  "DISCORD_BOT_TOKEN",
  "DISCORD_COMMUNITY_GUILD_ID",
] as const;

/**
 * Env var names for CHANNEL PROVISIONING. A superset of the membership vars
 * plus the staff roles.
 *
 * DISCORD_COMMUNITY_STAFF_ROLE_IDS is REQUIRED, not optional, and that is the
 * whole safety argument for this feature: a "private" channel with no staff
 * overwrite is a room the creator sits in alone, where a support request is
 * never seen. Refusing to provision is strictly better than silently creating
 * hundreds of channels nobody staffs.
 */
export const DISCORD_PROVISIONING_ENV_VARS = [
  "DISCORD_BOT_TOKEN",
  "DISCORD_COMMUNITY_GUILD_ID",
  "DISCORD_COMMUNITY_STAFF_ROLE_IDS",
] as const;

/**
 * Public invite FALLBACK. `components/layout/JoinDiscordCard.tsx` imports this
 * exact constant (it is a client component and cannot read process.env), so the
 * gate's "join first" message and the sidebar card cannot drift apart, and an
 * operator can override it with DISCORD_COMMUNITY_INVITE_URL when the invite is
 * rotated without a redeploy.
 *
 * ⚠️ A LITERAL IN THE CODE IS THE WORST PLACE FOR THIS VALUE, AND 2026-08-15
 * PROVED IT. The previous default, `https://discord.gg/KCC4QztBh`, was DEAD —
 * Discord answered its public invite endpoint with code 50270 "Invite is
 * expired". DISCORD_COMMUNITY_INVITE_URL was unset in development AND absent
 * from production, so every environment fell back to this constant, and joining
 * Discord is MANDATORY onboarding for every creator
 * (`lib/creator/onboarding-roadmap-shared.ts`). Every new creator was sent to a
 * dead link and could not finish onboarding. Nothing in the product noticed,
 * because nothing ever asked Discord whether the link still worked.
 *
 * Two things came out of that and BOTH must survive:
 *   1. this value is a fallback of last resort — set DISCORD_COMMUNITY_INVITE_URL
 *      so the link can be rotated without a deploy; and
 *   2. `lib/discord/health.ts` now RESOLVES this link against Discord's public
 *      invite endpoint on every health run, so a dead (or wrong-server) invite
 *      is a red row instead of a silent onboarding outage.
 *
 * The current value was minted by the owner with Expire after: Never and Max
 * uses: No limit, and verified live on 2026-08-15: it resolves to "RippleUGC",
 * guild id 1521288715736055808, with `expires_at: null`.
 */
// ⚠️ THIS CONSTANT HAS NOW ROTTED TWICE. It is a FALLBACK, never the source of
// truth — set `DISCORD_COMMUNITY_INVITE_URL` in the environment instead, which
// rotates without a deploy.
//   · `KCC4QztBh` died first (Discord code 50270, "Invite is expired").
//   · `yPn8EYmjAu` was revoked by the owner on 2026-08-16.
// Both are pinned as dead in `__tests__/health.test.ts` so neither can come
// back. When this one dies, add it there too rather than only swapping it here.
// Verified live 2026-08-16: guild `RippleUGC` (1521288715736055808), never expires.
export const DEFAULT_DISCORD_COMMUNITY_INVITE_URL = "https://discord.gg/WvJnGbxJ6p";

export interface DiscordMembershipConfig {
  readonly botToken: string;
  readonly guildId: string;
}

export interface DiscordProvisioningConfig extends DiscordMembershipConfig {
  /** Role ids that get read/write access to EVERY provisioned channel. */
  readonly staffRoleIds: readonly string[];
  /**
   * ⚠️ THREE SIMILARLY-NAMED CATEGORIES EXIST IN THE OWNER'S GUILD. Read this
   * before touching any of them; filing a customer's room among staff rooms is
   * a privacy incident, not a cosmetic mistake.
   *
   *   creatorSupportCategoryId     DISCORD_COMMUNITY_MEMBER_CATEGORY_ID
   *                                "Ripple-Creator" (1538082222425251910)
   *                                A CREATOR's private SUPPORT channel.
   *
   *   creatorEditorChatCategoryId  DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID
   *                                "Editor-chats" (1538103069068501122)
   *                                A CREATOR's private EDITING channel — the
   *                                room where THAT CREATOR talks about their
   *                                edits. Still the creator's room.
   *
   *   discordEditorCategoryId()    DISCORD_EDITOR_CATEGORY_ID
   *                                "Editors" (1537693667828047902)
   *                                A RIPPLE EDITOR's OWN two channels. STAFF
   *                                rooms. Nothing a creator owns goes here.
   *
   * The middle one is the trap: "Editor-chats" and "Editors" sound
   * interchangeable and are not. A creator's editing channel belongs to the
   * CUSTOMER; an editor's channels belong to STAFF.
   */
  readonly creatorSupportCategoryId: string | null;
  /** See {@link DiscordProvisioningConfig.creatorSupportCategoryId}. */
  readonly creatorEditorChatCategoryId: string | null;
  /**
   * The bot's own user id. For a bot account this equals the application id,
   * so DISCORD_APP_ID (or DISCORD_CLIENT_ID) is the right source. Used to
   * grant the bot an explicit overwrite on the channels it creates, so it can
   * still post the welcome message if its guild-wide role is ever narrowed.
   * Null = no explicit bot overwrite (it still sees the channel via
   * MANAGE_CHANNELS at the guild level).
   */
  readonly botUserId: string | null;
}

export type DiscordConfigLookup<T> =
  | { readonly configured: true; readonly value: T }
  | { readonly configured: false; readonly missing: readonly string[] };

/** Absent, empty and whitespace-only are all "not configured". */
function readTrimmed(name: string): string | null {
  const raw = process.env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Parse a comma-separated id list. Whitespace-tolerant, de-duplicated, order
 * preserved, and NON-NUMERIC tokens are dropped — a Discord snowflake is
 * decimal digits only, and a stray `@Staff` or `<@&123>` pasted from the
 * client would otherwise become a permission overwrite for a role id that
 * does not exist (Discord 400s the whole channel create, so one typo would
 * take the feature down for everyone).
 */
export function parseSnowflakeList(raw: string | null | undefined): string[] {
  if (typeof raw !== "string") return [];
  const out: string[] = [];
  for (const token of raw.split(",")) {
    const t = token.trim();
    if (!isSnowflake(t)) continue;
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

/**
 * A Discord snowflake is a 64-bit id rendered as decimal digits. Discord's
 * oldest ids are 17 digits and new ones are 19-20; we accept 15-21 so this
 * never becomes the reason a valid id is rejected, while still refusing
 * mentions, names and empty strings.
 */
export function isSnowflake(value: unknown): value is string {
  return typeof value === "string" && /^\d{15,21}$/.test(value);
}

/** Names (fixed order) of membership env vars missing or blank right now. */
export function missingDiscordMembershipEnvVars(): string[] {
  return DISCORD_MEMBERSHIP_ENV_VARS.filter((n) => readTrimmed(n) === null);
}

/**
 * Resolve the membership configuration, or report exactly what is missing.
 * Never throws, never guesses. A guild id that is not a snowflake counts as
 * MISSING rather than being passed to Discord as a path segment.
 */
export function getDiscordMembershipConfig(): DiscordConfigLookup<DiscordMembershipConfig> {
  const missing = missingDiscordMembershipEnvVars();
  const guildId = readTrimmed("DISCORD_COMMUNITY_GUILD_ID");
  if (guildId !== null && !isSnowflake(guildId) && !missing.includes("DISCORD_COMMUNITY_GUILD_ID")) {
    missing.push("DISCORD_COMMUNITY_GUILD_ID");
  }
  if (missing.length > 0) return { configured: false, missing };
  return {
    configured: true,
    value: {
      botToken: readTrimmed("DISCORD_BOT_TOKEN") ?? "",
      guildId: guildId ?? "",
    },
  };
}

/**
 * Resolve the provisioning configuration, or report exactly what is missing.
 * A staff-role list that parses to ZERO usable ids counts as missing — see the
 * argument on DISCORD_PROVISIONING_ENV_VARS.
 */
export function getDiscordProvisioningConfig(): DiscordConfigLookup<DiscordProvisioningConfig> {
  const membership = getDiscordMembershipConfig();
  const staffRoleIds = parseSnowflakeList(readTrimmed("DISCORD_COMMUNITY_STAFF_ROLE_IDS"));

  const missing = membership.configured ? [] : [...membership.missing];
  if (staffRoleIds.length === 0) missing.push("DISCORD_COMMUNITY_STAFF_ROLE_IDS");
  if (missing.length > 0) return { configured: false, missing };

  const creatorSupportCategoryId = readTrimmed("DISCORD_COMMUNITY_MEMBER_CATEGORY_ID");
  const creatorEditorChatCategoryId = readTrimmed("DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID");
  const botUserId = readTrimmed("DISCORD_APP_ID") ?? readTrimmed("DISCORD_CLIENT_ID");

  return {
    configured: true,
    value: {
      // Safe: `missing` is empty, so membership.configured is true.
      botToken: membership.configured ? membership.value.botToken : "",
      guildId: membership.configured ? membership.value.guildId : "",
      staffRoleIds,
      creatorSupportCategoryId: isSnowflake(creatorSupportCategoryId)
        ? creatorSupportCategoryId
        : null,
      creatorEditorChatCategoryId: isSnowflake(creatorEditorChatCategoryId)
        ? creatorEditorChatCategoryId
        : null,
      botUserId: isSnowflake(botUserId) ? botUserId : null,
    },
  };
}

/** The invite link shown to a creator who has to join before auto-editing. */
export function discordCommunityInviteUrl(): string {
  return readTrimmed("DISCORD_COMMUNITY_INVITE_URL") ?? DEFAULT_DISCORD_COMMUNITY_INVITE_URL;
}

/**
 * ─── The EDITOR half (owner 2026-08-14) ────────────────────────────────────
 *
 * Owner, verbatim: *"there should be an automation that assigns them an editor
 * role and creates a private chat under the editor category"*.
 *
 * BOTH are ids only an operator knows, so BOTH are config and NEITHER has a
 * default. Absent = that half of the automation is skipped and says so; it
 * never guesses a snowflake, because a wrong role id is a permission grant to
 * the wrong people and a wrong category id files private channels somewhere
 * the wrong people can read.
 *
 * They are deliberately NOT in DISCORD_PROVISIONING_ENV_VARS: the member
 * support/editing channels must keep working on a deployment that has not set
 * up an editor role yet. This is an ADDITIVE upgrade to the sweep, not a new
 * precondition for it.
 */
export function discordEditorRoleId(): string | null {
  const raw = readTrimmed("DISCORD_EDITOR_ROLE_ID");
  return isSnowflake(raw) ? raw : null;
}

/** Category (channel type 4) that editor channels are filed under. */
export function discordEditorCategoryId(): string | null {
  const raw = readTrimmed("DISCORD_EDITOR_CATEGORY_ID");
  return isSnowflake(raw) ? raw : null;
}

/**
 * The role granted to a CREATOR on successful provisioning, mirroring
 * {@link discordEditorRoleId}. Owner-supplied 2026-08-14.
 *
 * ⚠️ THIS IS A LABEL, NOT AN ACCESS CONTROL, AND THE DISTINCTION MATTERS.
 * A creator's private channels are private because of their PERMISSION
 * OVERWRITES (`buildPrivateChannelOverwrites`), never because of a role. This
 * role exists so the owner can @mention creators, gate community channels and
 * see at a glance who is a customer. Nothing in this repo reads it back, and
 * nothing should start: if a future feature needs "is this person a creator",
 * the answer is in our own database, not in a mutable Discord role anybody with
 * Manage Roles can hand out.
 *
 * OPTIONAL and fail-soft, exactly like the editor role: unset means the grant
 * is skipped and says so, and a failed grant NEVER fails a provision.
 */
export function discordCreatorRoleId(): string | null {
  const raw = readTrimmed("DISCORD_CREATOR_ROLE_ID");
  return isSnowflake(raw) ? raw : null;
}

/**
 * ⚠️ WHICH ROLES WITH A NARROWER JOB ALSO HOLD BLANKET READ ON EVERY PRIVATE
 * CHANNEL? Returns the overlapping ids, or an empty array.
 *
 * `DISCORD_COMMUNITY_STAFF_ROLE_IDS` grants a permanent read overwrite on EVERY
 * creator's private support and editing channel, forever, for everyone holding
 * that role. It is the widest grant this product makes.
 *
 * The owner's supplied configuration (2026-08-14) puts the EDITOR role in that
 * list. That is a legitimate choice — editors work with creators, and somebody
 * has to answer the editing channel — but it is not an obvious one, and it is
 * the kind of thing that gets set once and never revisited. So it is DETECTED
 * and REPORTED rather than silently accepted or silently stripped: stripping it
 * would override an explicit operator decision, and staying quiet is how a wide
 * grant becomes permanent by default.
 *
 * Pure and side-effect free so it can be asserted directly; the logging caller
 * is `warnOnWideDiscordStaffGrant`.
 */
export function overlappingDiscordStaffRoles(): string[] {
  const staff = parseSnowflakeList(readTrimmed("DISCORD_COMMUNITY_STAFF_ROLE_IDS"));
  if (staff.length === 0) return [];
  const narrower = [discordEditorRoleId(), discordCreatorRoleId()].filter(
    (id): id is string => id !== null,
  );
  return narrower.filter((id) => staff.includes(id));
}

/**
 * Log the overlap once, at the point the provisioning config is first resolved.
 *
 * A one-line warning is cheap and would have surfaced this before it became
 * permanent. It NEVER throws and never blocks provisioning — the operator's
 * choice stands; this only makes sure it was a choice.
 */
export function warnOnWideDiscordStaffGrant(): void {
  const overlap = overlappingDiscordStaffRoles();
  if (overlap.length === 0) return;
  const editorRoleId = discordEditorRoleId();
  const creatorRoleId = discordCreatorRoleId();
  const named = overlap.map((id) =>
    id === editorRoleId ? `${id} (the EDITOR role)` : id === creatorRoleId ? `${id} (the CREATOR role)` : id,
  );
  console.warn(
    "[discord/config] DISCORD_COMMUNITY_STAFF_ROLE_IDS includes a role that also " +
      `has a narrower job: ${named.join(", ")}. Everyone holding it gets a permanent ` +
      "read overwrite on EVERY creator's private support and editing channel. If that " +
      "is intended, nothing to do. If not, remove it from " +
      "DISCORD_COMMUNITY_STAFF_ROLE_IDS (existing channels keep the overwrite and must " +
      "be corrected in Discord).",
  );
}

/**
 * ⛳ WHERE DOES THIS CHANNEL GO? The single answer, so no caller has to pick
 * between three similarly-named ids.
 *
 * Owner, 2026-08-15: *"when the creator onboards onto the discord they shuold
 * get thier private support chat and their editor chat"* — with the editor
 * chat in its own category, not alongside the support chat.
 *
 *   RIPPLE EDITOR (staff)  both channels → "Editors"
 *   CREATOR, support       → "Ripple-Creator"
 *   CREATOR, editing       → "Editor-chats"
 *
 * Returns null when the category this member+kind needs is unset. The caller
 * MUST refuse to provision rather than letting the channel fall to the guild
 * root — see `buildChannelCreatePayload`, which omits `parent_id` entirely
 * when the category is absent, so a missing id fails SILENTLY and successfully.
 *
 * PURE: it reads env through the accessors and nothing else, so every one of
 * the six combinations is asserted directly in a unit test.
 */
export function resolveChannelCategoryId(
  config: Pick<
    DiscordProvisioningConfig,
    "creatorSupportCategoryId" | "creatorEditorChatCategoryId"
  >,
  kind: "support" | "editing",
  isRippleEditor: boolean,
): string | null {
  // A Ripple editor's OWN pair stays together in the staff category. Their
  // "editing" channel is where THEY receive work, not a customer's room.
  if (isRippleEditor) return discordEditorCategoryId();
  return kind === "support"
    ? config.creatorSupportCategoryId
    : config.creatorEditorChatCategoryId;
}

/** The env var name behind {@link resolveChannelCategoryId}, for error copy
 *  an operator can act on without reading the source. */
export function categoryEnvVarFor(
  kind: "support" | "editing",
  isRippleEditor: boolean,
): string {
  if (isRippleEditor) return "DISCORD_EDITOR_CATEGORY_ID";
  return kind === "support"
    ? "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID"
    : "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID";
}

/**
 * ─── The OWNER-ONLY alert channel (owner 2026-08-14) ───────────────────────
 *
 * Owner, verbatim: *"when the editor hits the request button it should ping me
 * in the discord, their paypal email, and how much I owe them"*.
 *
 * ⚠️ THIS CHANNEL RECEIVES AN EDITOR'S REAL PAYPAL ADDRESS. That is PII, and
 * the destination is therefore an EXPLICIT operator decision with NO default
 * and NO fallback. There is no "well, post it in the community channel" path:
 * unset means the ping is skipped and the omission is reported, because the
 * only thing worse than the owner missing a Discord ping is several hundred
 * editors reading each other's payout addresses. The owner still gets the
 * email (`lib/editor/withdrawal-notify.ts`) either way.
 *
 * ⛔ NOTHING IN THIS REPO CAN VERIFY A DISCORD CHANNEL'S PERMISSIONS OFFLINE.
 * What CAN be verified is that the operator has not pointed it at a channel
 * this product itself creates for members — see
 * `lib/discord/owner-alert.ts`'s `assertNotAMemberVisibleChannel`.
 */
export function discordOwnerAlertChannelId(): string | null {
  const raw = readTrimmed("DISCORD_OWNER_ALERT_CHANNEL_ID");
  return isSnowflake(raw) ? raw : null;
}

/**
 * The owner's own Discord user id, so the ping is an actual @mention rather
 * than a message he has to notice. OPTIONAL: without it the message still
 * lands in the owner-only channel, it just does not light up his client.
 */
export function discordOwnerUserId(): string | null {
  const raw = readTrimmed("DISCORD_OWNER_USER_ID");
  return isSnowflake(raw) ? raw : null;
}

/**
 * ─── The PER-USER identity link (a THIRD config set) ───────────────────────
 *
 * The two sets above answer "can the bot look a member up?" and "can it
 * provision a channel?". Neither answers "can a creator START the link flow?",
 * which needs an entirely different pair: the OAuth app credentials
 * (app/api/oauth/discord/link) and NEXTAUTH_SECRET (to sign the state).
 *
 * The settings card asks this BEFORE it offers a Connect button — an
 * unconfigured deployment must say so in place, not send the creator to a
 * route that answers with a 503 JSON blob they cannot read.
 *
 * DISCORD_CLIENT_ID is listed (not DISCORD_APP_ID) because that is the name in
 * `.env.example`; DISCORD_APP_ID is accepted as an alias exactly as the link
 * route accepts it. NOTE the deliberate ASYMMETRY with the guild id: a client
 * id is NOT validated as a snowflake here, because the link route does not
 * validate it either and inventing a stricter rule in one of two places is how
 * a deployment ends up "configured" for one caller and not the other.
 */
export const DISCORD_LINK_ENV_VARS = ["DISCORD_CLIENT_ID", "NEXTAUTH_SECRET"] as const;

/** The OAuth client id for the per-user link, or null. Accepts the alias. */
export function discordLinkClientId(): string | null {
  return readTrimmed("DISCORD_CLIENT_ID") ?? readTrimmed("DISCORD_APP_ID");
}

/** Names (fixed order) of link env vars missing or blank right now. */
export function missingDiscordLinkEnvVars(): string[] {
  const missing: string[] = [];
  if (discordLinkClientId() === null) missing.push("DISCORD_CLIENT_ID");
  if (readTrimmed("NEXTAUTH_SECRET") === null) missing.push("NEXTAUTH_SECRET");
  return missing;
}

/** True when a creator can actually be sent into the Discord consent screen. */
export function isDiscordLinkConfigured(): boolean {
  return missingDiscordLinkEnvVars().length === 0;
}
