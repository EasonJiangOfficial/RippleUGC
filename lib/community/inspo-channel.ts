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
import { enqueueTrendDelivery } from "@/lib/queue";
import {
  fetchCurrentUser,
  fetchGuildMember,
  fetchGuildRoles,
  listGuildChannels,
} from "@/lib/discord/rest";
import { INSPO_REQUIRED_PERMISSIONS, PERM_VIEW_CHANNEL } from "@/lib/community/inspo-install";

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
  let base = ZERO;
  for (const role of input.roles) {
    if (role.id === input.guildId || input.botRoleIds.includes(role.id)) base |= bits(role.permissions);
  }
  if ((base & PERM_ADMINISTRATOR) !== ZERO) return ALL_PERMISSIONS;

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
 * `disconnected`; `off` (no channel, or the switch is off) and `paused`
 * (Ripple's own drops are switched off, so nothing posts anywhere) exist so the
 * chip never says Posting when nothing will post.
 */
export type InspoChannelStatus =
  | "disconnected"
  | "missing_permission"
  | "off"
  | "paused"
  | "posting";

export interface InspoChannelOption {
  readonly id: string;
  readonly name: string;
  /** null = the bot's roles could not be read, so it is unknown. */
  readonly canPost: boolean | null;
}

/** "lost" = Discord says the bot cannot reach the server (token rejected,
 *  removed, server gone). "unknown" = Discord did not answer. */
export type GuildAccess = "ok" | "lost" | "unknown";

export interface InspoFeedState {
  readonly channelId: string;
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
  if (feed?.blockedAt) {
    return feed.blockedCode === 403 || feed.blockedCode === 404 ? "missing_permission" : "disconnected";
  }
  if (!feed) return "off";
  if (access === "ok" && (!channel || channel.canPost === false)) return "missing_permission";
  if (!feed.enabled) return "off";
  if (!input.platformLive) return "paused";
  return "posting";
}

// ─── Reads ──────────────────────────────────────────────────────────────────

/**
 * The server's text and announcement channels the bot can SEE, each with
 * whether it can POST a drop there (all of INSPO_REQUIRED_PERMISSIONS). Four
 * bot-token reads: channels, roles, the bot's own user, its member record. If
 * the role reads fail the channels still list, with canPost null.
 */
export async function readGuildChannels(
  botToken: string,
  guildId: string,
): Promise<{ access: GuildAccess; channels: InspoChannelOption[] }> {
  const listed = await listGuildChannels(botToken, guildId);
  if (!listed.ok) {
    const lost =
      listed.failure.kind === "unauthorized" ||
      listed.failure.kind === "forbidden" ||
      listed.failure.kind === "not_found";
    return { access: lost ? "lost" : "unknown", channels: [] };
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
      canPost: (perms & INSPO_REQUIRED_PERMISSIONS) === INSPO_REQUIRED_PERMISSIONS,
    });
  }
  return { access: "ok", channels };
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
  readonly enabled: boolean;
  readonly status: InspoChannelStatus;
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
  guild: { access: GuildAccess; channels: InspoChannelOption[] },
  feed: InspoFeedState | null,
): Promise<InspoChannelView> {
  const channel = feed ? guild.channels.find((c) => c.id === feed.channelId) : undefined;
  return {
    connected: conn !== null,
    guildName: conn?.guildName ?? null,
    channels: guild.channels,
    channelId: feed?.channelId ?? null,
    enabled: feed?.enabled ?? false,
    status: deriveInspoChannelStatus({
      connected: conn !== null,
      access: guild.access,
      feed,
      channel,
      platformLive: await platformDropsLive(),
    }),
  };
}

export async function loadInspoChannel(communityId: string): Promise<InspoChannelView> {
  const [conn, feed] = await Promise.all([
    loadConnection(communityId),
    prisma.discordTrendingFeedConfig.findUnique({ where: { brandId: communityId } }),
  ]);
  const guild = conn
    ? await readGuildChannels(conn.botToken, conn.guildId)
    : { access: "ok" as const, channels: [] };
  return assembleView(conn, guild, feed);
}

// ─── Save ───────────────────────────────────────────────────────────────────

export type SaveInspoChannelResult =
  | { readonly ok: true; readonly view: InspoChannelView; readonly revived: number }
  | { readonly ok: false; readonly status: 400 | 409 | 502; readonly error: string };

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

/**
 * Link (or re-save) the community's inspo channel.
 *
 * A save is also THE way out of a stop: Discord refused a post into this
 * channel, the worker blocked the feed (chip: Missing permission), the leader
 * fixed it in Discord and saves again. So a save clears the block and, when
 * the feed is on, revives the refused deliveries: every one when the channel
 * is unchanged, only the never-posted ones when it changed (a posted one's
 * message and thread live in the OLD channel).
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
    return { ok: false, status: 502, error: "Discord did not answer. Try again" };
  }
  const match = guild.channels.find((c) => c.id === params.channelId);
  if (!match) {
    return { ok: false, status: 400, error: "Pick a text channel in your server that the bot can see" };
  }

  const existing = await prisma.discordTrendingFeedConfig.findUnique({
    where: { brandId: params.communityId },
    select: { id: true, channelId: true, enabled: true },
  });
  const enabled = params.enabled ?? existing?.enabled ?? true;

  let saved;
  try {
    saved = await prisma.discordTrendingFeedConfig.upsert({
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
  } catch (err) {
    // channelId is @unique: another org's feed already posts there.
    if (isUniqueViolation(err)) {
      return { ok: false, status: 409, error: "That channel is already linked to another feed" };
    }
    throw err;
  }

  let revived = 0;
  if (existing && saved.enabled) {
    const channelChanged = existing.channelId !== saved.channelId;
    const refused = await prisma.discordTrendDelivery.findMany({
      where: {
        feedConfigId: saved.id,
        status: "BLOCKED_PERMISSION",
        ...(channelChanged ? { discordMessageId: null } : {}),
      },
      select: { id: true },
    });
    if (refused.length > 0) {
      await prisma.discordTrendDelivery.updateMany({
        where: { id: { in: refused.map((r) => r.id) } },
        // nextAction() resumes from the row's own failedPhase, untouched here.
        data: { status: "RETRYABLE", nextAttemptAt: null },
      });
      for (const r of refused) await enqueueTrendDelivery(r.id, { force: true });
      revived = refused.length;
    }
  }

  return { ok: true, view: await assembleView(conn, guild, saved), revived };
}
