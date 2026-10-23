import { withDiscordIdentityLock } from "@/lib/discord/identity-lock";
/**
 * /api/discord/link — the USER-FACING read + undo for the Discord identity link.
 *
 * The link is CREATED by the OAuth pair under `/api/oauth/discord/link`, which
 * can only redirect (it is a browser navigation, not a fetch). This route is
 * the other two thirds a UI needs:
 *
 *   GET    — "am I connected, am I in the server, and can I even connect on
 *              this deployment?" Both halves, because the payout gate needs both.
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
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { httpRequest } from "@/lib/messaging/http";
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";
import {
  checkDiscordMembershipForDiscordUser,
  type MembershipReason,
} from "@/lib/discord/membership";
import { toEditorPayoutGate } from "@/lib/discord/payout-gate";
import { getDiscordMembershipConfig } from "@/lib/discord/community-config";
import { DISCORD_ACCESS_USER_SELECT, losesDiscordAccess } from "@/lib/discord/free-tier-access";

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
  /**
   * ─── THE OTHER HALF ────────────────────────────────────────────────────────
   * Being paid needs a LINK **and** a GUILD MEMBERSHIP, and the payout gate
   * refuses on either (lib/discord/payout-gate.ts). A card that only knew
   * `linked` could not tell somebody WHICH half they were missing, so an editor
   * who connected and never joined was told nothing and stayed unpayable.
   *
   * ⚠️ NOT A SECOND SOURCE OF TRUTH. `inGuild` / `membershipReason` come
   * verbatim from THE membership check (`lib/discord/membership.ts`) and
   * `membershipUserActionable` from the payout gate's own fault attribution;
   * nothing here re-derives either. The check is memoised in-process (5 min on
   * a member, 45 s on a non-member), so a card that mounts on every settings
   * visit does not become a Discord request per page view.
   */
  /** True ONLY when Discord affirmatively confirmed the guild membership. */
  readonly inGuild: boolean;
  /** Verbatim from the membership check. `not_linked` when nothing is linked. */
  readonly membershipReason: MembershipReason;
  /**
   * TRUE  = the person is blocked by something they can fix (link, or join).
   * FALSE = WE could not check (our bot, a rate limit, an outage). The card
   *         must never phrase that half as the person's fault.
   */
  readonly membershipUserActionable: boolean;
  /**
   * ─── IN THE SERVER IS NOT THE SAME AS SET UP ───────────────────────────────
   * The OAuth callback's `guilds.join` puts the person in the guild with NO
   * ROLE and NO CHANNELS: `addGuildMember` (lib/discord/rest.ts) sends only an
   * access token. The Editor/Creator role and the two private channels are
   * granted by the Railway sweep (`worker/discord-member-provision.ts`), which
   * ticks every ten minutes. So there is a real window in which the membership
   * check says "member" and the person can see nothing new in Discord — the
   * owner hit exactly that and reported *"I dont see the new channel for me
   * created"*.
   *
   * `DiscordMemberProvision.provisionedAt` is that sweep's own ledger, stamped
   * only AFTER `reconcileMemberRole` and both channel creations have run for
   * this member (lib/discord/provisioning.ts). Reading it is a PRISMA read on a
   * unique index — deliberately NOT another Discord API call on a page render.
   *
   * true  = role and channels are done.
   * false = in the guild, still waiting on a sweep tick.
   * null  = we cannot tell (not linked, not in the guild, no guild configured,
   *         or the read failed). The card then says nothing about set-up
   *         rather than guessing, same rule as the membership fields.
   */
  readonly provisioned: boolean | null;
  /**
   * FALSE = this account is on the free tier or an expired trial, so the sweep
   * kicks it from the guild. The card then offers no invite anywhere: a rejoin
   * would be kicked on the next tick. Same predicate as the sweep.
   */
  readonly entitled: boolean;
}

/** Fails OPEN: a failed read is unknown, and unknown means keep (free-tier-access.ts). */
async function entitledState(userId: string): Promise<boolean> {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: DISCORD_ACCESS_USER_SELECT });
    return !losesDiscordAccess(user);
  } catch {
    return true;
  }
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

