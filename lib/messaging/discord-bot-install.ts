/**
 * The verify-and-save half of the Discord bot-install callback, shared by the
 * brand flow and the community "Inspo channel" flow
 * (app/api/oauth/discord/callback/route.ts). Both arrive at the SAME callback
 * URL, so no second redirect URI has to be registered in the Discord portal.
 * The caller resolves its own session and verifies its own state first; this
 * runs only after that, with the org id the caller proved.
 *
 * Every rule here moved verbatim from the callback route. The two that matter:
 *
 *   - `guild_id` on the callback URL is typed by whoever holds the browser. The
 *     guild Discord's TOKEN RESPONSE names is the only one bound; the query
 *     param is a cross-check, and disagreement is a refusal.
 *   - FAIL CLOSED. If the grant cannot be verified (no code, no client
 *     credentials, Discord unreachable, no guild in the response), nothing is
 *     saved. Binding a guild decides which org may post into whose server.
 *
 * The bot token stored is the app's own DISCORD_BOT_TOKEN (one bot identity
 * across guilds), AES-encrypted by saveDiscordConnection.
 */
import { saveDiscordConnection } from "@/lib/messaging/connect";
import { httpRequest } from "@/lib/messaging/http";

/** Where the install ended. Each is a `?discord=` / `?inspo=` value. */
export type DiscordInstallStatus =
  | "connected"
  | "no_guild"
  | "not_configured"
  | "unverified_guild"
  | "guild_mismatch"
  | "guild_taken"
  | "save_failed";

/** The ONE redirect URI both install flows use. Must equal the URI registered
 *  in the Discord app's OAuth2 → Redirects, and the token exchange must send
 *  the same value. */
export function discordInstallRedirectUri(baseUrl: string): string {
  return `${baseUrl}/api/oauth/discord/callback`;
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

/** Verify the grant in `searchParams` and store the connection on `orgId`. */
export async function completeDiscordBotInstall(
  orgId: string,
  searchParams: URLSearchParams,
  baseUrl: string,
): Promise<DiscordInstallStatus> {
  const code = searchParams.get("code");
  const guildId = searchParams.get("guild_id");
  if (!guildId) return "no_guild";

  const botToken = process.env.DISCORD_BOT_TOKEN;
  const clientId = process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APP_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;
  if (!botToken || !clientId || !clientSecret) {
    // ⚠️ THE CLIENT CREDENTIALS ARE LOAD-BEARING. Without them the grant cannot
    // be verified, and an unverifiable grant is refused — it does NOT degrade to
    // trusting the query string.
    console.error(
      "[oauth/discord/callback] Discord is not fully configured (bot token / client credentials)",
    );
    return "not_configured";
  }

  // ── VERIFY. The grant, or nothing. ─────────────────────────────────────────
  if (!code) return "unverified_guild";

  let granted: { id: string; name: string | null };
  try {
    granted = await exchangeDiscordCode(code, baseUrl, clientId, clientSecret);
  } catch (err) {
    // ⚠️ THIS CATCH REFUSES. It turns a throw into a status the user can read,
    // NOT a way to let an unverified guild through.
    console.error("[oauth/discord/callback] could not verify the granted guild:", err);
    return "unverified_guild";
  }

  // The query parameter is a cross-check only. Disagreement means the redirect
  // was edited (or Discord changed shape) — either way, do not guess.
  if (guildId !== granted.id) {
    console.warn(
      `[oauth/discord/callback] guild_id query param (${guildId}) does not match the granted guild (${granted.id}) — refusing`,
    );
    return "guild_mismatch";
  }

  try {
    await saveDiscordConnection({
      brandId: orgId,
      guildId: granted.id,
      guildName: granted.name,
      botToken,
    });
  } catch (err) {
    // The DB's unique index on CampaignMessaging.guildId: another org already
    // holds this server. Race-proof where an application pre-check is not.
    if (isUniqueViolation(err)) return "guild_taken";
    console.error("[oauth/discord/callback] failed to persist connection:", err);
    return "save_failed";
  }
  return "connected";
}

/**
 * Exchange the bot-install code and return the guild DISCORD says was granted.
 * Throws when the guild cannot be established — the caller treats that as a
 * refusal. The `guild` object on a `scope=bot` token response is Discord's own
 * record of which server the bot was added to, and the source of its name.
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
    redirect_uri: discordInstallRedirectUri(baseUrl),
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
