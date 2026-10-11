import { withDiscordIdentityLock } from "@/lib/discord/identity-lock";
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
 *   4. ADD THEM TO THE GUILD with that same token (`guilds.join`), so one
 *      button does both halves of what being paid requires.
 *
 * ═══ WHY STEP 4 EXISTS ═════════════════════════════════════════════════════
 * A payout needs a LINK **and** a GUILD MEMBERSHIP; `lib/discord/membership.ts`
 * refuses on either (`not_linked` vs `not_in_guild`). Before this, those were
 * two unrelated acts in two different places, nothing said so, and an editor
 * who did one and stopped was silently unpayable.
 *
 * ═══ THE JOIN IS BEST EFFORT. THE LINK IS NOT. ═════════════════════════════
 * A Discord outage, a full server, or a bot missing CREATE_INSTANT_INVITE must
 * NEVER cost somebody the link they just completed. So the join runs AFTER the
 * write, is never rolled back, and reports itself through a distinct redirect
 * status (`linked_join_failed` / `linked_join_blocked`) whose copy tells the
 * truth: the manual invite still works, and a permission failure is ours.
 *
 * ═══ WE STORE NO DISCORD TOKENS ════════════════════════════════════════════
 * The access/refresh tokens are used once, in this request, and thrown away.
 * They are never written to the database, so there is nothing here to encrypt,
 * rotate, or leak — the bot token (already in the environment) answers every
 * later question. `guilds.join` widens what the token may DO, not how long we
 * hold it: it is passed to one PUT and then goes out of scope with the request.
 * It is never logged (the join failure path reads Discord's RESPONSE, never our
 * request body).
 *
 * A Discord account already linked to a DIFFERENT Ripple user is refused
 * (`discord=already_linked`) rather than silently stolen: `User.discordUserId`
 * is UNIQUE precisely so two accounts cannot share one guild membership and
 * both pass the auto-editing gate.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { httpRequest } from "@/lib/messaging/http";
import { verifyDiscordLinkStatePayload } from "@/lib/discord/link-state";
import { clearDiscordMembershipCache } from "@/lib/discord/membership";
import {
  isSnowflake,
  getDiscordMembershipConfig,
  getDiscordProvisioningConfig,
} from "@/lib/discord/community-config";
import {
  DISCORD_API,
  addGuildMember,
  fetchGuildMember,
  listGuildChannels,
} from "@/lib/discord/rest";
import { buildChannelCapacity } from "@/lib/discord/capacity";
import { provisionMemberChannels } from "@/lib/discord/provisioning";
import { DISCORD_ACCESS_USER_SELECT, losesDiscordAccess } from "@/lib/discord/free-tier-access";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import { appUrl } from "@/lib/email/app-url";
import { sessionIsEditor, type EditorSessionUser } from "@/lib/editor/session";

export const runtime = "nodejs";

/**
 * Where a finished (or failed) link lands the person who started it.
 *
 * ⚠️ AN EDITOR CANNOT REACH /settings, SO SENDING THEM THERE IS A DEAD END.
 * `middleware.ts` confines an editor session to /editor|/api/editor (+ /api/auth
 * and the two link routes this one belongs to). A `/settings?discord=linked`
 * redirect is bounced straight to /editor — losing the `?discord=` outcome and
 * landing them on a page that says nothing about what just happened. Editors go
 * to their onboarding roadmap instead, which is where their Discord step lives
 * and which re-reads the live gate on load.
 *
 * `landing` is resolved ONCE from the session, before any Discord call, so every
 * one of the outcomes (including the early `denied` / `invalid_state`
 * exits) uses the same destination.
 *
 * ⚠️ A CREATOR-ENABLED editor still lands on /editor/onboarding, not /settings.
 * That is deliberate: the dual-account exemption is a runtime flag on the token,
 * and being wrong in this direction costs a reachable-but-less-specific page,
 * while being wrong the other way costs a redirect loop.
 */
function linkRedirect(baseUrl: string, landing: string, status: string): NextResponse {
  return NextResponse.redirect(`${baseUrl}${landing}?discord=${status}`);
}

/**
 * What happened when we tried to put the person into the guild for them.
 *
 * `skipped` is NOT a failure: DISCORD_BOT_TOKEN / DISCORD_COMMUNITY_GUILD_ID
 * being unset means this deployment has no guild to join, so there is nothing
 * to tell the user about and the outcome is a plain `linked`.
 */
type GuildJoinOutcome = "joined" | "skipped" | "blocked" | "failed";

