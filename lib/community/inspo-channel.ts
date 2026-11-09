/**
 * Community "Inspo channel" — what the settings card reads and writes
 * (handoffs/2026-10-22-community-discord-inspo-channel.md).
 *
 * THE LINK IS NOT A NEW TABLE. A community is an org, and an org's inspo feed
 * already exists: its DiscordTrendingFeedConfig row (brandId = the community),
 * one per org (@@unique([brandId])) and one per channel (@unique channelId).
 * The server is the org's Discord connection (CampaignMessaging, resolved by
 * resolveOrgDiscordConnection), deliberately not copied onto the feed (schema
 * comment on DiscordTrendingFeedConfig). The worker
 * (worker/trending-drops.ts) posts Ripple's own daily drops into every enabled
 * community feed, one (feed, video) row each.
 *
 * Every Discord call here uses the bot token, never a user token, and is a
 * read. Nothing in this module talks to Discord to write.
 */
import { prisma } from "@/lib/prisma";
import { resolveOrgDiscordConnection } from "@/lib/community/discord-digest";
import { getTrendingDropsEnabled } from "@/lib/site-settings";
import {
  fetchCurrentUser,
  fetchGuildMember,
  fetchGuildRoles,
  listGuildChannels,
} from "@/lib/discord/rest";
import {
  INSPO_REQUIRED_PERMISSIONS,
  PERM_VIEW_CHANNEL,
  reviveRefusedDeliveries,
} from "@/lib/community/inspo-install";

// ─── Permissions (pure) ─────────────────────────────────────────────────────

const PERM_ADMINISTRATOR = BigInt(1) << BigInt(3);
const ZERO = BigInt(0);
const ALL_PERMISSIONS = ~ZERO;

function bits(value: string | undefined): bigint {
  try {
    return BigInt(value ?? "0");
  } catch {
    return ZERO; // a malformed bitfield grants nothing
  }
}

export interface PermissionOverwrite {
  readonly id: string;
  /** 0 = role, 1 = member. */
  readonly type: number;
  readonly allow: string;
  readonly deny: string;
}

/**
 * The bot's server-wide permissions: @everyone plus its own roles, before any
 * channel overwrite (ADMINISTRATOR = all). This is what the install grants, so
 * when it lacks a drop permission, connecting again is the fix.
 */
export function botGuildPermissions(input: {
  guildId: string;
  botRoleIds: readonly string[];
  roles: readonly { id: string; permissions?: string }[];
}): bigint {
  let base = ZERO;
  for (const role of input.roles) {
    if (role.id === input.guildId || input.botRoleIds.includes(role.id)) base |= bits(role.permissions);
  }
  return (base & PERM_ADMINISTRATOR) !== ZERO ? ALL_PERMISSIONS : base;
}

/**
 * The bot's effective permissions in ONE channel — Discord's documented order:
 * @everyone role, then the bot's roles (ADMINISTRATOR short-circuits to all),
 * then the channel's @everyone overwrite, then its role overwrites (every deny,
 * then every allow), then its member overwrite. The @everyone role id IS the
 * guild id.
 */
export function botChannelPermissions(input: {
  guildId: string;
  botUserId: string;
  botRoleIds: readonly string[];
  roles: readonly { id: string; permissions?: string }[];
  overwrites: readonly PermissionOverwrite[];
}): bigint {
  const base = botGuildPermissions(input);
  if (base === ALL_PERMISSIONS) return ALL_PERMISSIONS;

  let perms = base;
  const everyone = input.overwrites.find((o) => o.id === input.guildId);
  if (everyone) perms = (perms & ~bits(everyone.deny)) | bits(everyone.allow);

  let allow = ZERO;
  let deny = ZERO;
  for (const o of input.overwrites) {
    if (Number(o.type) === 0 && o.id !== input.guildId && input.botRoleIds.includes(o.id)) {
      allow |= bits(o.allow);
      deny |= bits(o.deny);
    }
  }
  perms = (perms & ~deny) | allow;

  const member = input.overwrites.find((o) => Number(o.type) === 1 && o.id === input.botUserId);
  if (member) perms = (perms & ~bits(member.deny)) | bits(member.allow);
  return perms;
}

// ─── Status chip (pure) ─────────────────────────────────────────────────────

/**
 * The chip. The owner's three are `posting`, `missing_permission` and
 * `disconnected`. The rest exist so the chip never says Posting when nothing
 * will post: `off` (no channel, or the switch is off) draws no chip, the
 * switch says it; `paused` (switch on, Ripple's own drops switched off) draws
 * a neutral "Paused", since the on switch alone would read as Posting;
 * `unknown` (Discord did not answer the channel listing) draws the card's one
 * "Couldn't load" chip.
 */
