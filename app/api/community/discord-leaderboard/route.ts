import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { resolveOrgDiscordConnection, type OrgDiscordConn } from "@/lib/community/discord-digest";
import { readGuildChannels, type InspoChannelOption } from "@/lib/community/inspo-channel";
import { DISCORD_LEADERBOARD_PERMISSIONS, refuseInspoWrite } from "@/lib/community/inspo-install";
import { isMemberBlockHidden } from "@/lib/org/member-blocks";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

export type LeaderboardConfig = {
  channelId: string | null;
  channelName: string | null;
  revision: string;
  deliveryStatus: "POSTING" | "UNCONFIRMED" | "FAILED" | null;
  lastSentAt: string | null;
};
export type LeaderboardSettings =
  | { connected: false }
  | ({
      connected: true;
      guildName: string | null;
      channels: InspoChannelOption[] | null;
      needsReconnect: boolean;
      paused: boolean;
    } & LeaderboardConfig);

const LIMIT = { maxRequests: 20, windowSec: 60 };
const SNOWFLAKE = /^\d{5,25}$/;
const REVISION = /^[a-f0-9]{64}$/;

const select = {
  id: true,
  guildId: true,
  guildName: true,
  leaderboardGuildId: true,
  leaderboardChannelId: true,
  leaderboardChannelName: true,
  leaderboardConfiguredAt: true,
  leaderboardDeliveryState: true,
  leaderboardAttemptedAt: true,
  leaderboardLastSentAt: true,
  campaign: {
    select: { user: { select: { showMemberCommunityAnalytics: true, hiddenMemberBlocks: true } } },
  },
  updatedAt: true,
} as const;

type MemberVisibility = { showMemberCommunityAnalytics: boolean; hiddenMemberBlocks: string[] };

function postingPaused(visibility: MemberVisibility) {
  return isMemberBlockHidden(visibility, "dashboard") || isMemberBlockHidden(visibility, "leaderboard");
}

function scope(communityId: string, conn: OrgDiscordConn, expectedVisibility?: MemberVisibility) {
  return {
    id: conn.messagingId,
    platform: "DISCORD" as const,
    guildId: conn.guildId,
    botAccessToken: { not: null },
    campaign: {
      brandId: communityId,
      userId: communityId,
      archivedAt: null,
      user: {
        role: "BRAND" as const,
        orgType: "COMMUNITY" as const,
        ...(expectedVisibility && {
          showMemberCommunityAnalytics: expectedVisibility.showMemberCommunityAnalytics,
          hiddenMemberBlocks: { equals: expectedVisibility.hiddenMemberBlocks },
        }),
      },
    },
  };
}

async function readConnection(communityId: string) {
  const conn = await resolveOrgDiscordConnection(communityId);
  if (!conn?.isCommunity) return null;
  const row = await prisma.campaignMessaging.findFirst({
    where: scope(communityId, conn),
    select,
  });
  return row ? { conn, row } : null;
}

async function listChannels(conn: OrgDiscordConn) {
  return readGuildChannels(conn.botToken, conn.guildId, DISCORD_LEADERBOARD_PERMISSIONS)
    .catch(() => null);
}

type SettingsRow = NonNullable<Awaited<ReturnType<typeof readConnection>>>["row"];

function configFor(row: SettingsRow): LeaderboardConfig {
  const revision = createHash("sha256").update(JSON.stringify([
    row.id, row.guildId, row.leaderboardGuildId, row.leaderboardChannelId, row.leaderboardChannelName,
    row.leaderboardConfiguredAt, row.updatedAt,
  ])).digest("hex");
  const configuredAt = row.leaderboardConfiguredAt;
  if (row.leaderboardGuildId !== row.guildId || !row.leaderboardChannelId || !configuredAt) {
    return { channelId: null, channelName: null, revision, deliveryStatus: null, lastSentAt: null };
  }

  const attemptedAt = row.leaderboardAttemptedAt;
  let deliveryStatus: LeaderboardConfig["deliveryStatus"] = null;
  if (attemptedAt && attemptedAt >= configuredAt) {
    if (row.leaderboardDeliveryState === "FAILED") deliveryStatus = "FAILED";
    if (row.leaderboardDeliveryState === "SENDING") {
      deliveryStatus = Date.now() - attemptedAt.getTime() >= 120_000 ? "UNCONFIRMED" : "POSTING";
    }
  }
  const lastSentAt = row.leaderboardLastSentAt;
  return {
    channelId: row.leaderboardChannelId,
    channelName: row.leaderboardChannelName,
    revision,
    deliveryStatus,
    lastSentAt: lastSentAt && lastSentAt >= configuredAt ? lastSentAt.toISOString() : null,
  };
}

