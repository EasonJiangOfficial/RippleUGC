/**
 * Manual Discord server setup — Auto Feedback (brand-only).
 *
 *   GET  /api/brand/messaging/discord/manual
 *          → { configured, inviteUrl, connection } — the bot-install link
 *            (server-built; the client never needs the client id), whether the
 *            Discord env is present at all, and the brand's current connection.
 *   POST /api/brand/messaging/discord/manual
 *          body { guildId, defaultChannelId? } → verify + persist the brand's
 *          Discord server WITHOUT the OAuth flow: the brand invites the Ripple
 *          bot via the invite link, then pastes their server ID here.
 *
 * Verification (Discord HTTP API v10, Bot auth — confirmed against the current
 * docs): `GET /guilds/{id}` must answer 200 (the bot is a member; 403/404 ⇒ it
 * isn't ⇒ 422 + inviteUrl with the guild preselected). An optional default
 * channel must answer 200 on `GET /channels/{id}`, belong to the SAME guild
 * (`guild_id`), and be text-capable (type 0 GUILD_TEXT / 5 GUILD_ANNOUNCEMENT).
 *
 * ═══ ⛔ THE BOT BEING IN A SERVER IS NOT PROOF THE CALLER OWNS IT ═══════════
 * ONE static bot serves EVERY guild, so `GET /guilds/{id}` answering 200 is
 * true of every server the bot has ever been invited to — the Ripple community
 * server included. Until 2026-08-15 that 200 was the whole check, which meant
 * any authenticated brand could paste any server id they could read off
 * Discord's UI and take the binding. That binding is what
 * lib/discord/commands/guild-org.ts reads to decide whose roster a slash
 * command writes to, and what lib/community/discord-digest.ts reads to pick
 * which channel a creator's private digest lands in — so the claim had to
 * become provable, not merely plausible.
 *
 * The proof available from a bot token is `owner_id` on the guild object: the
 * caller must have LINKED (via /api/oauth/discord/link) the Discord account
 * that owns the server. No link, no `owner_id`, or a mismatch ⇒ 403 and
 * nothing is written. FAIL CLOSED — an authorisation question we cannot answer
 * is answered "no", because being wrong here hands one user another user's
 * private channels. (The creator JOIN gate deliberately fails OPEN; it is
 * protecting a user from OUR outage, not from another user.)
 *
 * ponytail: owner-only. A guild ADMINISTRATOR who is not the owner must use
 * the OAuth flow (/api/oauth/discord), whose grant proves the same thing.
 * Accepting admins here would mean fetching the member, their roles, and
 * resolving the permission bitfield — three calls to widen an authorisation
 * check, for a case the existing flow already covers.
 *
 * Authorization (IDOR-safe): requireBrandSession resolves the brandId
 * server-side (creator ⇒ 403) and saveDiscordConnection keys the row on the
 * brand's OWN master campaign — request data can never pick the target brand.
 *
 * Security: the STATIC env DISCORD_BOT_TOKEN is encrypted by
 * saveDiscordConnection (lib/encrypt) before it touches the DB — the same path
 * the OAuth callback uses — and is NEVER logged or echoed in a response. All
 * input is validated at the boundary (snowflake regex, trim, type checks).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { saveDiscordConnection, removeDiscordConnection } from "@/lib/messaging/connect";
import { httpRequest, MessagingApiError } from "@/lib/messaging/http";

export const runtime = "nodejs";

/** Discord HTTP API base (v10) — same as lib/messaging/discord.ts. */
const DISCORD_API = "https://discord.com/api/v10";

/** Same permissions integer as the OAuth start route (app/api/oauth/discord). */
const BOT_PERMISSIONS = "19456";

/**
 * Same scope as the OAuth start route (app/api/oauth/discord) — `bot` joins
 * the guild, `applications.commands` registers its slash commands. Dropping
 * either reproduces the 2026-08-10 bug: the bot posts fine but the command
 * picker is empty. Encoded by hand where used below (%20, per Discord's docs)
 * rather than via URLSearchParams.set(), which encodes the space as `+`.
 */
const DISCORD_BOT_SCOPE = "bot applications.commands";

/** Discord snowflake: 17–20 digits. */
const SNOWFLAKE_RE = /^\d{17,20}$/;

/** Channel types the dispatcher can post to: 0 GUILD_TEXT, 5 GUILD_ANNOUNCEMENT. */
const POSTABLE_CHANNEL_TYPES = new Set([0, 5]);

/**
 * Build the bot-install URL (optionally preselecting a guild), or null when the
 * client id env is missing. Mirrors app/api/oauth/discord/route.ts.
 */
