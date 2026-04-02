/**
 * GET /api/integrations/discord/invite-url?campaignId=xxx
 * Returns the Discord OAuth2 URL as JSON (instead of redirecting).
 * The user can copy this link and send it to a server admin.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { cookies } from "next/headers";
import crypto from "crypto";

export async function GET(req: NextRequest) {
  const { error } = await requireSession();
  if (error) return error;

  const campaignId = req.nextUrl.searchParams.get("campaignId");
  if (!campaignId) {
    return NextResponse.json({ error: "campaignId required" }, { status: 400 });
  }

  const clientId = process.env.DISCORD_CLIENT_ID;
  if (!clientId) {
    return NextResponse.json({ error: "Discord not configured" }, { status: 500 });
  }

  const state = crypto.randomUUID();

  const cookieStore = await cookies();
  cookieStore.set("discord_campaign_id", campaignId, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });
  cookieStore.set("discord_oauth_state", state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });

  const redirectUri = `${process.env.NEXTAUTH_URL}/api/integrations/discord/callback`;
  const scopes = "bot identify guilds";
  // Send Messages (2048) + Embed Links (16384) + Read Messages (1024) + Use External Emojis (262144)
  const permissions = "281600";

  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", scopes);
  url.searchParams.set("permissions", permissions);
  url.searchParams.set("state", state);

  return NextResponse.json({ url: url.toString() });
}