export type InspoChannelStatus =
  | "disconnected"
  | "missing_permission"
  | "off"
  | "paused"
  | "posting"
  | "unknown";

/** The ONE fix the card offers for a bad status: re-save the channel
 *  (`retry`, which lifts a channel stop and re-reads the channel's
 *  permissions) or install the bot again (`reconnect`, which re-grants its
 *  server permissions). null = nothing to fix. */
export type InspoRecovery = "retry" | "reconnect" | null;

export interface InspoChannelOption {
  readonly id: string;
  readonly name: string;
  /** null = the bot's roles could not be read, so it is unknown. */
  readonly canPost: boolean | null;
}

/** "lost" = Discord says the bot cannot reach the server (removed, server
 *  gone). "unknown" = Discord did not answer, or rejected the bot token: the
 *  token is Ripple's one shared bot (env), so reconnecting cannot fix a 401. */
export type GuildAccess = "ok" | "lost" | "unknown";

export interface InspoFeedState {
  readonly channelId: string;
  /** The name it had when it was saved: what the card shows while Discord's
   *  listing is unavailable. */
  readonly channelName?: string | null;
  readonly enabled: boolean;
  readonly blockedAt: Date | null;
  readonly blockedCode: number | null;
}

export function deriveInspoChannelStatus(input: {
  connected: boolean;
  access: GuildAccess;
  feed: InspoFeedState | null;
  /** The saved channel as listed now; undefined = not in the listing. */
  channel: InspoChannelOption | undefined;
  /** Ripple's own drops are on (kill switch + an enabled platform feed). */
  platformLive: boolean;
}): InspoChannelStatus {
  const { connected, access, feed, channel } = input;
  if (!connected || access === "lost") return "disconnected";
  // A listing we could not read is said, never an empty picker that reads as
  // "no channels" (2026-10-22). A stop is in OUR database, so it still wins.
  if (access === "unknown" && !feed?.blockedAt) return "unknown";
  // Switched off says it all, wherever its old channel is (a disconnect, then
  // a different server, leaves an off feed pointing into the old one).
  if (!feed || !feed.enabled) return "off";
  if (feed.blockedAt) {
    return feed.blockedCode === 403 || feed.blockedCode === 404 ? "missing_permission" : "disconnected";
  }
  if (!channel || channel.canPost === false) return "missing_permission";
  if (!input.platformLive) return "paused";
  return "posting";
}

/** Which fix the card offers ({@link InspoRecovery}). `grantOk` = the bot's
 *  server-wide permissions cover a drop (null = unreadable). */
export function inspoRecoveryFor(status: InspoChannelStatus, grantOk: boolean | null): InspoRecovery {
  if (status === "disconnected") return "reconnect";
  if (status !== "missing_permission") return null;
  if (grantOk === false) return "reconnect"; // also lifts a stop (finishCommunityDiscordInstall)
  // A stop, or a channel overwrite the leader fixes in Discord: either way the
  // re-save re-reads the channel, lifts a stop, and answers with the new chip.
  return "retry";
}

// ─── Reads ──────────────────────────────────────────────────────────────────

/**
 * The server's text and announcement channels the bot can SEE, each with
 * whether it can POST a drop there (all of INSPO_REQUIRED_PERMISSIONS). Four
 * bot-token reads: channels, roles, the bot's own user, its member record. If
 * the role reads fail the channels still list, with canPost null.
 */
export interface GuildChannels {
  readonly access: GuildAccess;
  readonly channels: InspoChannelOption[];
  /** The bot's server-wide grant covers a drop; null = unreadable. */
  readonly grantOk: boolean | null;
}

