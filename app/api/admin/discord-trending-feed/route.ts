/**
 * Discord trending-video-drops feed config for the PLATFORM's OWN Discord
 * server — the `DiscordTrendingFeedConfig` row with `brandId === null`
 * (worker/trending-drops.ts documents that convention at line ~160). The
 * admin-only sibling of
 * app/api/brand/messaging/discord/trending-feed/route.ts, sharing its
 * validation (lib/discord/trending/validate.ts) and channel-membership
 * guard so the two can never accept a value the other rejects.
 *
 * Before this route existed, there was NO way to create this row: the only
 * creation path was the org-scoped brand route above, and Ripple's own
 * Discord server has no `CampaignMessaging` row to scope a brand session to.
 *
 *   GET → { connected, channels, config, missingEnvVars }
 *           `connected` reflects whether the PLATFORM bot credential
 *           (DISCORD_BOT_TOKEN + DISCORD_COMMUNITY_GUILD_ID env vars, via
 *           lib/discord/community-config.ts's getDiscordMembershipConfig —
 *           the SAME credential the guild-membership check and channel
 *           auto-provisioning already use) is configured, not whether a
 *           config row exists.
 *   PUT   body { channelId, channelName?, enabled?, cadence?, maxPerDrop?,
 *                recencyDays? } — create or update the ONE platform config
 *           row (brandId: null). `enabled` defaults to false on create: an
 *           admin creating the config must not implicitly turn it on, and
 *           `SiteSettings.trendingDropsEnabled` (the separate platform kill
 *           switch, default OFF) still gates every delivery regardless of
 *           this row's `enabled` value — see worker/trending-drops.ts's
 *           kill-switch check.
 *
 * Auth: requireAdmin("settings.security") — this posts content into third-party
 * Discord servers under Ripple's bot, so it sits behind the security action of
 * the Settings surface rather than the page grant,
 * NOT requireBrandSession (this is not an org-scoped surface).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import * as discord from "@/lib/messaging/discord";
import { discordListError } from "@/lib/messaging/discord-bot-token";
import { getDiscordMembershipConfig } from "@/lib/discord/community-config";
import { validateTrendingFeedInput } from "@/lib/discord/trending/validate";

export const runtime = "nodejs";

async function findPlatformConfig() {
  return prisma.discordTrendingFeedConfig.findFirst({ where: { brandId: null } });
}

function serializeConfig(
  config: {
    id: string;
    channelId: string;
    channelName: string | null;
    enabled: boolean;
    cadence: string;
    maxPerDrop: number;
    recencyDays: number;
    blockedAt: Date | null;
    blockedReason: string | null;
  },
  blockedDeliveryCount: number,
) {
  return {
    id: config.id,
    channelId: config.channelId,
    channelName: config.channelName,
    enabled: config.enabled,
    cadence: config.cadence,
    maxPerDrop: config.maxPerDrop,
    recencyDays: config.recencyDays,
    blockedAt: config.blockedAt ? config.blockedAt.toISOString() : null,
    blockedReason: config.blockedReason,
    blockedDeliveryCount,
  };
}

export async function GET(): Promise<NextResponse> {
  const { error } = await requireAdmin("settings.security");
  if (error) return error;

  const membership = getDiscordMembershipConfig();
  const config = await findPlatformConfig();

  const blockedDeliveryCount = config
    ? await prisma.discordTrendDelivery.count({
        where: { feedConfigId: config.id, status: "BLOCKED_PERMISSION" },
      })
    : 0;
  const configJson = config ? serializeConfig(config, blockedDeliveryCount) : null;

  if (!membership.configured) {
    return NextResponse.json({
      connected: false,
      channels: [],
      config: configJson,
      missingEnvVars: membership.missing,
    });
  }

  try {
    const channels = await discord.fetchChannels(membership.value.botToken, membership.value.guildId);
    return NextResponse.json({ connected: true, channels, config: configJson, missingEnvVars: [] });
  } catch (err) {
    console.error("[admin/discord-trending-feed] list failed:", err);
    return NextResponse.json({
      connected: true,
      channels: [],
      listError: discordListError(err),
      config: configJson,
      missingEnvVars: [],
    });
  }
}

interface PutBody {
  channelId?: unknown;
  channelName?: unknown;
  enabled?: unknown;
  cadence?: unknown;
  maxPerDrop?: unknown;
  recencyDays?: unknown;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export async function PUT(req: NextRequest): Promise<NextResponse> {
  const { error } = await requireAdmin("settings.security");
  if (error) return error;

  const membership = getDiscordMembershipConfig();
  if (!membership.configured) {
    return NextResponse.json(
      {
        error: `Platform Discord bot isn't configured. Missing env var(s): ${membership.missing.join(", ")}`,
      },
      { status: 400 },
    );
  }

  const body = (await req.json().catch(() => ({}))) as PutBody;
  const validation = validateTrendingFeedInput(body);
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }
  const { channelId, channelName, enabled, cadence, maxPerDrop, recencyDays } = validation.value;

  // Same guard as the org-scoped route: the channel must be a postable
  // channel in the PLATFORM guild — fetchChannels already filters to
  // GUILD_TEXT/GUILD_ANNOUNCEMENT.
  let ownChannels: readonly discord.DiscordChannel[];
  try {
    ownChannels = await discord.fetchChannels(membership.value.botToken, membership.value.guildId);
  } catch (err) {
    console.error("[admin/discord-trending-feed] channel validation failed:", err);
    return NextResponse.json(
      { error: "Could not verify the target channel. Try again" },
      { status: 502 },
    );
  }
  const match = ownChannels.find((c) => c.id === channelId);
  if (!match) {
    return NextResponse.json(
      { error: "That channel isn't a postable text/announcement channel in this server" },
      { status: 400 },
    );
  }

  const existing = await findPlatformConfig();

  try {
    const saved = existing
      ? await prisma.discordTrendingFeedConfig.update({
          where: { id: existing.id },
          data: {
            channelId,
            channelName: channelName ?? match.name,
            enabled,
            cadence,
            maxPerDrop,
            recencyDays,
          },
        })
      : await prisma.discordTrendingFeedConfig.create({
          data: {
            brandId: null,
            channelId,
            channelName: channelName ?? match.name,
            enabled,
            cadence,
            maxPerDrop,
            recencyDays,
          },
        });
    const blockedDeliveryCount = await prisma.discordTrendDelivery.count({
      where: { feedConfigId: saved.id, status: "BLOCKED_PERMISSION" },
    });
    return NextResponse.json({ success: true, config: serializeConfig(saved, blockedDeliveryCount) });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return NextResponse.json(
        { error: "That channel already has a trending-drops feed configured" },
        { status: 409 },
      );
    }
    throw err;
  }
}