function buildInviteUrl(guildId?: string): string | null {
  const clientId = process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APP_ID;
  if (!clientId) return null;

  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("permissions", BOT_PERMISSIONS);
  if (guildId) url.searchParams.set("guild_id", guildId);
  // Appended by hand (not .set()) so the space is %20, not URLSearchParams' `+`.
  return `${url.toString()}&scope=${encodeURIComponent(DISCORD_BOT_SCOPE)}`;
}

/** Strip whitespace and surrounding quotes/backticks from a pasted id. */
function stripIdDecorations(raw: string): string {
  return raw.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
}

/** Clean a pasted id and validate the snowflake shape. Null ⇒ invalid. */
function sanitizeSnowflake(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = stripIdDecorations(raw);
  return SNOWFLAKE_RE.test(cleaned) ? cleaned : null;
}

function jsonError(
  status: number,
  error: string,
  extra?: Record<string, unknown>,
): NextResponse {
  return NextResponse.json({ error, ...extra }, { status });
}

export async function GET(): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const inviteUrl = buildInviteUrl();
  const configured = inviteUrl !== null && !!process.env.DISCORD_BOT_TOKEN;

  // Brand-scoped lookup (master campaign) — same scoping as the channel routes.
  const row = await prisma.campaignMessaging
    .findFirst({
      where: { platform: "DISCORD", campaign: { brandId, userId: brandId } },
      select: { guildId: true, guildName: true, channelId: true },
    })
    .catch(() => null);

  const connection = row?.guildId
    ? { guildId: row.guildId, guildName: row.guildName, channelId: row.channelId }
    : null;

  return NextResponse.json({ configured, inviteUrl, connection });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  // ── Boundary validation ────────────────────────────────────────────────────
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError(400, "Invalid JSON body");
  }
  if (typeof body !== "object" || body === null) {
    return jsonError(400, "Invalid JSON body");
  }
  const { guildId: rawGuildId, defaultChannelId: rawChannelId } = body as {
    guildId?: unknown;
    defaultChannelId?: unknown;
  };

  const guildId = sanitizeSnowflake(rawGuildId);
  if (!guildId) {
    return jsonError(
      400,
      "Server ID must be a 17 to 20 digit Discord ID. In Discord: Settings → Advanced → enable Developer Mode, then right-click your server → Copy Server ID.",
    );
  }

  // The default channel is optional: absent / null / blank-after-trim all mean
  // "no fallback channel". Anything else must be a valid snowflake.
  let channelId: string | null = null;
  const channelBlank =
    rawChannelId == null ||
    (typeof rawChannelId === "string" && stripIdDecorations(rawChannelId) === "");
  if (!channelBlank) {
    channelId = sanitizeSnowflake(rawChannelId);
    if (!channelId) {
      return jsonError(
        400,
        "Default channel ID must be a 17 to 20 digit Discord ID (right-click the channel → Copy Channel ID), or leave it blank.",
      );
    }
  }

  const botToken = process.env.DISCORD_BOT_TOKEN;
  if (!botToken) {
    console.error("[messaging/discord/manual] DISCORD_BOT_TOKEN is not configured");
    return jsonError(
      500,
      "Discord isn't configured on this server yet. Contact support.",
    );
  }

  // ── 1. The bot must actually be IN the guild ──────────────────────────────
  let guildName: string | null = null;
  let guildOwnerId: string | null = null;
  try {
    const guild = await httpRequest<{ name?: string; owner_id?: string }>(
      `${DISCORD_API}/guilds/${guildId}`,
      { method: "GET", headers: { Authorization: `Bot ${botToken}` } },
    );
    guildName = guild?.name ?? null;
    guildOwnerId = typeof guild?.owner_id === "string" ? guild.owner_id : null;
  } catch (err) {
    return guildVerificationError(err, guildId);
  }

  // ── 1b. …AND THE CALLER MUST OWN IT. See the header: step 1 alone is true
  //        of every guild the shared bot is in, so on its own it authorises a
  //        cross-tenant takeover. Refuses BEFORE the channel check so a probe
  //        cannot use the channel responses to map somebody else's server.
  const linked = await prisma.user.findUnique({
    where: { id: brandId },
    select: { discordUserId: true },
  });
  if (!linked?.discordUserId || !guildOwnerId || guildOwnerId !== linked.discordUserId) {
    // ONE message for "not linked", "no owner_id" and "not the owner" — the
    // caller may be probing, and a reply that split the cases would tell them
    // which half to work on. It never confirms who the real owner is.
    return jsonError(
      403,
      "Only the person who OWNS that Discord server can connect it, from the Ripple account whose Discord is linked to them. Link your Discord in Settings and try again, or have the server's owner connect it.",
    );
  }

  // ── 2. The optional default channel must be a text channel of THAT guild ──
  let channelName: string | null = null;
  if (channelId) {
    let channel: { guild_id?: string; type?: number; name?: string | null };
    try {
      channel = await httpRequest<{
        guild_id?: string;
        type?: number;
        name?: string | null;
      }>(`${DISCORD_API}/channels/${channelId}`, {
        method: "GET",
        headers: { Authorization: `Bot ${botToken}` },
      });
    } catch (err) {
      return channelVerificationError(err);
    }
    if (channel?.guild_id !== guildId) {
      return jsonError(
        422,
        "That channel belongs to a different server. Pick a channel in the server you entered above.",
      );
    }
    if (typeof channel.type !== "number" || !POSTABLE_CHANNEL_TYPES.has(channel.type)) {
      return jsonError(
        422,
        "That channel isn't a text channel. Pick a text or announcement channel.",
      );
    }
    channelName = channel.name ?? null;
  }

  // ── 3. Persist (token encrypted inside saveDiscordConnection, never logged) ─
  try {
    await saveDiscordConnection({
      brandId,
      guildId,
      guildName,
      botToken,
      channelId, // null clears a stale fallback when the brand changes server
      channelName,
    });
  } catch (err) {
    if (
      typeof err === "object" &&
      err !== null &&
      (err as { code?: unknown }).code === "P2002"
    ) {
      // The unique index on CampaignMessaging.guildId. Reachable even with the
      // ownership check above (guild ownership transfers, and two requests can
      // race), which is exactly why the constraint lives in the database.
      return jsonError(
        409,
        "That Discord server is already connected to another Ripple account. Disconnect it there first.",
      );
    }
    console.error("[messaging/discord/manual] failed to persist connection:", err);
    return jsonError(500, "Couldn't save the connection. Please try again.");
  }

  return NextResponse.json({ ok: true, guildId, guildName, channelId });
}