export async function readGuildChannels(
  botToken: string,
  guildId: string,
  requiredPermissions: bigint = INSPO_REQUIRED_PERMISSIONS,
): Promise<GuildChannels> {
  const listed = await listGuildChannels(botToken, guildId);
  if (!listed.ok) {
    const lost = listed.failure.kind === "forbidden" || listed.failure.kind === "not_found";
    return { access: lost ? "lost" : "unknown", channels: [], grantOk: null };
  }
  // GUILD_TEXT (0) and GUILD_ANNOUNCEMENT (5): the channels a thread can be
  // started from a message in, same set lib/messaging/discord.ts posts to.
  const text = listed.value.filter((c) => c.type === 0 || c.type === 5);

  const [me, roles] = await Promise.all([
    fetchCurrentUser(botToken),
    fetchGuildRoles(botToken, guildId),
  ]);
  const member = me.ok ? await fetchGuildMember(botToken, guildId, me.value.id) : null;
  if (!me.ok || !roles.ok || !member?.ok) {
    return {
      access: "ok",
      channels: text.map((c) => ({ id: c.id, name: c.name ?? c.id, canPost: null })),
      grantOk: null,
    };
  }

  const channels: InspoChannelOption[] = [];
  for (const c of text) {
    const perms = botChannelPermissions({
      guildId,
      botUserId: me.value.id,
      botRoleIds: member.value.roles ?? [],
      roles: roles.value,
      overwrites: c.permission_overwrites ?? [],
    });
    if ((perms & PERM_VIEW_CHANNEL) === ZERO) continue; // the bot cannot see it
    channels.push({
      id: c.id,
      name: c.name ?? c.id,
      canPost: (perms & requiredPermissions) === requiredPermissions,
    });
  }
  const grant = botGuildPermissions({ guildId, botRoleIds: member.value.roles ?? [], roles: roles.value });
  return {
    access: "ok",
    channels,
    grantOk: (grant & requiredPermissions) === requiredPermissions,
  };
}

/** Ripple's own drops are on: the kill switch, and an enabled, unblocked
 *  platform feed (community feeds post what that feed claims). */
async function platformDropsLive(): Promise<boolean> {
  if (!(await getTrendingDropsEnabled())) return false;
  const live = await prisma.discordTrendingFeedConfig.count({
    where: { brandId: null, enabled: true, blockedAt: null },
  });
  return live > 0;
}

/** What GET returns, and what PUT returns after a save. */
export interface InspoChannelView {
  readonly connected: boolean;
  readonly guildName: string | null;
  readonly channels: readonly InspoChannelOption[];
  readonly channelId: string | null;
  /** The saved channel's name as it was saved (see InspoFeedState). */
  readonly channelName: string | null;
  readonly enabled: boolean;
  readonly status: InspoChannelStatus;
  readonly recovery: InspoRecovery;
}

interface LoadedConnection {
  readonly botToken: string;
  readonly guildId: string;
  readonly guildName: string | null;
}

async function loadConnection(communityId: string): Promise<LoadedConnection | null> {
  const conn = await resolveOrgDiscordConnection(communityId);
  if (!conn) return null;
  const row = await prisma.campaignMessaging.findUnique({
    where: { id: conn.messagingId },
    select: { guildName: true },
  });
  return { botToken: conn.botToken, guildId: conn.guildId, guildName: row?.guildName ?? null };
}

async function assembleView(
  conn: LoadedConnection | null,
  guild: GuildChannels,
  feed: InspoFeedState | null,
): Promise<InspoChannelView> {
  const channel = feed ? guild.channels.find((c) => c.id === feed.channelId) : undefined;
  const status = deriveInspoChannelStatus({
    connected: conn !== null,
    access: guild.access,
    feed,
    channel,
    platformLive: await platformDropsLive(),
  });
  return {
    connected: conn !== null,
    guildName: conn?.guildName ?? null,
    channels: guild.channels,
    channelId: feed?.channelId ?? null,
    channelName: feed?.channelName ?? null,
    enabled: feed?.enabled ?? false,
    status,
    recovery: inspoRecoveryFor(status, guild.grantOk),
  };
}

export async function loadInspoChannel(communityId: string): Promise<InspoChannelView> {
  const [conn, feed] = await Promise.all([
    loadConnection(communityId),
    prisma.discordTrendingFeedConfig.findUnique({ where: { brandId: communityId } }),
  ]);
  const guild: GuildChannels = conn
    ? await readGuildChannels(conn.botToken, conn.guildId)
    : { access: "ok", channels: [], grantOk: null };
  return assembleView(conn, guild, feed);
}

// ─── Save ───────────────────────────────────────────────────────────────────

export type SaveInspoChannelResult =
  | { readonly ok: true; readonly view: InspoChannelView; readonly revived: number }
  | { readonly ok: false; readonly status: 400 | 409 | 502; readonly error: string };

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

/** Which unique a P2002 hit. Prisma spells `meta.target` as the column list or
 *  the index name, by connector; both name the column. */
function uniqueTarget(err: unknown): string {
  const target = (err as { meta?: { target?: unknown } }).meta?.target;
  return Array.isArray(target) ? target.join(",") : String(target ?? "");
}

