/**
 * Wins channel for the org's Discord connection — brand-only (Alerts page).
 *
 *   GET → { connected, channels, winsChannelId, winsChannelName }
 *           the connection state + the guild's text channels (for the picker)
 *           + the currently saved Wins channel.
 *   PUT   body { channelId: string | null, channelName?: string | null }
 *           set (or clear, with null) the org's celebration channel.
 *
 * The "Wins" channel is where Phase-2 auto-routing (and, today, a brand's
 * manual choice) sends win-type alerts. This route only persists the config;
 * it sends nothing. MONEY-FREE — it stores a channel id/name only.
 *
 * Shared by BOTH brand and community orgs (a community org authenticates as a
 * BRAND-role user, exactly like the sibling /available-channels route). The
 * connection is resolved via the org's master campaign (userId==orgId), so a
 * caller can only ever read/write its OWN connection row. Owning the ROW is not
 * owning the CHANNEL it points at, so PUT also validates the channel id against
 * the connection's own guild before persisting it (see the check in PUT).
 *
 * Graceful: not connected → { connected:false, channels:[] } (200). A live
 * channel-list failure returns the saved values with an empty list, never a
 * crash.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { resolveDiscordBotToken, discordListError } from "@/lib/messaging/discord-bot-token";
import * as discord from "@/lib/messaging/discord";

export const runtime = "nodejs";

async function resolveDiscordConnection(brandId: string) {
  return prisma.campaignMessaging.findFirst({
    where: { platform: "DISCORD", campaign: { brandId, userId: brandId } },
    select: {
      id: true,
      guildId: true,
      botAccessToken: true,
      winsChannelId: true,
      winsChannelName: true,
    },
  });
}

export async function GET(): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const connection = await resolveDiscordConnection(brandId);
  if (!connection) {
    return NextResponse.json({
      connected: false,
      channels: [],
      winsChannelId: null,
      winsChannelName: null,
    });
  }

  const saved = {
    winsChannelId: connection.winsChannelId ?? null,
    winsChannelName: connection.winsChannelName ?? null,
  };

  if (!connection.botAccessToken || !connection.guildId) {
    return NextResponse.json({ connected: false, channels: [], ...saved });
  }

  try {
    const token = resolveDiscordBotToken(connection.botAccessToken);
    if (!token) throw new Error("Discord bot token unavailable");
    const channels = await discord.fetchChannels(token, connection.guildId);
    return NextResponse.json({ connected: true, channels, ...saved });
  } catch (err) {
    console.error("[brand/messaging/discord/wins-channel] list failed:", err);
    // Still surface the saved channel so the picker can show + clear it.
    return NextResponse.json({
      connected: true,
      channels: [],
      listError: discordListError(err),
      ...saved,
    });
  }
}

export async function PUT(req: NextRequest): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const connection = await resolveDiscordConnection(brandId);
  if (!connection) {
    return NextResponse.json(
      { error: "No Discord workspace connected" },
      { status: 404 },
    );
  }

  const body = await req.json().catch(() => ({}));
  const rawChannelId = body?.channelId;
  const rawChannelName = body?.channelName;

  // null (or empty) clears the Wins channel; a string sets it.
  if (rawChannelId !== null && typeof rawChannelId !== "string") {
    return NextResponse.json(
      { error: "channelId must be a string or null" },
      { status: 400 },
    );
  }
  const channelId =
    typeof rawChannelId === "string" && rawChannelId.trim().length > 0
      ? rawChannelId
      : null;
  const channelName =
    channelId === null
      ? null
      : typeof rawChannelName === "string"
        ? rawChannelName
        : null;

  // Guild-scoped channel validation — the SAME rule the sibling alert-routing
  // route enforces for raw channel-id targets. Owning the connection row is not
  // the same as owning the channel it points at: without this, any brand could
  // save a snowflake from ANOTHER org's guild and have Ripple's shared bot post
  // its win embeds there (cross-tenant write / content injection). The `wins`
  // sentinel is exempt from alert-routing's check precisely because the id is
  // validated HERE, so this is the only door. Fails closed.
  if (channelId !== null) {
    if (!connection.botAccessToken || !connection.guildId) {
      return NextResponse.json(
        {
          error:
            "Cannot target a specific channel until Discord is fully connected",
        },
        { status: 400 },
      );
    }
    let ownChannelIds: ReadonlySet<string>;
    try {
      const token = resolveDiscordBotToken(connection.botAccessToken);
      if (!token) throw new Error("Discord bot token unavailable");
      const channels = await discord.fetchChannels(token, connection.guildId);
      ownChannelIds = new Set(channels.map((c) => c.id));
    } catch (err) {
      console.error(
        "[brand/messaging/discord/wins-channel] channel validation failed:",
        err,
      );
      return NextResponse.json(
        { error: "Could not verify the target channel — try again" },
        { status: 502 },
      );
    }
    if (!ownChannelIds.has(channelId)) {
      return NextResponse.json(
        { error: `Channel ${channelId} is not in this workspace` },
        { status: 400 },
      );
    }
  }

  await prisma.campaignMessaging.update({
    where: { id: connection.id },
    data: { winsChannelId: channelId, winsChannelName: channelName },
  });

  return NextResponse.json({
    success: true,
    winsChannelId: channelId,
    winsChannelName: channelName,
  });
}