/**
 * The guild half of the answer. An UNLINKED account short-circuits to
 * `not_linked` without touching Discord, exactly as the membership module does
 * — there is no membership question to ask about an account with no id, and
 * asking would be a wasted request on every settings page load.
 *
 * Never throws: this is a status read, and a Discord blip must degrade the card
 * to "we could not check" rather than failing the whole payload.
 */
async function membership(discordUserId: string | null): Promise<{
  inGuild: boolean;
  membershipReason: MembershipReason;
  membershipUserActionable: boolean;
}> {
  const check = discordUserId
    ? await checkDiscordMembershipForDiscordUser(discordUserId).catch(
        () => ({ member: false, reason: "unreachable" }) as const,
      )
    : ({ member: false, reason: "not_linked" } as const);
  // The payout gate owns "whose fault is this?" for every reason. Its payout
  // COPY is not used here (a settings card must not talk about withdrawals),
  // only its attribution, so the two surfaces cannot disagree about blame.
  const gate = toEditorPayoutGate(check);
  return {
    inGuild: gate.allowed,
    membershipReason: check.reason,
    membershipUserActionable: gate.userActionable,
  };
}

/**
 * Has the provisioning sweep finished this member? One indexed prisma read on
 * `@@unique([guildId, discordUserId])`, and NO Discord call.
 *
 * Null on every "we cannot tell" branch, including a thrown read: a card that
 * claims "you are all set up" because a query failed is the exact overclaim
 * this field exists to remove.
 */
async function provisionedState(
  discordUserId: string | null,
  inGuild: boolean,
): Promise<boolean | null> {
  if (!discordUserId || !inGuild) return null;
  const config = getDiscordMembershipConfig();
  if (!config.configured) return null;
  try {
    const row = await prisma.discordMemberProvision.findUnique({
      where: {
        guildId_discordUserId: {
          guildId: config.value.guildId,
          discordUserId,
        },
      },
      select: { provisionedAt: true },
    });
    // NO ROW = the sweep has never seen them, which is the commonest shape of
    // "just connected". That is `false` (still coming), not `null` (unknown).
    return row?.provisionedAt != null;
  } catch (err) {
    console.error(
      "[discord/link] failed to read the provisioning state:",
      err instanceof Error ? err.message : "unknown error",
    );
    return null;
  }
}

async function payload(
  row: { discordUserId: string | null; discordLinkedAt: Date | null } | null,
  userId: string,
  membershipOnly = false,
): Promise<DiscordLinkStatusPayload> {
  const missingConfig = missingLinkConfig();
  // ⚠️ ORDER IS DELIBERATE: the username lookup runs BEFORE the membership
  // check, because both go out through the same `httpRequest` and reading them
  // in the other order silently swaps which Discord response answers which
  // question. (It also swaps them for the route's tests, which sequence the
  // two calls — that is a symptom of the real coupling, not the reason.)
  // `?fields=membership` (the app-shell rejoin row) never shows a name, so it
  // skips the one Discord call here that has no memo.
  const discordUsername =
    row?.discordUserId && !membershipOnly
      ? await resolveDiscordUsername(row.discordUserId)
      : null;
  const seen = await membership(row?.discordUserId ?? null);
  return {
    linked: !!row?.discordUserId,
    linkedAt: row?.discordLinkedAt ? row.discordLinkedAt.toISOString() : null,
    discordUsername,
    configured: missingConfig.length === 0,
    missingConfig,
    startPath: DISCORD_LINK_START_PATH,
    ...seen,
    provisioned: await provisionedState(
      row?.discordUserId ?? null,
      seen.inGuild,
    ),
    entitled: await entitledState(userId),
  };
}

export async function GET(req?: Request): Promise<NextResponse> {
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

  const membershipOnly = req
    ? new URL(req.url).searchParams.get("fields") === "membership"
    : false;
  return NextResponse.json(await payload(row, userId as string, membershipOnly), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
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
    const current = await prisma.user.findUnique({ where: { id: userId as string }, select: { discordUserId: true } });
    if (current?.discordUserId) await withDiscordIdentityLock(current.discordUserId, async tx => {
      // Compare-and-set: a concurrent switch to another Discord identity wins.
      await tx.user.updateMany({
        where: { id: userId as string, discordUserId: current.discordUserId },
        data: { discordUserId: null, discordLinkedAt: null },
      });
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

  return NextResponse.json(await payload(null, userId as string), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
