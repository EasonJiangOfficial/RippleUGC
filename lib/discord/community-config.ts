/**
 * lib/discord/community-config.ts — FAIL-CLOSED CONFIG FOR THE RIPPLE GUILD.
 *
 * Two things need to know about "our" own Discord server, and the repo has
 * never recorded either:
 *   - which guild is ours (to ask "is this user a member?"), and
 *   - which roles count as staff (so an auto-provisioned private channel is
 *     visible to the member AND to the people who answer them).
 *
 * ═══ NOTHING HERE IS SET IN ANY ENVIRONMENT TODAY, AND THAT IS EXPECTED ════
 * `.env.example` documents DISCORD_BOT_TOKEN / DISCORD_APP_ID /
 * DISCORD_PUBLIC_KEY / DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET and nothing
 * about a guild. So on every deployment as it stands, `getDiscordMembershipConfig()`
 * returns `configured: false`, the membership check fails CLOSED, and the
 * provisioning sweep is a no-op that says exactly which names are missing. It
 * never guesses a guild id and never half-runs.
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
   *                                A CREATOR's private SUPPORT channel.
   *
   *   creatorEditorChatCategoryId  DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID
   *                                A CREATOR's private EDITING channel — the
   *                                room where THAT CREATOR talks about their
   *                                edits. Still the creator's room.
   *
   *   discordEditorCategoryId()    DISCORD_EDITOR_CATEGORY_ID
   *                                A RIPPLE EDITOR's OWN two channels. STAFF
   *                                rooms. Nothing a creator owns goes here.
   *
   * The middle one is the trap: an "editor chat" category and an "editors"
   * category sound interchangeable and are not. A creator's editing channel
   * belongs to the CUSTOMER; an editor's channels belong to STAFF.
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
 * Production and preview must have Discord config if they are going to run
 * this feature at all. Local, test, and Vercel `development` may not — a
 * laptop without Discord credentials is the normal shape, not an outage.
 *
 * This is what decides whether "not configured" is worth an OPS ALERT or is
 * just an environment that never opted in. VERCEL_ENV wins when set (a
 * `next start` preview is still NODE_ENV=production while VERCEL_ENV=preview).
 * Railway workers have no VERCEL_ENV, so NODE_ENV=production is the prod-like
 * signal there — and the worker is the only caller that alerts.
 */
export function isProdLikeDiscordRuntime(): boolean {
  const vercel = readTrimmed("VERCEL_ENV");
  if (vercel === "production" || vercel === "preview") return true;
  if (vercel === "development") return false;
  return readTrimmed("NODE_ENV") === "production";
}

/**
 * Parse a comma-separated id list. Whitespace-tolerant, de-duplicated, order
 * preserved, and NON-SNOWFLAKE tokens are dropped — a Discord snowflake is
 * decimal digits only, and a stray `@Staff` or `<@&123>` pasted from the
 * client would otherwise become a permission overwrite for a role id that does
 * not exist (Discord 400s the whole channel create, so one typo would take the
 * feature down for everyone).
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
  if (
    guildId !== null &&
    !isSnowflake(guildId) &&
    !missing.includes("DISCORD_COMMUNITY_GUILD_ID")
  ) {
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

/**
 * ─── The two ROLES ─────────────────────────────────────────────────────────
 *
 * Both are ids only an operator knows, so BOTH are config and NEITHER has a
 * default. Absent = that half of the automation is skipped and says so; it
 * never guesses a snowflake, because a wrong role id is a permission grant to
 * the wrong people.
 *
 * They are deliberately NOT in DISCORD_PROVISIONING_ENV_VARS: the support and
 * editing channels must keep working on a deployment that has not created a
 * role yet. This is an ADDITIVE upgrade to the sweep, not a new precondition.
 */
export function discordEditorRoleId(): string | null {
  const raw = readTrimmed("DISCORD_EDITOR_ROLE_ID");
  return isSnowflake(raw) ? raw : null;
}

/**
 * The role granted to a CREATOR, mirroring {@link discordEditorRoleId}.
 *
 * ⚠️ THIS IS A LABEL, NOT AN ACCESS CONTROL, AND THE DISTINCTION MATTERS.
 * A creator's private channels are private because of their PERMISSION
 * OVERWRITES (`buildPrivateChannelOverwrites`), never because of a role. This
 * role exists so the owner can @mention creators and see at a glance who is a
 * customer. Nothing in this repo reads it back, and nothing should start: if a
 * future feature needs "is this person a creator", the answer is in our own
 * database, not in a mutable Discord role anybody with Manage Roles can hand
 * out.
 */
export function discordCreatorRoleId(): string | null {
  const raw = readTrimmed("DISCORD_CREATOR_ROLE_ID");
  return isSnowflake(raw) ? raw : null;
}