/**
 * The write half of {@link saveInspoChannel}, against the row as it is now.
 *
 * channelId is @unique, and a switched-off feed of ANOTHER org can still name
 * this channel: that org disconnected or moved server, and its row keeps the
 * channel id so a reconnect never posts twice. The channel was just listed in
 * THIS community's server, and a server is connected to one org only
 * (CampaignMessaging.guildId is unique), so that org cannot post here any
 * more: its row is released (deleted with its ledger) in the same transaction.
 * A live feed, or Ripple's own, still holds the channel (409).
 */
async function writeInspoFeed(
  params: { communityId: string; userId: string; enabled: boolean | undefined },
  match: InspoChannelOption,
) {
  const [existing, holder] = await Promise.all([
    prisma.discordTrendingFeedConfig.findUnique({
      where: { brandId: params.communityId },
      select: { id: true, channelId: true, enabled: true },
    }),
    prisma.discordTrendingFeedConfig.findUnique({
      where: { channelId: match.id },
      select: { id: true, brandId: true, enabled: true },
    }),
  ]);
  const enabled = params.enabled ?? existing?.enabled ?? true;

  const release =
    holder && holder.brandId !== null && holder.brandId !== params.communityId && !holder.enabled
      ? prisma.discordTrendingFeedConfig.deleteMany({ where: { id: holder.id, enabled: false } })
      : null;
  const upsert = prisma.discordTrendingFeedConfig.upsert({
    where: { brandId: params.communityId },
    create: {
      brandId: params.communityId,
      channelId: match.id,
      channelName: match.name,
      enabled,
      createdByUserId: params.userId,
    },
    update: {
      channelId: match.id,
      channelName: match.name,
      enabled,
      blockedAt: null,
      blockedReason: null,
      blockedCode: null,
    },
  });
  const closeOldChannel =
    existing && existing.channelId !== match.id
      ? prisma.discordTrendDelivery.updateMany({
          where: {
            feedConfigId: existing.id,
            discordMessageId: { not: null },
            status: { notIn: ["COMPLETE", "FAILED_TERMINAL"] },
          },
          data: { status: "FAILED_TERMINAL", nextAttemptAt: null, lastErrorKind: "channel_changed" },
        })
      : null;

  if (!release && !closeOldChannel) return { existing, saved: await upsert };
  const ops = [release, upsert, closeOldChannel].filter((op) => op !== null);
  const results = await prisma.$transaction(ops);
  return { existing, saved: results[release ? 1 : 0] as Awaited<typeof upsert> };
}

/**
 * Link (or re-save) the community's inspo channel.
 *
 * A save is also THE way out of a stop: Discord refused a post into this
 * channel, the worker blocked the feed (chip: Missing permission), the leader
 * fixed it in Discord and saves again. So a save clears the block and, when
 * the feed is on, revives the refused deliveries: every one when the channel
 * is unchanged, only the never-posted ones when it changed.
 *
 * A NEW channel also closes, in the same write, every unfinished delivery that
 * already posted its embed: that message (and its thread) lives in the OLD
 * channel, so resuming it against the new one could only 404.
 */
export async function saveInspoChannel(params: {
  communityId: string;
  userId: string;
  channelId: string;
  enabled: boolean | undefined;
}): Promise<SaveInspoChannelResult> {
  const conn = await loadConnection(params.communityId);
  if (!conn) return { ok: false, status: 400, error: "Connect Discord first" };

  const guild = await readGuildChannels(conn.botToken, conn.guildId);
  if (guild.access === "lost") {
    return { ok: false, status: 409, error: "Ripple's bot is no longer in that server. Connect Discord again" };
  }
  if (guild.access === "unknown") {
    return { ok: false, status: 502, error: "Couldn't reach Discord. Try again" };
  }
  const match = guild.channels.find((c) => c.id === params.channelId);
  if (!match) {
    return { ok: false, status: 400, error: "Pick a text channel in your server that the bot can see" };
  }

  const write = () => writeInspoFeed(params, match);
  let written;
  try {
    written = await write().catch((err: unknown) => {
      // Two first saves raced to create the org's one row (@@unique([brandId])):
      // the other made it, so this one is an update now. Once.
      if (isUniqueViolation(err) && uniqueTarget(err).includes("brandId")) return write();
      throw err;
    });
  } catch (err) {
    // channelId is @unique: a live feed elsewhere already posts there.
    if (isUniqueViolation(err)) {
      return { ok: false, status: 409, error: "That channel is already linked to another feed" };
    }
    throw err;
  }
  const { existing, saved } = written;

  const revived =
    existing && saved.enabled
      ? await reviveRefusedDeliveries(saved.id, existing.channelId !== saved.channelId)
      : 0;

  return { ok: true, view: await assembleView(conn, guild, saved), revived };
}
