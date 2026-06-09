/**
 * GET /api/brand/messaging/[platform]/available-channels
 *
 * List the channels the brand's connected Discord guild / Slack workspace
 * exposes, so the per-creator channel-mapping <select> can be populated with
 * REAL channels (not free-form ids). Brand-only (R4) — the caller's brandId is
 * resolved server-side via requireBrandSession and the connection is verified to
 * belong to that brand before the bot token is ever decrypted.
 *
 * Response: { connected, channels: [{ id, name }], pending }
 *   - connected=false → no workspace connected yet (UI shows "Connect …").
 *   - pending=true    → the provider's fetchChannels is still a foundation stub
 *                       (the Discord/Slack SEND workstream hasn't shipped). The
 *                       UI degrades gracefully: it keeps any existing per-creator
 *                       mapping and lets the brand confirm later. This route never
 *                       500s on the stub — a half-built integration must not break
 *                       the settings page.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { decrypt } from "@/lib/encrypt";
import * as discord from "@/lib/messaging/discord";
import * as slack from "@/lib/messaging/slack";

type Platform = "DISCORD" | "SLACK";

function parsePlatform(raw: string): Platform | null {
  const upper = raw.toUpperCase();
  return upper === "DISCORD" || upper === "SLACK" ? (upper as Platform) : null;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ platform: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { platform: rawPlatform } = await params;
  const platform = parsePlatform(rawPlatform);
  if (!platform) {
    return NextResponse.json({ error: "Unknown platform" }, { status: 400 });
  }

  // The connection hangs off the brand's master campaign (userId == brandId).
  const conn = await prisma.campaignMessaging.findFirst({
    where: { platform, campaign: { brandId, userId: brandId } },
  });

  if (!conn) {
    return NextResponse.json({ connected: false, channels: [], pending: false });
  }

  try {
    if (platform === "DISCORD") {
      if (!conn.botAccessToken || !conn.guildId) {
        return NextResponse.json({
          connected: true,
          channels: [],
          pending: true,
        });
      }
      const channels = await discord.fetchChannels(
        decrypt(conn.botAccessToken),
        conn.guildId,
      );
      return NextResponse.json({
        connected: true,
        channels: channels.map((c) => ({ id: c.id, name: c.name })),
        pending: false,
      });
    }

    // SLACK
    if (!conn.slackBotToken) {
      return NextResponse.json({ connected: true, channels: [], pending: true });
    }
    const channels = await slack.fetchChannels(decrypt(conn.slackBotToken));
    return NextResponse.json({
      connected: true,
      channels: channels.map((c) => ({ id: c.id, name: c.name })),
      pending: false,
    });
  } catch (err) {
    // Foundation stub (MessagingNotImplementedError) or a transient provider
    // error — degrade gracefully. The connection exists; channel listing just
    // isn't available yet. Never 500 the settings page over this.
    const name = err instanceof Error ? err.name : "";
    if (name === "MessagingNotImplementedError") {
      return NextResponse.json({ connected: true, channels: [], pending: true });
    }
    console.error(`[available-channels] ${platform} fetch failed:`, err);
    return NextResponse.json({ connected: true, channels: [], pending: true });
  }
}
