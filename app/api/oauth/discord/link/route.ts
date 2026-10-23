/**
 * GET /api/oauth/discord/link — start the PER-USER Discord identity link.
 *
 * ═══ THIS IS NOT THE EXISTING /api/oauth/discord FLOW ══════════════════════
 * That one is a BRAND BOT INSTALL: `scope=bot`, brand-session-scoped, and it
 * returns a `guild_id` while never revealing who the human is. This one is the
 * opposite — it identifies the SIGNED-IN CREATOR so we can later ask "is this
 * person in our guild?" without making them re-OAuth on every check.
 *
 * ═══ SCOPE: `identify guilds.join` ═════════════════════════════════════════
 * `identify` returns the user's id, username, avatar. With the id in hand, the
 * BOT token answers the membership question server-side
 * (GET /guilds/{guild}/members/{user}).
 *
 * `guilds.join` is what makes CONNECTING one step instead of two. Being paid
 * needs BOTH halves — a link AND a guild membership (lib/discord/membership.ts
 * distinguishes `not_linked` from `not_in_guild`, and the payout gate refuses
 * on either) — and an editor who did one and stopped was silently unpayable.
 * With this scope the callback can PUT the person into the guild on their
 * behalf, so one button does both. The consent screen gains a second line
 * ("join a server on your behalf"); owner-approved, 2026-08-28.
 *
 * ⚠️ THE JOIN IS BEST EFFORT AND THE LINK IS NOT. See the callback: a Discord
 * outage or a missing bot permission must never cost the editor their link.
 *
 * Deliberately NOT requested:
 *   - `email`  — we already have their email; asking again is a scarier consent
 *                screen for zero gain.
 *   - `guilds` — lists EVERY server the person is in. We need one bit about ONE
 *                server, so this is a large, unnecessary privacy ask.
 *   - `guilds.members.read` — would let us read the membership with the USER's
 *                token, but that token expires, so the check would degrade into
 *                a re-auth prompt exactly when the creator wants to work.
 *
 * Fail-closed on config: without DISCORD_CLIENT_ID there is nothing to
 * redirect to, so this answers with a clear JSON error rather than sending the
 * creator to a Discord page that 400s.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { createDiscordLinkState } from "@/lib/discord/link-state";
import { discordLinkClientId } from "@/lib/discord/community-config";
import { appUrl } from "@/lib/email/app-url";

export const runtime = "nodejs";

/**
 * WHERE A FINISHED LINK MAY LAND — AN ALLOWLIST, NOT A REDIRECT PARAM.
 *
 * Owner, 2026-08-27: *"joining the discord should be in their settings too"*.
 * Once /editor/settings can ALSO start the link, the callback's hard-coded
 * `EDITOR_LANDING = "/editor/onboarding"` bounces an editor who connected from
 * Settings onto a page they did not ask for. So the origin rides along, signed.
 *
 * ⚠️ IT IS ALLOWLISTED **HERE**, BEFORE IT IS SIGNED. The callback reads the
 * value verbatim and redirects to it, so the only thing standing between this
 * and an open redirect is that nothing outside this list is ever signed. Adding
 * a wildcard, a prefix match, or "any same-origin path" to this constant
 * re-opens it. Anything not on the list is DROPPED (not refused) — the caller
 * simply gets the role default.
 */
const DISCORD_LINK_RETURN_PATHS: readonly string[] = [
  "/settings",
  "/editor/settings",
  "/editor/onboarding",
];

function allowedReturnTo(raw: string | null): string | null {
  return raw !== null && DISCORD_LINK_RETURN_PATHS.includes(raw) ? raw : null;
}

/** The exact redirect URI registered in the Discord app's OAuth2 -> Redirects. */
function discordLinkRedirectUri(): string {
  // appUrl() applies the canonical prod domain fallback and strips trailing
  // slashes, so this ALWAYS equals the registered URI — the same reasoning
  // (and the same helper) as the brand bot-install flow, which was broken once
  // by a raw NEXTAUTH_URL with a trailing slash.
  return `${appUrl()}/api/oauth/discord/link/callback`;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  // ⛔ AN ACT-AS ADMIN MAY READ AS THE TARGET AND MUST NEVER WRITE THE TARGET'S
  // IDENTITY. `requireSession()` serves the IMPERSONATED user's id
  // (lib/session.ts), so without this the admin's click landed on the
  // CREATOR's row. `discordUserId` gates the creator's auto-editing, their
  // /paid channel resolution and their claim/withdrawal eligibility, so
  // clearing it silently revokes all three — and the OAuth start route under
  // the same session mints a link state in the creator's name, letting the
  // ADMIN's own Discord snowflake be claimed onto the creator's row. 106 route
  // files under app/api already carry this guard.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // Shared with the settings card's "is this even switched on?" check
  // (lib/discord/community-config.ts) so the card can never offer a Connect
  // button that lands here on a 503.
  const clientId = discordLinkClientId();
  if (!clientId) {
    return NextResponse.json(
      { error: "Discord linking is not configured (DISCORD_CLIENT_ID)" },
      { status: 503 },
    );
  }

  let state: string;
  try {
    state = createDiscordLinkState(
      userId as string,
      allowedReturnTo(new URL(req.url).searchParams.get("returnTo")),
    );
  } catch {
    // NEXTAUTH_SECRET missing — cannot sign, so cannot safely start the flow.
    return NextResponse.json(
      { error: "Discord linking is not configured (NEXTAUTH_SECRET)" },
      { status: 503 },
    );
  }

  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  // `identify` = who you are; `guilds.join` = we may add you to OUR server, in
  // this same click. Space separated, per the OAuth2 spec.
  url.searchParams.set("scope", "identify guilds.join");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", discordLinkRedirectUri());
  url.searchParams.set("state", state);
  // Always show the consent screen: a creator who linked the WRONG Discord
  // account must be able to fix it, and `prompt=none` would silently re-link
  // the same one forever.
  url.searchParams.set("prompt", "consent");

  return NextResponse.redirect(url.toString());
}
