/**
 * GET /api/integrations/discord/channels?campaignId=xxx
 * Returns text channels in the connected Discord server.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { fetchChannels } from "@/lib/messaging/discord";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const campaignId = req.nextUrl.searchParams.get("campaignId");
  if (!campaignId) {
    return NextResponse.json({ error: "campaignId required" }, { status: 400 });
  }

  // Verify ownership
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId: userId! },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const integration = await prisma.campaignMessaging.findUnique({
    where: { campaignId_platform: { campaignId, platform: "DISCORD" } },
  });
  if (!integration?.botAccessToken || !integration.guildId) {
    return NextResponse.json({ error: "Discord not connected" }, { status: 404 });
  }

  try {
    const botToken = decrypt(integration.botAccessToken);
    const channels = await fetchChannels(botToken, integration.guildId);
    return NextResponse.json(channels);
  } catch (err) {
    console.error("[discord/channels]", err);
    return NextResponse.json({ error: "Failed to fetch channels" }, { status: 502 });
  }
}
