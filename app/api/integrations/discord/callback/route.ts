/**
 * GET /api/integrations/discord/callback
 * Discord OAuth2 callback — exchanges code for bot token and saves integration.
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
  const guildId = req.nextUrl.searchParams.get("guild_id");

  const cookieStore = await cookies();
  const campaignId = cookieStore.get("discord_campaign_id")?.value;
  const savedState = cookieStore.get("discord_oauth_state")?.value;
  cookieStore.delete("discord_campaign_id");
  cookieStore.delete("discord_oauth_state");

  if (!code || !campaignId || !savedState || state !== savedState) {
    return NextResponse.redirect(
      `${process.env.NEXTAUTH_URL}/campaigns?error=discord_failed`
    );
  }

  try {
    // Exchange code for access token
    const tokenRes = await fetch("https://discord.com/api/v10/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID!,
        client_secret: process.env.DISCORD_CLIENT_SECRET!,
        grant_type: "authorization_code",
        code,
        redirect_uri: `${process.env.NEXTAUTH_URL}/api/integrations/discord/callback`,
      }),
    });

    if (!tokenRes.ok) {
      console.error("[discord/callback] Token exchange failed:", await tokenRes.text());
      return NextResponse.redirect(
        `${process.env.NEXTAUTH_URL}/campaigns/${campaignId}?error=discord_failed`
      );
    }

    const tokenData = await tokenRes.json();
    // The OAuth2 access_token is a user token — we need the real bot token for API calls
    const botToken = process.env.DISCORD_BOT_TOKEN;
    if (!botToken) {
      console.error("[discord/callback] DISCORD_BOT_TOKEN env var not set");
      return NextResponse.redirect(
        `${process.env.NEXTAUTH_URL}/campaigns/${campaignId}?error=discord_failed`
      );
    }

    // Get guild info using the bot token
    let guildName = tokenData.guild?.name ?? "Unknown Server";
    if (guildId && guildName === "Unknown Server") {
      try {
        const guildRes = await fetch(
          `https://discord.com/api/v10/guilds/${guildId}`,
          { headers: { Authorization: `Bot ${botToken}` } }
        );
        if (guildRes.ok) {
          const guild = await guildRes.json();
          guildName = guild.name;
        }
      } catch {
        // Non-critical — we still have the guildId
      }
    }

    // Verify the user owns this campaign
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId: userId! },
    });
    if (!campaign) {
      return NextResponse.redirect(
        `${process.env.NEXTAUTH_URL}/campaigns?error=not_found`
      );
    }

    // Upsert the messaging integration
    await prisma.campaignMessaging.upsert({
      where: { campaignId_platform: { campaignId, platform: "DISCORD" } },
      create: {
        campaignId,
        platform: "DISCORD",
        guildId: guildId ?? undefined,
        guildName,
        botAccessToken: encrypt(botToken),
      },
      update: {
        guildId: guildId ?? undefined,
        guildName,
        botAccessToken: encrypt(botToken),
      },
    });

    return NextResponse.redirect(
      `${process.env.NEXTAUTH_URL}/campaigns/${campaignId}?tab=integrations&connected=discord`
    );
  } catch (err) {
    console.error("[discord/callback]", err);
    return NextResponse.redirect(
      `${process.env.NEXTAUTH_URL}/campaigns/${campaignId}?error=discord_failed`
    );
  }
}
