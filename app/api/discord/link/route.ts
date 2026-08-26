/**
 * /api/discord/link — the USER-FACING read + undo for the Discord identity link.
 *
 * The link is CREATED by the OAuth pair under `/api/oauth/discord/link`, which
 * can only redirect (it is a browser navigation, not a fetch). This route is
 * the other two thirds a UI needs:
 *
 *   GET    — "am I connected, and can I even connect on this deployment?"
 *   DELETE — "I connected the WRONG Discord account; undo it."
 *
 * ═══ WHY UNLINK HAD TO EXIST ═══════════════════════════════════════════════
 * `User.discordUserId` is @unique. A user who authorized with the wrong Discord
 * account was, before this, stuck twice over: their Ripple account pointed at
 * the wrong Discord identity, AND the RIGHT Discord account was permanently
 * unusable, because linking it would hit the unique index and redirect to
 * `?discord=already_linked` forever. Nothing in the tree could clear the column.
 *
 * ═══ CSRF ══════════════════════════════════════════════════════════════════
 * The two verbs have different CSRF stories, and both are the app's existing
 * ones rather than something new:
 *  - The LINK START is a redirect route (`/api/oauth/discord/link`) that mints
 *    an HMAC-signed, purpose-tagged, ten-minute state bound to the session user
 *    (lib/discord/link-state.ts). The callback re-derives the session and
 *    REQUIRES state.userId === session.userId, so a forged or stolen state
 *    cannot bind a Discord account to somebody else's login. That is the same
 *    scheme `lib/messaging/oauth-state.ts` uses for the other OAuth starts.
 *  - DELETE cannot be issued by a cross-site form, an <img>, or a prefetched
 *    link, and a cross-origin fetch would need a CORS preflight this app never
 *    answers — the method itself is the CSRF story, exactly as it is for
 *    `/api/accounts/[id]` and `/api/user/delete`. On top of that, and mirroring
 *    `/api/user/delete`, an explicit `{ confirm: "DISCONNECT" }` body is
 *    required, so an accidental or replayed no-body DELETE is a 400 instead of
 *    silent data loss.
 *
 * ═══ ALWAYS SELF ═══════════════════════════════════════════════════════════
 * Both verbs act on the SESSION user. There is no id in the path or the body,
 * so there is nothing to tamper with and no way to read or clear anybody
 * else's link.
 *
 * ═══ NO TOKENS ═════════════════════════════════════════════════════════════
 * The link flow stores no Discord tokens (see the callback's docblock), so
 * there is nothing token-shaped for this route to return or log. The only
 * secret it touches is DISCORD_BOT_TOKEN, used server-side to turn the stored
 * snowflake into a readable username, and it is never returned or logged.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { httpRequest } from "@/lib/messaging/http";
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The env names the link flow needs. Names only, NEVER values. */
function missingLinkConfig(): string[] {
  const missing: string[] = [];
  if (!process.env.DISCORD_CLIENT_ID && !process.env.DISCORD_APP_ID) {
    missing.push("DISCORD_CLIENT_ID");
  }
  if (!process.env.DISCORD_CLIENT_SECRET) missing.push("DISCORD_CLIENT_SECRET");
  // The start route 503s without it, because it cannot sign the state.
  if (!process.env.NEXTAUTH_SECRET) missing.push("NEXTAUTH_SECRET");
  return missing;
}

/** The shape both verbs answer with, so a client has one type to hold. */
export interface DiscordLinkStatusPayload {
  /** True iff this account has a Discord snowflake on file. */
  readonly linked: boolean;
  /** ISO timestamp of the link, or null. */
  readonly linkedAt: string | null;
  /**
   * The caller's OWN Discord username, when the bot could resolve one. This is
   * what the card shows: a snowflake is not something a person recognizes, so
   * "which of my Discord accounts is this?" cannot be answered by the id alone.
   * Null when the bot token is absent or Discord did not answer.
   */
  readonly discordUsername: string | null;
  /** False when this deployment cannot start the flow at all. */
  readonly configured: boolean;
  /** Which env names are missing when `configured` is false. Never values. */
  readonly missingConfig: readonly string[];
  /** Where a Connect button must navigate. Server-owned so it cannot drift. */
  readonly startPath: string;
}

