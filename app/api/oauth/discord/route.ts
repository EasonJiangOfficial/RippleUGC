/**
 * GET /api/oauth/discord — start the Discord bot-install flow (brand-only).
 *
 * Redirects the brand to Discord's authorize screen with `scope=bot` so they
 * pick a guild to add the RippleUGC bot to. After they confirm, Discord
 * redirects to /api/oauth/discord/callback with `code` + `guild_id`.
 *
 * The state token is HMAC-signed and carries the brandId (CSRF + brand binding);
 * the callback re-checks it against the session. Brand-scoped via
 * requireBrandSession — a creator gets 403.
 *
 * Required env: DISCORD_CLIENT_ID (a.k.a. application id), NEXTAUTH_URL. Missing
 * creds ⇒ a clear 500, never a crash.
 */
import { NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { createBrandOAuthState } from "@/lib/messaging/oauth-state";

export const runtime = "nodejs";

// Permissions integer: View Channels (1<<10) + Send Messages (1<<11) +
// Embed Links (1<<14) + Read Message History (1<<16). Enough to post approval
// messages with embeds and edit them. = 0x4C00 = 19456.
const BOT_PERMISSIONS = "19456";

export async function GET(): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const clientId = process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APP_ID;
  const baseUrl = process.env.NEXTAUTH_URL;
  if (!clientId || !baseUrl) {
    return NextResponse.json(
      { error: "Discord OAuth is not configured (DISCORD_CLIENT_ID / NEXTAUTH_URL)" },
      { status: 500 },
    );
  }

  const state = createBrandOAuthState(brandId);
  const redirectUri = `${baseUrl}/api/oauth/discord/callback`;

  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", "bot");
  url.searchParams.set("permissions", BOT_PERMISSIONS);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);

  return NextResponse.redirect(url.toString());
}
