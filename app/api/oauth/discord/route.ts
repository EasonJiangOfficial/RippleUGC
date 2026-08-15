/**
 * GET /api/oauth/discord — start the Discord bot-install flow (brand-only).
 *
 * Redirects the brand to Discord's authorize screen with
 * `scope=bot applications.commands` so they pick a guild to add the RippleUGC
 * bot to. `bot` alone joins the guild but registers NO slash commands — the
 * app shows Discord's "+ Add App" affordance forever and `/remind`/`/note`
 * never appear in the command picker (found live 2026-08-10 on the owner's
 * own server; `applications.commands` was missing from this exact URL). After
 * they confirm, Discord redirects to /api/oauth/discord/callback with `code`
 * + `guild_id`.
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
import { appUrl } from "@/lib/email/app-url";

export const runtime = "nodejs";

// Permissions integer: View Channels (1<<10) + Send Messages (1<<11) +
// Embed Links (1<<14) + Read Message History (1<<16). Enough to post approval
// messages with embeds and edit them. = 0x4C00 = 19456.
const BOT_PERMISSIONS = "19456";

// `bot` joins the guild; `applications.commands` registers the slash-command
// picker for it. Both are required — dropping either reproduces the
// 2026-08-10 bug (bot posts fine, but shows no slash commands). Space-joined
// per Discord's own docs ("scope is a list of OAuth2 scopes separated by url
// encoded spaces (%20)") — encoded by hand below, NOT via
// URLSearchParams.set(), which would encode the space as `+` instead of the
// documented `%20`.
const DISCORD_BOT_SCOPE = "bot applications.commands";

export async function GET(): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const clientId = process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APP_ID;
  if (!clientId) {
    return NextResponse.json(
      { error: "Discord OAuth is not configured (DISCORD_CLIENT_ID)" },
      { status: 500 },
    );
  }

  const state = createBrandOAuthState(brandId);
  // Deterministic, normalized redirect: appUrl() applies the canonical prod
  // domain fallback and strips trailing slashes, so this ALWAYS equals the URI
  // registered in the Discord app's OAuth2 → Redirects. Raw NEXTAUTH_URL could
  // be unset/misconfigured (trailing slash, wrong host) → Discord's "Invalid
  // OAuth2 redirect_uri" (owner 2026-07-02). The token exchange in the callback
  // uses the SAME appUrl() base, so the two redirect_uris match exactly.
  const redirectUri = `${appUrl()}/api/oauth/discord/callback`;

  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("permissions", BOT_PERMISSIONS);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  // Appended by hand (not .set()) so the space is %20, not URLSearchParams' `+`.
  const finalUrl = `${url.toString()}&scope=${encodeURIComponent(DISCORD_BOT_SCOPE)}`;

  return NextResponse.redirect(finalUrl);
}
