/**
 * /api/discord/link — the CREATOR-FACING read + undo for the identity link.
 *
 * The link is CREATED by the OAuth pair under `/api/oauth/discord/link`, which
 * can only redirect (it is a browser navigation, not a fetch). This route is
 * the other two thirds a UI needs and the backend lane deliberately did not
 * build:
 *
 *   GET    — "am I connected, and can I even connect on this deployment?"
 *   DELETE — "I connected the WRONG Discord account; undo it."
 *
 * ═══ WHY UNLINK HAD TO EXIST ═══════════════════════════════════════════════
 * `User.discordUserId` is @unique. A creator who authorised with the wrong
 * Discord account was, before this, stuck twice over: their Ripple account
 * pointed at an account that is not in the guild, AND the RIGHT Discord
 * account was permanently unusable, because linking it would hit the unique
 * index and redirect to `?discord=already_linked` forever. There was no
 * operation anywhere in the tree that could clear the column.
 *
 * ═══ WHY DELETE, AND WHY A CONFIRM BODY ════════════════════════════════════
 * DELETE cannot be issued by a cross-site form, an <img>, or a prefetched
 * link, and a cross-origin fetch would need a CORS preflight this app never
 * answers — so the method itself is the CSRF story, exactly as it is for
 * `/api/accounts/[id]` and `/api/user/delete`. On top of that, and mirroring
 * `/api/user/delete`, an explicit `{ confirm: "DISCONNECT" }` body is required:
 * it makes an accidental or replayed no-body DELETE a 400 instead of a silent
 * data loss, and it pairs with the UI's two-step confirmation rather than
 * standing in for it.
 *
 * ═══ ALWAYS SELF ═══════════════════════════════════════════════════════════
 * Both verbs act on the SESSION user. There is no id in the path or the body,
 * so there is nothing to tamper with and no way to read or clear anybody
 * else's link.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  isDiscordLinkConfigured,
  missingDiscordLinkEnvVars,
} from "@/lib/discord/community-config";
import { clearDiscordMembershipCache } from "@/lib/discord/membership";
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The shape both verbs answer with, so a client has one type to hold. */
export interface DiscordLinkStatusPayload {
  /** True iff this account has a Discord snowflake on file. */
  readonly linked: boolean;
  /** ISO timestamp of the link, or null. */
  readonly linkedAt: string | null;
  /**
   * The linked Discord snowflake — the caller's OWN, and the only way a
   * creator can tell WHICH of their Discord accounts is attached (the exact
   * situation unlink exists for). Never anybody else's.
   */
  readonly discordUserId: string | null;
  /** False when this deployment cannot start the flow at all. */
  readonly configured: boolean;
  /** Which env names are missing when `configured` is false. Never values. */
  readonly missingConfig: readonly string[];
  /** Where a Connect button must navigate. Server-owned so it cannot drift. */
  readonly startPath: string;
}

function payload(
  row: { discordUserId: string | null; discordLinkedAt: Date | null } | null,
): DiscordLinkStatusPayload {
  const missingConfig = missingDiscordLinkEnvVars();
  return {
    linked: !!row?.discordUserId,
    linkedAt: row?.discordLinkedAt ? row.discordLinkedAt.toISOString() : null,
    discordUserId: row?.discordUserId ?? null,
    configured: missingConfig.length === 0,
    missingConfig,
    startPath: DISCORD_LINK_START_PATH,
  };
}

export async function GET(): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  let row: { discordUserId: string | null; discordLinkedAt: Date | null } | null = null;
  try {
    row = await prisma.user.findUnique({
      where: { id: userId as string },
      select: { discordUserId: true, discordLinkedAt: true },
    });
  } catch (err) {
    // A DB blip must not render a "Connect" button to someone already linked
    // (they would link twice) — 503 and let the card say it could not check.
    console.error(
      "[discord/link] failed to read the link state:",
      err instanceof Error ? err.message : "unknown error",
    );
    return NextResponse.json(
      { error: "Could not read your Discord connection" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(payload(row), {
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
      where: { id: userId as string },
      // Both columns together: `discordLinkedAt` is documented as null iff
      // `discordUserId` is null, and leaving a dangling timestamp would make
      // the card say "connected on <date>" about a link that is gone.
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

  // The membership cache is keyed on (guild, DISCORD user id), so a stale
  // `member: true` for the account we just detached would otherwise keep the
  // auto-editing gate open for up to five minutes after an unlink.
  clearDiscordMembershipCache();

  return NextResponse.json(payload(null), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
