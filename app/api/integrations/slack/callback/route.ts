/**
 * GET /api/integrations/slack/callback
 * Slack OAuth v2 callback — exchanges code for bot token and saves integration.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { cookies } from "next/headers";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) {
    return NextResponse.redirect(`${process.env.NEXTAUTH_URL}/login`);
  }

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const cookieStore = await cookies();
  const campaignId = cookieStore.get("slack_campaign_id")?.value;
  const savedState = cookieStore.get("slack_oauth_state")?.value;
  cookieStore.delete("slack_campaign_id");
  cookieStore.delete("slack_oauth_state");

  if (!code || !campaignId || !savedState || state !== savedState) {
    return NextResponse.redirect(
      `${process.env.NEXTAUTH_URL}/campaigns?error=slack_failed`
    );
  }

  try {
    const tokenRes = await fetch("https://slack.com/api/oauth.v2.access", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.SLACK_CLIENT_ID!,
        client_secret: process.env.SLACK_CLIENT_SECRET!,
        code,
        redirect_uri: `${process.env.NEXTAUTH_URL}/api/integrations/slack/callback`,
      }),
    });

    const tokenData = await tokenRes.json();
    if (!tokenData.ok) {
      console.error("[slack/callback] Token exchange failed:", tokenData.error);
      return NextResponse.redirect(
        `${process.env.NEXTAUTH_URL}/campaigns/${campaignId}?error=slack_failed`
      );
    }

    const botToken = tokenData.access_token;
    const teamId = tokenData.team?.id;
    const teamName = tokenData.team?.name ?? "Unknown Workspace";

    // Verify ownership
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId: userId! },
    });
    if (!campaign) {
      return NextResponse.redirect(
        `${process.env.NEXTAUTH_URL}/campaigns?error=not_found`
      );
    }

    await prisma.campaignMessaging.upsert({
      where: { campaignId_platform: { campaignId, platform: "SLACK" } },
      create: {
        campaignId,
        platform: "SLACK",
        slackTeamId: teamId,
        slackTeamName: teamName,
        slackBotToken: encrypt(botToken),
      },
      update: {
        slackTeamId: teamId,
        slackTeamName: teamName,
        slackBotToken: encrypt(botToken),
      },
    });

    return NextResponse.redirect(
      `${process.env.NEXTAUTH_URL}/campaigns/${campaignId}?tab=integrations&connected=slack`
    );
  } catch (err) {
    console.error("[slack/callback]", err);
    return NextResponse.redirect(
      `${process.env.NEXTAUTH_URL}/campaigns/${campaignId}?error=slack_failed`
    );
  }
}
