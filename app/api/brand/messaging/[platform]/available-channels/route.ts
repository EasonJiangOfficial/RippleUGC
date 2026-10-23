/**
 * GET /api/brand/messaging/[platform]/available-channels — brand-only.
 *
 * Lists the channels the connected bot can post to, for the per-creator mapping
 * dropdown. Discord → guild text channels; Slack → workspace channels. The
 * dropdown pairs with PUT /channels to map creator → channel.
 *
 * Authorization (IDOR-safe): requireBrandSession resolves the brandId server-
 * side; the connection is found via the brand's master campaign, so a brand can
 * only ever list its OWN connected workspace's channels. A creator gets 403.
 *
 * Graceful when unconfigured: if the platform isn't connected, returns
 * { connected: false, channels: [] } (200). If the upstream list call fails
 * (rotated token, missing creds), returns 502 with a clear message — never a
 * crash.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { decrypt } from "@/lib/encrypt";
import { resolveDiscordBotToken } from "@/lib/messaging/discord-bot-token";
import * as discord from "@/lib/messaging/discord";
import * as slack from "@/lib/messaging/slack";

export const runtime = "nodejs";

type Platform = "DISCORD" | "SLACK";

function parsePlatform(raw: string): Platform | null {
  const upper = raw.toUpperCase();
  return upper === "DISCORD" || upper === "SLACK" ? (upper as Platform) : null;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ platform: string }> },
): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { platform: rawPlatform } = await params;
  const platform = parsePlatform(rawPlatform);
  if (!platform) {
    return NextResponse.json({ error: "Unknown platform" }, { status: 400 });
  }

  // Brand-scoped lookup: connection must hang off this brand's master campaign.
  const connection = await prisma.campaignMessaging.findFirst({
    where: { platform, campaign: { brandId, userId: brandId } },
    select: {
      guildId: true,
      botAccessToken: true,
      slackBotToken: true,
    },
  });

  if (!connection) {
    return NextResponse.json({ connected: false, channels: [] });
  }

  try {
    if (platform === "DISCORD") {
      if (!connection.botAccessToken || !connection.guildId) {
        return NextResponse.json({ connected: false, channels: [] });
      }
      const token = resolveDiscordBotToken(connection.botAccessToken);
      if (!token) throw new Error("Discord bot token unavailable");
      const channels = await discord.fetchChannels(token, connection.guildId);
      return NextResponse.json({ connected: true, channels });
    }

    // SLACK
    if (!connection.slackBotToken) {
      return NextResponse.json({ connected: false, channels: [] });
    }
    const channels = await slack.fetchChannels(decrypt(connection.slackBotToken));
    return NextResponse.json({ connected: true, channels });
  } catch (err) {
    console.error(
      `[brand/messaging/${platform}/available-channels] list failed:`,
      err,
    );
    return NextResponse.json(
      { error: `Failed to list ${platform} channels`, connected: true, channels: [] },
      { status: 502 },
    );
  }
}