async function rateLimit(communityId: string) {
  const limit = await checkRateLimit(`community-discord-leaderboard:${communityId}`, LIMIT);
  return limit.allowed ? null : NextResponse.json(
    { error: "Too many requests. Try again shortly." },
    { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
  );
}

function conflict() {
  return NextResponse.json(
    { error: "Leaderboard settings changed. Reload them before saving." },
    { status: 409 },
  );
}

export async function GET(): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  const limited = await rateLimit(leader.communityId);
  if (limited) return limited;

  try {
    const connection = await readConnection(leader.communityId);
    if (!connection) return NextResponse.json({ connected: false } satisfies LeaderboardSettings);

    const { conn, row } = connection;
    // A listing failure still lets the leader see and turn off a saved schedule.
    const guild = await listChannels(conn);
    return NextResponse.json({
      connected: true,
      guildName: row.guildName,
      channels: guild?.access === "ok" ? guild.channels : null,
      needsReconnect: guild?.access === "lost" || guild?.grantOk === false,
      paused: postingPaused(row.campaign.user),
      ...configFor(row),
    } satisfies LeaderboardSettings);
  } catch {
    return NextResponse.json({ error: "Couldn't load leaderboard settings." }, { status: 500 });
  }
}

export async function PUT(req: NextRequest): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  const refused = await refuseInspoWrite(req);
  if (refused) return refused;

  const body = (await req.json().catch(() => null)) as {
    channelId?: unknown;
    revision?: unknown;
  } | null;
  const channelId = body?.channelId;
  const revision = body?.revision;
  const turnOff = channelId === null;
  if (!turnOff && (typeof channelId !== "string" || !SNOWFLAKE.test(channelId))) {
    return NextResponse.json({ error: "Pick a Discord channel." }, { status: 400 });
  }
  if (typeof revision !== "string" || !REVISION.test(revision)) {
    return NextResponse.json({ error: "Reload leaderboard settings before saving." }, { status: 400 });
  }

  const limited = await rateLimit(leader.communityId);
  if (limited) return limited;

  try {
    const connection = await readConnection(leader.communityId);
    if (!connection) {
      return NextResponse.json({ error: "Connect Discord before setting up the leaderboard." }, { status: 409 });
    }

    const { conn, row } = connection;
    const current = configFor(row);
    if (revision !== current.revision) return conflict();

    const visibility = row.campaign.user;
    if (!turnOff && postingPaused(visibility)) {
      return NextResponse.json(
        { error: "Show the member dashboard and leaderboard in What people see before scheduling posts." },
        { status: 409 },
      );
    }

    let channel: InspoChannelOption | null = null;
    if (!turnOff) {
      const guild = await listChannels(conn);
      if (guild?.access === "lost") {
        return NextResponse.json({ error: "Reconnect Discord so Ripple’s bot can reach this server." }, { status: 409 });
      }
      if (guild?.access !== "ok") {
        return NextResponse.json({ error: "Couldn't load Discord channels. Try again shortly." }, { status: 503 });
      }
      channel = guild.channels.find((item) => item.id === channelId) ?? null;
      if (!channel) {
        return NextResponse.json({ error: "Pick a visible text channel from your connected Discord server." }, { status: 400 });
      }
      if (channel.canPost !== true && channel.canPost !== false) {
        return NextResponse.json({ error: "Couldn't verify the bot’s Discord permissions. Try again shortly." }, { status: 503 });
      }
      if (channel.canPost === false) {
        return NextResponse.json(
          { error: guild.grantOk === false
            ? "Reconnect Discord to grant the permissions needed to post the leaderboard image."
            : "Allow Ripple’s bot to send messages, embed links, and attach files in that channel, or pick another." },
          { status: 422 },
        );
      }

      // A different master can take over while the Discord lookup is running.
      const latest = await resolveOrgDiscordConnection(leader.communityId);
      if (!latest?.isCommunity || latest.messagingId !== conn.messagingId || latest.guildId !== conn.guildId) {
        return conflict();
      }
    }

    const target = {
      leaderboardChannelId: channel?.id ?? null,
      leaderboardChannelName: channel?.name ?? null,
      leaderboardGuildId: channel ? conn.guildId : null,
    };
    const destinationChanged = row.leaderboardGuildId !== target.leaderboardGuildId ||
      row.leaderboardChannelId !== target.leaderboardChannelId;
    const configuredAt = !channel ? null :
      (destinationChanged || !row.leaderboardConfiguredAt) ? new Date() : row.leaderboardConfiguredAt;
    if (!destinationChanged && row.leaderboardChannelName === target.leaderboardChannelName &&
        configuredAt === row.leaderboardConfiguredAt) {
      return NextResponse.json(current);
    }

    const data = {
      ...target,
      leaderboardConfiguredAt: configuredAt,
      updatedAt: new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1)),
    };
    const result = await prisma.campaignMessaging.updateMany({
      where: {
        ...scope(leader.communityId, conn, turnOff ? undefined : visibility),
        leaderboardGuildId: row.leaderboardGuildId,
        leaderboardChannelId: row.leaderboardChannelId,
        leaderboardChannelName: row.leaderboardChannelName,
        leaderboardConfiguredAt: row.leaderboardConfiguredAt,
        updatedAt: row.updatedAt,
      },
      data,
    });
    if (result.count !== 1) return conflict();

    return NextResponse.json(configFor({ ...row, ...data }));
  } catch {
    return NextResponse.json({ error: "Couldn't save leaderboard settings. Try again." }, { status: 500 });
  }
}
