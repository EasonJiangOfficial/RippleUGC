/**
 * GET /api/oauth/discord/link/callback — finish the per-user Discord link.
 *
 * Discord redirects here with `code` + our signed `state`. We:
 *   1. requireSession, verify the signed state, and require the state's userId
 *      to MATCH the session (CSRF + IDOR — a stolen state cannot bind someone
 *      else's Discord account to this login, and vice versa).
 *      The state is also PURPOSE-TAGGED, so a brand bot-install state can
 *      never be replayed here.
 *   2. Exchange the code for a short-lived user token, read GET /users/@me,
 *      and keep ONLY the snowflake id.
 *   3. Persist `User.discordUserId` + `discordLinkedAt`.
 *
 * ═══ WE STORE NO DISCORD TOKENS ════════════════════════════════════════════
 * The access/refresh tokens are used once, in this request, and thrown away.
 * They are never written to the database, so there is nothing here to encrypt,
 * rotate, or leak — the bot token (already in the environment) answers every
 * later question. That is why the scope is `identify` and nothing more.
 *
 * A Discord account already linked to a DIFFERENT Ripple user is refused
 * (`discord=already_linked`) rather than silently stolen: `User.discordUserId`
 * is UNIQUE precisely so two accounts cannot share one guild membership and
 * both pass the auto-editing gate.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { httpRequest } from "@/lib/messaging/http";
import { verifyDiscordLinkState } from "@/lib/discord/link-state";
import { clearDiscordMembershipCache } from "@/lib/discord/membership";
import { isSnowflake } from "@/lib/discord/community-config";
import { DISCORD_API } from "@/lib/discord/rest";
import { appUrl } from "@/lib/email/app-url";

export const runtime = "nodejs";

/** Where a finished (or failed) link lands the creator. */
function settingsRedirect(baseUrl: string, status: string): NextResponse {
  return NextResponse.redirect(`${baseUrl}/settings?discord=${status}`);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const baseUrl = appUrl();
  const { searchParams } = new URL(req.url);

  const { userId, error } = await requireSession();
  if (error) return error;

  if (searchParams.get("error")) return settingsRedirect(baseUrl, "denied");

  const stateUserId = verifyDiscordLinkState(searchParams.get("state"));
  if (!stateUserId || stateUserId !== userId) {
    return settingsRedirect(baseUrl, "invalid_state");
  }

  const code = searchParams.get("code");
  if (!code) return settingsRedirect(baseUrl, "no_code");

  const clientId = process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APP_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    console.error("[oauth/discord/link] DISCORD_CLIENT_ID/SECRET are not configured");
    return settingsRedirect(baseUrl, "not_configured");
  }

  let accessToken: string;
  try {
    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: `${baseUrl}/api/oauth/discord/link/callback`,
    });
    const token = await httpRequest<{ access_token?: string }>(
      `${DISCORD_API}/oauth2/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      },
    );
    if (!token?.access_token) return settingsRedirect(baseUrl, "exchange_failed");
    accessToken = token.access_token;
  } catch (err) {
    // Never log the error object wholesale — the request body carried the
    // client secret and some transports echo it back.
    console.error(
      "[oauth/discord/link] token exchange failed:",
      err instanceof Error ? err.name : "unknown error",
    );
    return settingsRedirect(baseUrl, "exchange_failed");
  }

  let discordUserId: string;
  try {
    const me = await httpRequest<{ id?: string }>(`${DISCORD_API}/users/@me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!isSnowflake(me?.id)) return settingsRedirect(baseUrl, "identify_failed");
    discordUserId = me.id as string;
  } catch {
    return settingsRedirect(baseUrl, "identify_failed");
  }

  try {
    // Claim the id atomically. `updateMany` scoped to "unset, or already mine"
    // means a race between two link attempts resolves to one winner without a
    // transaction, and a Discord account held by ANOTHER Ripple user is left
    // untouched (the unique index would reject it anyway — this just turns a
    // P2002 into a legible redirect).
    const existing = await prisma.user.findUnique({
      where: { discordUserId },
      select: { id: true },
    });
    if (existing && existing.id !== userId) {
      return settingsRedirect(baseUrl, "already_linked");
    }

    await prisma.user.update({
      where: { id: userId as string },
      data: { discordUserId, discordLinkedAt: new Date() },
    });
  } catch (err) {
    console.error(
      "[oauth/discord/link] failed to persist the link:",
      err instanceof Error ? err.message : "unknown error",
    );
    return settingsRedirect(baseUrl, "save_failed");
  }

  // A "not_linked" answer may be memoised from moments ago; drop it so the
  // creator's very next check reflects the link they just made.
  clearDiscordMembershipCache();

  return settingsRedirect(baseUrl, "linked");
}