/**
 * PUT the freshly linked account into the community guild. NEVER THROWS, and
 * its answer never changes whether the link stands.
 *
 * `blocked` is split out from `failed` on purpose: a 401/403 means OUR bot
 * lacks CREATE_INSTANT_INVITE (or its token is wrong), which is an operator
 * problem, and copy that made the editor retry it forever would be a lie.
 */
async function joinCommunityGuild(
  discordUserId: string,
  accessToken: string,
): Promise<GuildJoinOutcome> {
  const config = getDiscordMembershipConfig();
  if (!config.configured) return "skipped";

  const result = await addGuildMember(
    config.value.botToken,
    config.value.guildId,
    discordUserId,
    accessToken,
  );
  if (result.ok) return "joined";

  // `failure.message` is derived from DISCORD'S RESPONSE (lib/discord/rest.ts
  // `classifyDiscordError`), never from the request body, so the user's access
  // token cannot reach this line.
  console.error(
    "[oauth/discord/link] could not add the user to the guild:",
    result.failure.kind,
    result.failure.message,
  );
  return result.failure.kind === "forbidden" || result.failure.kind === "unauthorized"
    ? "blocked"
    : "failed";
}

/**
 * Set the person up RIGHT NOW — role and both private channels — instead of
 * leaving them to the ten-minute sweep.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * Owner, 2026-08-29: *"I want it to be instantaneous or at least mention the
 * delay in the ui"*. Before this, connecting put somebody in the guild in about
 * a second and then left them role-less and channel-less for up to ten minutes,
 * which reads as "nothing happened" — the exact confusion that prompted it.
 *
 * ═══ IT IS A FAST PATH, NOT A REPLACEMENT ══════════════════════════════════
 * `runDiscordMemberProvisioning` remains the source of truth and the repair
 * mechanism. Everything here is best effort: it is the SAME
 * `provisionMemberChannels` the sweep calls, with the same arguments, so there
 * is no second idea of how somebody gets set up. Anything this misses — a
 * Discord blip, a rate limit, a full category, a deployment with no config —
 * the next tick fixes, exactly as it does today. That is why every failure
 * below returns quietly rather than changing the redirect: a link that
 * succeeded must never be reported as a failure because the follow-up work was
 * slow.
 *
 * ⚠️ NEVER THROWS, and never blocks the redirect for long. Four Discord calls
 * at worst (member read, channel list, and the creates inside), on a path the
 * person is already waiting on. `provisionMemberChannels` itself never throws;
 * the try/catch is for the two reads and for anything Prisma might do.
 */
async function provisionNow(discordUserId: string, rippleUserId: string): Promise<void> {
  try {
    const config = getDiscordProvisioningConfig();
    if (!config.configured) return;

    const member = await fetchGuildMember(config.value.botToken, config.value.guildId, discordUserId);
    if (!member.ok || !member.value) return;

    // ⚠️ THE SAME EDITOR DEFINITION THE SWEEP USES — a `BrandTeamMember` whose
    // role is in EDITOR_STAFF_ROLES (see loadRippleEditorsByDiscordId). Asked
    // for ONE user here rather than the whole set, because we already know who
    // just connected. A second, different idea of "who is an editor" is how an
    // editor lands in the guild wearing the creator role.
    const editorSeat = await prisma.brandTeamMember.findFirst({
      where: { userId: rippleUserId, role: { in: [...EDITOR_STAFF_ROLES] } },
      select: { id: true },
    });
    const editors = editorSeat ? new Map([[discordUserId, rippleUserId]]) : new Map<string, string>();

    // Capacity, so a full category is skipped rather than failed into. Two of
    // the owner's categories are already at the 50-channel cap, so this is a
    // live concern and not a theoretical one. A listing we cannot read means
    // `null`, which files into the first configured category — the sweep's own
    // documented degradation, not a reason to deny somebody their channels.
    const listing = await listGuildChannels(config.value.botToken, config.value.guildId);
    const capacity = listing.ok ? buildChannelCapacity(listing.value) : null;

    await provisionMemberChannels(config.value, member.value, new Date(), editors, 2, capacity);
  } catch (err) {
    // Best effort, and deliberately quiet in the response. Logged so an
    // operator can see it; the sweep will pick the person up regardless.
    console.error(
      "[oauth/discord/link] immediate provisioning failed; the sweep will retry:",
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * True iff this user is NOT entitled to the community guild (free tier, no
 * active trial), by the SAME predicate the revoke sweep uses. A fresh read, so
 * it sees the identity link just written. FAILS OPEN: an unreadable user is
 * "entitled", which is today's behaviour (the predicate's unknown-means-keep
 * rule), because wrongly withholding a paid member's join is worse than
 * letting the sweep remove a free one later.
 */
async function isNotEntitledToGuild(userId: string): Promise<boolean> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: DISCORD_ACCESS_USER_SELECT,
    });
    return losesDiscordAccess(user);
  } catch (err) {
    console.error(
      "[oauth/discord/link] entitlement read failed; treating as entitled:",
      err instanceof Error ? err.message : "unknown error",
    );
    return false;
  }
}

