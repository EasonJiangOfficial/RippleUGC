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
 * caller can only ever read/write its OWN connection — no IDOR.
 *
 * Graceful: not connected → { connected:false, channels:[] } (200). A live
 * channel-list failure returns the saved values with an empty list, never a
 * crash.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { decrypt } from "@/lib/encrypt";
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
    const channels = await discord.fetchChannels(
      decrypt(connection.botAccessToken),
      connection.guildId,
    );
    return NextResponse.json({ connected: true, channels, ...saved });
  } catch (err) {
    console.error("[brand/messaging/discord/wins-channel] list failed:", err);
    // Still surface the saved channel so the picker can show + clear it.
    return NextResponse.json({ connected: true, channels: [], ...saved });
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