/**
 * DELETE /api/brand/messaging/discord/manual — disconnect the brand's Discord.
 *
 * Drops the DISCORD CampaignMessaging row (and its per-creator channel mappings,
 * via cascade) for the brand's OWN master campaign. Same IDOR-safe org
 * resolution as GET/POST: requireBrandSession pins the brandId server-side.
 * Idempotent — disconnecting an already-disconnected brand still returns 200.
 */
export async function DELETE(): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  try {
    const { removed } = await removeDiscordConnection(brandId);
    return NextResponse.json({ ok: true, removed });
  } catch (err) {
    console.error("[messaging/discord/manual] failed to disconnect:", err);
    return jsonError(500, "Couldn't disconnect Discord. Please try again.");
  }
}

/** Map a failed GET /guilds/{id} to a user-facing response (token never echoed). */
function guildVerificationError(err: unknown, guildId: string): NextResponse {
  if (err instanceof MessagingApiError && (err.status === 403 || err.status === 404)) {
    // The bot can't see the guild ⇒ it hasn't been invited (or the id is wrong).
    return jsonError(
      422,
      "The Ripple bot isn't in that server yet. Invite it first, then save again, and double-check the server ID.",
      { inviteUrl: buildInviteUrl(guildId) },
    );
  }
  if (err instanceof MessagingApiError && err.status === 401) {
    console.error("[messaging/discord/manual] Discord rejected the bot token (401)");
    return jsonError(500, "Discord rejected the bot credentials. Contact support.");
  }
  console.error("[messaging/discord/manual] guild verification failed:", err);
  return jsonError(502, "Couldn't reach Discord to verify the server. Please try again.");
}

/** Map a failed GET /channels/{id} to a user-facing response (token never echoed). */
function channelVerificationError(err: unknown): NextResponse {
  if (err instanceof MessagingApiError && (err.status === 403 || err.status === 404)) {
    return jsonError(
      422,
      "The bot can't see that channel. Double-check the channel ID and make sure the bot has access to it.",
    );
  }
  if (err instanceof MessagingApiError && err.status === 401) {
    console.error("[messaging/discord/manual] Discord rejected the bot token (401)");
    return jsonError(500, "Discord rejected the bot credentials. Contact support.");
  }
  console.error("[messaging/discord/manual] channel verification failed:", err);
  return jsonError(502, "Couldn't reach Discord to verify the channel. Please try again.");
}