/** The creator/brand home for the link outcome: the settings Discord card. */
const CREATOR_LANDING = "/settings";
/** The editor home: their onboarding roadmap, which owns their Discord step. */
const EDITOR_LANDING = "/editor/onboarding";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const baseUrl = appUrl();
  const { searchParams } = new URL(req.url);

  const { session, userId, error } = await requireSession();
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

  // The SAME pure predicate middleware confines on (no extra query — the
  // team-membership claim is already on the session), so the two can never
  // disagree about who is an editor and land somebody on a page they are
  // bounced off.
  const roleLanding = sessionIsEditor(session?.user as EditorSessionUser | undefined)
    ? EDITOR_LANDING
    : CREATOR_LANDING;

  // ⚠️ THE STATE IS VERIFIED BEFORE ITS `returnTo` IS USED, and the value was
  // ALLOWLISTED by the start route before it was signed (see
  // `DISCORD_LINK_RETURN_PATHS` there) — so this is not a redirect parameter,
  // it is a signed field with a closed set of values. An editor who started
  // the link from /editor/settings comes back to /editor/settings instead of
  // being dumped on the onboarding roadmap they did not ask for.
  //
  // The EARLY exits below (`denied`) run before the state is verified, so they
  // can only use the role default. That is correct: an unverified state is not
  // a fact about where anybody started.
  const state = verifyDiscordLinkStatePayload(searchParams.get("state"));
  let landing = roleLanding;
  const settingsRedirect = (base: string, status: string) =>
    linkRedirect(base, landing, status);

  if (searchParams.get("error")) return settingsRedirect(baseUrl, "denied");

  if (!state || state.userId !== userId) {
    return settingsRedirect(baseUrl, "invalid_state");
  }
  landing = state.returnTo ?? roleLanding;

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
    const alreadyLinked = await withDiscordIdentityLock(discordUserId, async tx => {
    const existing = await tx.user.findUnique({
      where: { discordUserId },
      select: { id: true },
    });
    if (existing && existing.id !== userId) {
      return true;
    }

    await tx.user.update({
      where: { id: userId as string },
      data: { discordUserId, discordLinkedAt: new Date() },
    });
    return false;
    });
    if (alreadyLinked) return settingsRedirect(baseUrl, "already_linked");
  } catch (err) {
    console.error(
      "[oauth/discord/link] failed to persist the link:",
      err instanceof Error ? err.message : "unknown error",
    );
    return settingsRedirect(baseUrl, "save_failed");
  }

  // THE LINK IS DONE AND STAYS DONE from here on. Everything below can only
  // change WHICH success message is shown.
  //
  // A free-tier member keeps the stored link but is NOT put in the guild: the
  // revoke sweep would only kick them again. No join, no provisioning.
  if (await isNotEntitledToGuild(userId as string)) {
    clearDiscordMembershipCache();
    return settingsRedirect(baseUrl, "not_entitled");
  }

  const join = await joinCommunityGuild(discordUserId, accessToken);

  // Only worth attempting when they are actually in the guild. `skipped` means
  // this deployment has no guild configured; `blocked`/`failed` mean they are
  // not in it, and provisioning somebody who is absent would just fail slower.
  if (join === "joined") await provisionNow(discordUserId, userId);

  // A "not_linked" (or "not_in_guild") answer may be memoised from moments ago;
  // drop it AFTER the join so the very next check reflects both halves.
  clearDiscordMembershipCache();

  // Literal statuses, one per branch: `lib/discord/__tests__/link-status.test.ts`
  // reads this file to prove every status the route can emit has copy.
  if (join === "blocked") return settingsRedirect(baseUrl, "linked_join_blocked");
  if (join === "failed") return settingsRedirect(baseUrl, "linked_join_failed");
  return settingsRedirect(baseUrl, "linked");
}
