/**
 * GET /api/oauth/discord/callback — finish the Discord bot-install flow.
 *
 * Discord redirects here with `code`, `guild_id`, and our signed `state`. We:
 *   1. requireBrandSession (brand-only) + verify the signed state's brandId
 *      MATCHES the session brand (defense-in-depth IDOR guard).
 *   2. Exchange the `code` and take the guild THE GRANT NAMES — see below.
 *   3. Store the brand's connection — encrypting the STATIC DISCORD_BOT_TOKEN
 *      (one bot serves many guilds) onto the brand's master CampaignMessaging.
 *
 * Steps 2-3 live in lib/messaging/discord-bot-install.ts, shared with the
 * community "Inspo channel" branch (lib/community/inspo-install.ts), which
 * arrives here with its own signed, user-bound state and lands on /settings.
 *
 * ═══ ⛔ `guild_id` IS ATTACKER-CONTROLLED. THE GRANT IS NOT. ════════════════
 * This callback is a URL the user's OWN BROWSER follows, so every query
 * parameter on it is typed by whoever is sitting at the keyboard. Until
 * 2026-08-15 the raw `guild_id` was what got persisted, and the only two calls
 * that could have contradicted it were each wrapped in a `catch` that logged
 * "non-fatal" and carried on. An ordinary authenticated brand could therefore
 * install the bot into a throwaway server, rewrite `guild_id` to somebody
 * else's guild, and own that binding — which is what
 * lib/discord/commands/guild-org.ts reads to decide whose roster a `/remind`
 * or `/note` writes to, and what lib/community/discord-digest.ts reads to pick
 * the channel a creator's private digest is posted into. Claiming the Ripple
 * community guild that way makes every creator's private support and editor
 * channel addressable.
 *
 * Discord's bot-authorization token response carries a `guild` object naming
 * the server the install actually happened in. That is the only statement here
 * the caller cannot forge, so it is the only one we bind. `guild_id` is kept
 * ONLY as a cross-check: disagreement is a refusal, never a preference.
 *
 * ═══ FAIL CLOSED, AND WHY THAT IS NOT INCONSISTENT ═════════════════════════
 * If the exchange cannot be performed — no code, no client credentials,
 * Discord unreachable, or a response with no guild in it — we REFUSE and
 * persist nothing. Binding a guild is an AUTHORISATION decision: it decides
 * which org may address which people's private channels, so "we could not
 * check" must read as "no". Compare lib/discord/creator-join-gate.ts, which
 * deliberately fails OPEN on a Discord outage: that gate decides whether to
 * inconvenience a user because OUR dependency is down, and the cost of being
 * wrong falls on us. Here the cost of being wrong falls on a DIFFERENT USER.
 * Fail open to protect a user from our outage; fail closed to protect a user
 * from another user.
 *
 * The bot token we store is the app's own bot token (DISCORD_BOT_TOKEN), NOT a
 * per-user OAuth token — Discord's bot model is one bot identity across guilds.
 * Encrypting + scoping it per-brand keeps the connection row uniform with Slack
 * and lets the dispatcher decrypt the same way regardless of platform.
 *
 * Required env: DISCORD_BOT_TOKEN, DISCORD_CLIENT_ID/SECRET, NEXTAUTH_URL.
 * Missing creds ⇒ a clear redirect with an error, never a crash — and never a
 * connection.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { oauthStateKind, verifyBrandOAuthState } from "@/lib/messaging/oauth-state";
import { completeDiscordBotInstall } from "@/lib/messaging/discord-bot-install";
import { finishCommunityDiscordInstall } from "@/lib/community/inspo-install";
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

  // The community "Inspo channel" install shares this URL (no second redirect
  // URI to register). The kind is only a routing hint: that branch resolves a
  // COMMUNITY leader session and verifies the state's signature, org and user
  // itself, and this branch refuses a community state outright.
  if (oauthStateKind(searchParams.get("state")) === "community") {
    return finishCommunityDiscordInstall(req, searchParams, baseUrl);
  }

  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const errorParam = searchParams.get("error");
  if (errorParam) return settingsRedirect(baseUrl, "denied");

  // Verify the signed state and bind it to THIS brand (CSRF + IDOR).
  const stateBrandId = verifyBrandOAuthState(searchParams.get("state"));
  if (!stateBrandId || stateBrandId !== brandId) {
    return settingsRedirect(baseUrl, "invalid_state");
  }

  return settingsRedirect(baseUrl, await completeDiscordBotInstall(brandId, searchParams, baseUrl));
}
