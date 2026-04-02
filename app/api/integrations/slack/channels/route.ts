/**
 * GET /api/integrations/slack/channels?campaignId=xxx
 * Returns channels the Slack bot can see.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/encrypt";
import { fetchChannels } from "@/lib/messaging/slack";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const campaignId = req.nextUrl.searchParams.get("campaignId");
  if (!campaignId) {
    return NextResponse.json({ error: "campaignId required" }, { status: 400 });
  }

  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId: userId! },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const integration = await prisma.campaignMessaging.findUnique({
    where: { campaignId_platform: { campaignId, platform: "SLACK" } },
  });
  if (!integration?.slackBotToken) {
    return NextResponse.json({ error: "Slack not connected" }, { status: 404 });
  }

  try {
    const botToken = decrypt(integration.slackBotToken);
    const channels = await fetchChannels(botToken);
    return NextResponse.json(channels);
  } catch (err) {
    console.error("[slack/channels]", err);
    return NextResponse.json({ error: "Failed to fetch channels" }, { status: 502 });
  }
}