/**
 * Snowflake -> a readable username, best effort.
 *
 * `GET /users/{id}` with the app's own bot token returns the public profile.
 * Deliberately NON-FATAL: the link is real whether or not Discord answers, so
 * a failure here degrades the card to "Connected" without a name rather than
 * failing the whole status read. Never logs the token or the response body.
 */
async function resolveDiscordUsername(
  discordUserId: string,
): Promise<string | null> {
  const botToken = process.env.DISCORD_BOT_TOKEN;
  if (!botToken) return null;
  try {
    const user = await httpRequest<{
      username?: unknown;
      global_name?: unknown;
    }>(`https://discord.com/api/v10/users/${encodeURIComponent(discordUserId)}`, {
      method: "GET",
      headers: { Authorization: `Bot ${botToken}` },
    });
    // `global_name` is the display name Discord now shows everywhere; `username`
    // is the @handle. Prefer the display name, fall back to the handle.
    for (const candidate of [user?.global_name, user?.username]) {
      if (typeof candidate === "string" && candidate.trim().length > 0) {
        // Cap it: a display name is attacker-controlled text that lands in the
        // page, and 32 is Discord's own maximum.
        return candidate.trim().slice(0, 32);
      }
    }
    return null;
  } catch {
    // No console.error: a missing or invalid bot token would otherwise log on
    // every settings page load, and the card copes with null already.
    return null;
  }
}

async function payload(
  row: { discordUserId: string | null; discordLinkedAt: Date | null } | null,
): Promise<DiscordLinkStatusPayload> {
  const missingConfig = missingLinkConfig();
  return {
    linked: !!row?.discordUserId,
    linkedAt: row?.discordLinkedAt ? row.discordLinkedAt.toISOString() : null,
    discordUsername: row?.discordUserId
      ? await resolveDiscordUsername(row.discordUserId)
      : null,
    configured: missingConfig.length === 0,
    missingConfig,
    startPath: DISCORD_LINK_START_PATH,
  };
}

export async function GET(): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  let row: {
    discordUserId: string | null;
    discordLinkedAt: Date | null;
  } | null = null;
  try {
    row = await prisma.user.findUnique({
      // ALWAYS the session user. No id is read from the request.
      where: { id: userId as string },
      select: { discordUserId: true, discordLinkedAt: true },
    });
  } catch (err) {
    // A DB blip must not render a "Connect" button to someone already linked
    // (they would try to link twice) — 503, and let the card say it could not
    // check rather than assert a state it does not know.
    console.error(
      "[discord/link] failed to read the link state:",
      err instanceof Error ? err.message : "unknown error",
    );
    return NextResponse.json(
      { error: "Could not read your Discord connection" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(await payload(row), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  if ((body as { confirm?: unknown } | null)?.confirm !== "DISCONNECT") {
    return NextResponse.json(
      { error: 'Confirmation required: send { "confirm": "DISCONNECT" }' },
      { status: 400 },
    );
  }

  try {
    await prisma.user.update({
      // ALWAYS the session user. No id is read from the request.
      where: { id: userId as string },
      // Both columns together: `discordLinkedAt` is null iff `discordUserId` is
      // null, and leaving a dangling timestamp would make the card say
      // "Connected on <date>" about a link that is gone.
      data: { discordUserId: null, discordLinkedAt: null },
    });
  } catch (err) {
    console.error(
      "[discord/link] failed to clear the link:",
      err instanceof Error ? err.message : "unknown error",
    );
    return NextResponse.json(
      { error: "Could not disconnect your Discord account" },
      { status: 500 },
    );
  }

  return NextResponse.json(await payload(null), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