/**
 * Kill switch for removing free-tier / expired-trial members from the guild.
 * DISCORD_FREE_TIER_REVOKE: "off" = no removals, "dry-run" = log who would be
 * removed and change nothing. Anything else, or unset, = enforce. Case is
 * ignored so "OFF" typed in a hurry still turns it off.
 */
export type DiscordFreeTierRevokeMode = "enforce" | "dry-run" | "off";
function revokeMode(name: string): DiscordFreeTierRevokeMode {
  const raw = readTrimmed(name)?.toLowerCase();
  return raw === "off" || raw === "dry-run" ? raw : "enforce";
}
export function discordFreeTierRevokeMode(): DiscordFreeTierRevokeMode {
  return revokeMode("DISCORD_FREE_TIER_REVOKE");
}

/**
 * Kill switch for removing UNLINKED members after the link deadline
 * (lib/discord/unlinked-deadline.ts). DISCORD_UNLINKED_REVOKE reads exactly
 * like DISCORD_FREE_TIER_REVOKE, and the two are independent.
 */
export function discordUnlinkedRevokeMode(): DiscordFreeTierRevokeMode {
  return revokeMode("DISCORD_UNLINKED_REVOKE");
}

/** Category (channel type 4) that a RIPPLE EDITOR's own channels are filed under. */
export function discordEditorCategoryId(): string | null {
  const raw = readTrimmed("DISCORD_EDITOR_CATEGORY_ID");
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
 * Putting the EDITOR role in that list is a legitimate choice — editors work
 * with creators, and somebody has to answer the editing channel — but it is not
 * an obvious one, and it is the kind of thing that gets set once and never
 * revisited. So it is DETECTED and REPORTED rather than silently accepted or
 * silently stripped: stripping it would override an explicit operator decision,
 * and staying quiet is how a wide grant becomes permanent by default.
 *
 * Pure and side-effect free so it can be asserted directly; the logging caller
 * is {@link warnOnWideDiscordStaffGrant}.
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
 * NEVER throws and never blocks provisioning — the operator's choice stands;
 * this only makes sure it was a choice.
 */
export function warnOnWideDiscordStaffGrant(): void {
  const overlap = overlappingDiscordStaffRoles();
  if (overlap.length === 0) return;
  const editorRoleId = discordEditorRoleId();
  const creatorRoleId = discordCreatorRoleId();
  const named = overlap.map((id) =>
    id === editorRoleId
      ? `${id} (the EDITOR role)`
      : id === creatorRoleId
        ? `${id} (the CREATOR role)`
        : id,
  );
  console.warn(
    "[discord/config] DISCORD_COMMUNITY_STAFF_ROLE_IDS includes a role that also " +
      `has a narrower job: ${named.join(", ")}. Everyone holding it gets a permanent ` +
      "read overwrite on EVERY creator's private support and editing channel. If that " +
      "is intended, nothing to do. If not, remove it from " +
      "DISCORD_COMMUNITY_STAFF_ROLE_IDS (existing channels are corrected by the " +
      "overwrite repair on a later tick).",
  );
}

/**
 * ⛳ WHERE DOES THIS CHANNEL GO? The single answer, so no caller has to pick
 * between three similarly-named ids.
 *
 *   RIPPLE EDITOR (staff)  both channels -> DISCORD_EDITOR_CATEGORY_ID
 *   CREATOR, support       -> DISCORD_COMMUNITY_MEMBER_CATEGORY_ID
 *   CREATOR, editing       -> DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID
 *
 * Returns null when the category this member+kind needs is unset. The caller
 * MUST refuse to provision rather than letting the channel fall to the guild
 * root — see `buildChannelCreatePayload`, which omits `parent_id` entirely
 * when the category is absent, so a missing id would otherwise fail SILENTLY
 * and successfully.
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
  return resolveChannelCategoryIds(config, kind, isRippleEditor)[0] ?? null;
}

/**
 * ⛳ OVERFLOW: THE SAME ANSWER, AS AN ORDERED LIST.
 *
 * Discord caps a category at 50 channels, and this product files TWO channels
 * per member across two categories — so the support category fills on the 50th
 * creator and every member after that gets `[HTTP 400] Invalid Form Body`. That
 * is not a future risk: on 2026-08-23 five real members were stranded exactly
 * this way, one of them with its support channel already created. The owner's
 * fix is more categories, and the operator must be able to add one by setting
 * an env var, with no deploy.
 *
 * So each of the three roles reads as a CHAIN: the base name, then
 * `<base>_2`, `<base>_3`, … up to {@link MAX_OVERFLOW_CATEGORIES}. A new channel
 * goes in the first one with room (`pickCategoryWithRoom` in
 * `lib/discord/capacity.ts`); the chain here decides only the ORDER.
 *
 * ⚠️ THE PROPERTY FROM {@link resolveChannelCategoryId}'s DOCBLOCK IS
 * UNCHANGED: this is still the ONE place that decides which of three
 * similarly-named ids a channel belongs to, and no caller picks. Overflow
 * widens each answer from one id to a list; it never lets a support channel
 * reach an editor category.
 *
 * A GAP IS NOT A STOP. `_3` set with `_2` unset yields `[base, _3]` rather than
 * `[base]`: silently ignoring a configured category because of an unrelated
 * numbering gap is how a member gets refused next to 50 empty slots.
 *
 * Unset overflow vars => a one-element list => today's behaviour exactly.
 */
export const MAX_OVERFLOW_CATEGORIES = 9;

export function resolveChannelCategoryIds(
  config: Pick<
    DiscordProvisioningConfig,
    "creatorSupportCategoryId" | "creatorEditorChatCategoryId"
  >,
  kind: "support" | "editing",
  isRippleEditor: boolean,
): string[] {
  // A Ripple editor's OWN pair stays together in the staff category. Their
  // "editing" channel is where THEY receive work, not a customer's room.
  const primary = isRippleEditor
    ? discordEditorCategoryId()
    : kind === "support"
      ? config.creatorSupportCategoryId
      : config.creatorEditorChatCategoryId;

  const out: string[] = [];
  if (primary !== null) out.push(primary);
  for (const name of overflowCategoryEnvVars(categoryEnvVarFor(kind, isRippleEditor))) {
    const id = readTrimmed(name);
    if (isSnowflake(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** `X_2 … X_10`, in order — the overflow names for one base env var. */
export function overflowCategoryEnvVars(baseEnvVar: string): string[] {
  const names: string[] = [];
  for (let n = 2; n <= MAX_OVERFLOW_CATEGORIES + 1; n++) names.push(`${baseEnvVar}_${n}`);
  return names;
}

/** The BASE env var name behind {@link resolveChannelCategoryId}, for error
 *  copy an operator can act on without reading the source. */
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
 * The env var name the operator should set to add the NEXT category for this
 * role — the first `<base>_n` that is not already set. Named in the sweep's
 * stop reason and in the health panel, so "you are out of room" always comes
 * with the exact variable to add.
 */
export function nextOverflowCategoryEnvVar(
  kind: "support" | "editing",
  isRippleEditor: boolean,
): string {
  const base = categoryEnvVarFor(kind, isRippleEditor);
  for (const name of overflowCategoryEnvVars(base)) {
    if (readTrimmed(name) === null) return name;
  }
  return `${base}_${MAX_OVERFLOW_CATEGORIES + 1}`;
}

export const DEFAULT_DISCORD_COMMUNITY_INVITE_URL = "https://discord.gg/G7EqMRW5FU";

/**
 * A Discord snowflake is a 64-bit id rendered as decimal digits. Discord's
 * oldest ids are 17 digits and new ones are 19-20; we accept 15-21 so this
 * never becomes the reason a valid id is rejected, while still refusing
 * mentions, names and empty strings.
 */
export function isSnowflake(value: unknown): value is string {
  return typeof value === "string" && /^\d{15,21}$/.test(value);
}

/** The invite link shown to a creator who has to join before auto-editing. */
export function discordCommunityInviteUrl(): string {
  return readTrimmed("DISCORD_COMMUNITY_INVITE_URL") ?? DEFAULT_DISCORD_COMMUNITY_INVITE_URL;
}

/**
 * ─── THE EDITOR INVITE — A DIFFERENT LINK BECAUSE IT GRANTS A DIFFERENT ROLE ─
 *
 * `DEFAULT_DISCORD_COMMUNITY_INVITE_URL` is not role-neutral: that invite
 * grants **UGC Creator** on join. Sending an editor through it made every
 * editor land in the guild as a creator, and only the provisioning sweep
 * corrected them ~10 minutes later — and only if they had linked Discord at
 * all. Someone who joined and never linked kept the wrong role forever.
 *
 * This invite grants **Editor** (role id `1537693562404208671`, the same id
 * production sets as `DISCORD_EDITOR_ROLE_ID`, so the invite and the bot's
 * reconciler agree rather than fight). Verified against Discord: RippleUGC,
 * never expires.
 *
 * ⚠️ Same rotation rule as the community invite: the constant is a FALLBACK,
 * and `DISCORD_EDITOR_INVITE_URL` is the knob. Rotating the env var is an env
 * change; rotating the constant is a deploy.
 */
export const DEFAULT_DISCORD_EDITOR_INVITE_URL = "https://discord.gg/czZGwahdPB";

/** The invite link shown to an EDITOR. Grants the Editor role on join. */
export function discordEditorInviteUrl(): string {
  return readTrimmed("DISCORD_EDITOR_INVITE_URL") ?? DEFAULT_DISCORD_EDITOR_INVITE_URL;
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
