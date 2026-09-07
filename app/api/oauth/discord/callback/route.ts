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
import { verifyBrandOAuthState } from "@/lib/messaging/oauth-state";
import { saveDiscordConnection } from "@/lib/messaging/connect";
import { httpRequest } from "@/lib/messaging/http";
import { appUrl } from "@/lib/email/app-url";

export const runtime = "nodejs";

function settingsRedirect(baseUrl: string, status: string): NextResponse {
  return NextResponse.redirect(`${baseUrl}/brand/settings?discord=${status}`);
}

/** Prisma's unique-constraint code, duck-typed (same shape as the sibling routes). */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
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
  const clientId = process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APP_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;
  if (!botToken || !clientId || !clientSecret) {
    // ⚠️ THE CLIENT CREDENTIALS ARE NOW LOAD-BEARING, not decorative. Without
    // them the grant cannot be verified, and an unverifiable grant is refused —
    // it does NOT degrade to trusting the query string, which is what the old
    // `if (!clientId || !clientSecret) return;` early-exit amounted to.
    console.error(
      "[oauth/discord/callback] Discord is not fully configured (bot token / client credentials)",
    );
    return settingsRedirect(baseUrl, "not_configured");
  }

  // ── VERIFY. The grant, or nothing. ─────────────────────────────────────────
  if (!code) return settingsRedirect(baseUrl, "unverified_guild");

  let granted: { id: string; name: string | null };
  try {
    granted = await exchangeDiscordCode(code, baseUrl, clientId, clientSecret);
  } catch (err) {
    // ⚠️ THIS CATCH REFUSES. It exists to turn a throw into a redirect the
    // brand can read, NOT to let an unverified guild through. Anything added
    // here later must keep that property.
    console.error("[oauth/discord/callback] could not verify the granted guild:", err);
    return settingsRedirect(baseUrl, "unverified_guild");
  }

  // The query parameter is a cross-check only. Disagreement means the redirect
  // was edited (or Discord changed shape) — either way, do not guess.
  if (guildId !== granted.id) {
    console.warn(
      `[oauth/discord/callback] guild_id query param (${guildId}) does not match the granted guild (${granted.id}) — refusing`,
    );
    return settingsRedirect(baseUrl, "guild_mismatch");
  }

  try {
    await saveDiscordConnection({
      brandId,
      guildId: granted.id,
      guildName: granted.name,
      botToken,
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      // The DB's unique index on CampaignMessaging.guildId — another org
      // already holds this server. Race-proof where an application pre-check
      // would not be.
      return settingsRedirect(baseUrl, "guild_taken");
    }
    console.error("[oauth/discord/callback] failed to persist connection:", err);
    return settingsRedirect(baseUrl, "save_failed");
  }

  return settingsRedirect(baseUrl, "connected");
}

/**
 * Exchange the bot-install code and return the guild DISCORD says was granted.
 *
 * Throws when the guild cannot be established — the caller must treat that as
 * a refusal. The `guild` object on a `scope=bot` token response is Discord's
 * own record of which server the bot was added to; it is also where the guild
 * NAME comes from now, which is why the separate `GET /guilds/{id}` lookup this
 * replaced is gone: one call, one source of truth, one fewer catch.
 */
async function exchangeDiscordCode(
  code: string,
  baseUrl: string,
  clientId: string,
  clientSecret: string,
): Promise<{ id: string; name: string | null }> {
  const form = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "authorization_code",
    code,
    redirect_uri: `${baseUrl}/api/oauth/discord/callback`,
  });
  const token = await httpRequest<{ guild?: { id?: string; name?: string | null } }>(
    "https://discord.com/api/v10/oauth2/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    },
  );
  const id = token?.guild?.id;
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("Discord's token response named no guild (bot scope missing?)");
  }
  return { id, name: token.guild?.name ?? null };
}
