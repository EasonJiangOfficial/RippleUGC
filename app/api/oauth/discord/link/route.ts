/**
 * GET /api/oauth/discord/link — start the PER-USER Discord identity link.
 *
 * ═══ THIS IS NOT /api/oauth/discord ════════════════════════════════════════
 * That route is a BRAND BOT INSTALL: `scope=bot`, brand-session-scoped, and it
 * comes back with a `guild_id` while never revealing which HUMAN clicked. This
 * one is the opposite — it identifies the SIGNED-IN RIPPLE USER so that a later
 * Discord slash command, which arrives carrying only a Discord snowflake, can
 * be attributed to a real Ripple account. The two flows share nothing but the
 * Discord application; their state tokens are purpose-tagged apart
 * (lib/discord/link-state.ts) so neither can be replayed into the other.
 *
 * ═══ SCOPE: `identify` ONLY ════════════════════════════════════════════════
 * `identify` returns the user's id, username and avatar. We keep ONLY the id.
 * Deliberately NOT requested:
 *   · `email`  — we already have their email; asking again is a scarier consent
 *                screen for zero gain, and email is not the join key here.
 *   · `guilds` — lists EVERY server the person is in. Enormous privacy ask for
 *                a question we never need to answer.
 *   · `bot` / any write scope — this flow must not be able to change anything
 *                on Discord's side.
 *
 * Fail-closed on config: without DISCORD_CLIENT_ID (or NEXTAUTH_SECRET to sign
 * the state) there is nothing to redirect to, so this answers with a clear JSON
 * 503 rather than sending the user to a Discord page that 400s.
 *
 * THE UNLINKED-USER ENTRY POINT. A slash command from an unlinked Discord
 * account replies ephemerally with this URL (see lib/discord/commands/reply.ts),
 * so the fix is one click from inside Discord: open it while signed in to
 * Ripple and the link completes.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { createDiscordLinkState } from "@/lib/discord/link-state";
import { appUrl } from "@/lib/email/app-url";

export const runtime = "nodejs";

/** The exact redirect URI registered in the Discord app's OAuth2 → Redirects. */
export function discordLinkRedirectUri(): string {
  // appUrl() applies the canonical prod-domain fallback and strips trailing
  // slashes, so this ALWAYS equals the registered URI. The same reasoning (and
  // the same helper) as the brand bot-install flow, which a raw NEXTAUTH_URL
  // with a trailing slash broke once (owner 2026-07-02). The callback's token
  // exchange rebuilds the SAME string, so the two redirect_uris match exactly.
  return `${appUrl()}/api/oauth/discord/link/callback`;
}

export async function GET(): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  const clientId = process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APP_ID;
  if (!clientId) {
    return NextResponse.json(
      { error: "Discord linking is not configured (DISCORD_CLIENT_ID)" },
      { status: 503 },
    );
  }

  let state: string;
  try {
    state = createDiscordLinkState(userId as string);
  } catch {
    // NEXTAUTH_SECRET missing — cannot sign, so cannot safely start the flow.
    return NextResponse.json(
      { error: "Discord linking is not configured (NEXTAUTH_SECRET)" },
      { status: 503 },
    );
  }

  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", "identify");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", discordLinkRedirectUri());
  url.searchParams.set("state", state);
  // Always show the consent screen. Someone who linked the WRONG Discord
  // account (a personal one instead of the work one) must be able to fix it;
  // `prompt=none` would silently re-link the same account forever.
  url.searchParams.set("prompt", "consent");

  return NextResponse.redirect(url.toString());
}
