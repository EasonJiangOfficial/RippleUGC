/**
 * GET /api/oauth/discord/callback — finish the Discord bot-install flow.
 *
 * Discord redirects here with `code`, `guild_id`, and our signed `state`. We:
 *   1. requireBrandSession (brand-only) + verify the signed state's brandId
 *      MATCHES the session brand (defense-in-depth IDOR guard).
 *   2. Capture the guild_id (the workspace the bot was added to) and the guild
 *      name (best-effort via the bot token).
 *   3. Store the brand's connection — encrypting the STATIC DISCORD_BOT_TOKEN
 *      (one bot serves many guilds) onto the brand's master CampaignMessaging.
 *
 * The bot token we store is the app's own bot token (DISCORD_BOT_TOKEN), NOT a
 * per-user OAuth token — Discord's bot model is one bot identity across guilds.
 * Encrypting + scoping it per-brand keeps the connection row uniform with Slack
 * and lets the dispatcher decrypt the same way regardless of platform.
 *
 * Required env: DISCORD_BOT_TOKEN, DISCORD_CLIENT_ID/SECRET (for the code
 * exchange that confirms the install), NEXTAUTH_URL. Missing creds ⇒ a clear
 * redirect with an error, never a crash.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { verifyBrandOAuthState } from "@/lib/messaging/oauth-state";
import { saveDiscordConnection } from "@/lib/messaging/connect";
import { httpRequest } from "@/lib/messaging/http";
import { appUrl } from "@/lib/email/app-url";

export const runtime = "nodejs";

function settingsRedirect(baseUrl: string, status: string): NextResponse {
  return NextResponse.redirect(`${baseUrl}/brand/settings?discord=${status}`);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  // MUST match the authorize redirect_uri exactly (Discord validates the
  // token-exchange redirect_uri against the one used to obtain the code).
  // Both use appUrl() → the canonical, normalized prod URL (owner 2026-07-02).
  const baseUrl = appUrl();
  const { searchParams } = new URL(req.url);

  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const errorParam = searchParams.get("error");
  if (errorParam) return settingsRedirect(baseUrl, "denied");

  const code = searchParams.get("code");
  const guildId = searchParams.get("guild_id");
  const state = searchParams.get("state");

  // Verify the signed state and bind it to THIS brand (CSRF + IDOR).
  const stateBrandId = verifyBrandOAuthState(state);
  if (!stateBrandId || stateBrandId !== brandId) {
    return settingsRedirect(baseUrl, "invalid_state");
  }

  if (!guildId) {
    return settingsRedirect(baseUrl, "no_guild");
  }

  const botToken = process.env.DISCORD_BOT_TOKEN;
  if (!botToken) {
    console.error("[oauth/discord/callback] DISCORD_BOT_TOKEN is not configured");
    return settingsRedirect(baseUrl, "not_configured");
  }

  // Best-effort: confirm the install by exchanging the code (validates client
  // creds + the redirect), then read the guild name via the bot token. Neither
  // is fatal — the guild_id + bot token is enough to send.
  if (code) {
    await exchangeDiscordCode(code, baseUrl).catch((err) => {
      console.warn("[oauth/discord/callback] code exchange failed (non-fatal):", err);
    });
  }

  let guildName: string | null = null;
  try {
    const guild = await httpRequest<{ name?: string }>(
      `https://discord.com/api/v10/guilds/${guildId}`,
      { method: "GET", headers: { Authorization: `Bot ${botToken}` } },
    );
    guildName = guild?.name ?? null;
  } catch (err) {
    console.warn("[oauth/discord/callback] guild name lookup failed (non-fatal):", err);
  }

  try {
    await saveDiscordConnection({ brandId, guildId, guildName, botToken });
  } catch (err) {
    console.error("[oauth/discord/callback] failed to persist connection:", err);
    return settingsRedirect(baseUrl, "save_failed");
  }

  return settingsRedirect(baseUrl, "connected");
}

/** Exchange the bot-install code (confirms client creds + redirect). */
async function exchangeDiscordCode(code: string, baseUrl: string): Promise<void> {
  const clientId = process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APP_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;
  if (!clientId || !clientSecret) return; // nothing to confirm with

  const form = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "authorization_code",
    code,
    redirect_uri: `${baseUrl}/api/oauth/discord/callback`,
  });
  await httpRequest("https://discord.com/api/v10/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
}
