/**
 * Community "Inspo channel": the Discord bot install and the write guard
 * (handoffs/2026-10-22-community-discord-inspo-channel.md, D1 + D4).
 *
 * A community links its own Discord channel and Ripple's daily inspo drops are
 * posted there too. The install adds Ripple's ONE static bot to the leader's
 * server through Discord's OAuth2 bot flow (Discord shows the server picker),
 * with only the permissions a drop needs. It reuses the brand flow's callback
 * URL, so no second redirect URI has to exist in the Discord portal; the state
 * says which flow it is and who started it.
 *
 * D4: only the community's leader seat (OWNER or MANAGER, requireCommunityLeader)
 * may connect, change or disconnect, and never from a read-only session. The
 * middleware already walls every non-GET /api/* while a View-as, role-preview
 * or Student-view cookie is present, but the install START and CALLBACK are
 * GETs that write, so this guard checks those cookies itself. Admin "Log in as"
 * is writable everywhere by design; here it is refused, because installing a
 * bot into somebody's server is theirs to do.
 *
 * It also lifts a channel stop: a re-save (lib/community/inspo-channel.ts) and
 * a completed install both re-queue what the stop refused.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { enqueueTrendDelivery } from "@/lib/queue";
import { requireCommunityLeader } from "@/lib/community/auth";
import { READ_ONLY_PREVIEW_COOKIES } from "@/lib/community/clear-preview-cookies";
import { READ_ONLY_SESSION_CODE } from "@/lib/community/mutation-guard";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { createBrandOAuthState, verifyCommunityOAuthState } from "@/lib/messaging/oauth-state";
import {
  completeDiscordBotInstall,
  discordInstallRedirectUri,
} from "@/lib/messaging/discord-bot-install";

/** Where the install lands: community settings (app/community/settings
 *  redirects to /settings and would drop the query). The card reads `?inspo=`. */
export const INSPO_RETURN_PATH = "/settings";

// BigInt(), not `1n`: this repo targets ES2017 (see lib/discord/channel-plan.ts).
const bit = (n: number): bigint => BigInt(1) << BigInt(n);
export const PERM_VIEW_CHANNEL = bit(10);
export const PERM_SEND_MESSAGES = bit(11);
export const PERM_EMBED_LINKS = bit(14);
const PERM_ATTACH_FILES = bit(15);
export const PERM_CREATE_PUBLIC_THREADS = bit(35);
export const PERM_SEND_MESSAGES_IN_THREADS = bit(38);

/**
 * Everything one drop needs, and nothing else: the embed (View Channel, Send
 * Messages, Embed Links) and the script thread under it (Create Public Threads,
 * Send Messages in Threads — Send Messages alone does not cover a thread).
 * = 309237664768. The brand install's 19456 lacks both thread bits, which is
 * why a community connected from the Alerts page shows Missing permission until
 * it connects here once.
 */
export const INSPO_REQUIRED_PERMISSIONS =
  PERM_VIEW_CHANNEL |
  PERM_SEND_MESSAGES |
  PERM_EMBED_LINKS |
  PERM_CREATE_PUBLIC_THREADS |
  PERM_SEND_MESSAGES_IN_THREADS;

/** A leaderboard needs a regular embed and the ranking PNG, not a thread. */
export const DISCORD_LEADERBOARD_PERMISSIONS =
  PERM_VIEW_CHANNEL | PERM_SEND_MESSAGES | PERM_EMBED_LINKS | PERM_ATTACH_FILES;

/** `bot` joins the server; `applications.commands` keeps `/trending` working
 *  there, exactly as the brand install does. */
const DISCORD_BOT_SCOPE = "bot applications.commands";

/**
 * Refuse a write from a read-only or acted-as session. Null = go ahead.
 * Run AFTER requireCommunityLeader, on every mutating inspo route.
 */
export async function refuseInspoWrite(req: NextRequest): Promise<NextResponse | null> {
  if (READ_ONLY_PREVIEW_COOKIES.some((name) => req.cookies.has(name))) {
    return NextResponse.json(
      {
        error: "Read-only session: action blocked while viewing as a member",
        code: READ_ONLY_SESSION_CODE,
      },
      { status: 403 },
    );
  }
  return guardAdminImpersonation();
}

/** A refused drop claimed longer ago than this stays refused: it is stale
 *  news, and a leader who fixes the channel later gets today's drops, not a
 *  backlog in one burst. */
export const REVIVE_WINDOW_MS = 3 * 86_400_000;

/**
 * Re-queue the deliveries a channel stop refused (BLOCKED_PERMISSION). Only
 * the refusals that named the channel or the token (channelBlockFor's rule,
 * plus a 401): a 404 on a thread or a chunk is one deleted message and would
 * only refuse again. Only recent ones ({@link REVIVE_WINDOW_MS}). After a
 * channel change only the never-posted ones: a posted one's message is in the
 * old channel. Returns how many.
 */
export async function reviveRefusedDeliveries(
  feedConfigId: string,
  onlyNeverPosted: boolean,
  now: Date = new Date(),
): Promise<number> {
  const refused = await prisma.discordTrendDelivery.findMany({
    where: {
      feedConfigId,
      status: "BLOCKED_PERMISSION",
      claimedAt: { gte: new Date(now.getTime() - REVIVE_WINDOW_MS) },
      OR: [
        { lastErrorKind: { in: ["forbidden", "unauthorized"] } },
        { lastErrorKind: "not_found", failedPhase: "EMBED" },
      ],
      ...(onlyNeverPosted ? { discordMessageId: null } : {}),
    },
    select: { id: true },
  });
  if (refused.length === 0) return 0;
  await prisma.discordTrendDelivery.updateMany({
    where: { id: { in: refused.map((r) => r.id) } },
    // nextAction() resumes from the row's own failedPhase, untouched here.
    data: { status: "RETRYABLE", nextAttemptAt: null },
  });
  for (const r of refused) await enqueueTrendDelivery(r.id, { force: true });
  return refused.length;
}

/**
 * After a completed install into the SAME server: a stop on the community's
 * live feed is lifted and its refusals re-queued. Connecting again is the fix
 * the card offers for a stop (a fresh bot token after a 401, or the missing
 * thread permissions), so it has to clear it; a feed still refused just stops
 * again on its next send. A new server already switched the feed off
 * (saveDiscordConnection), so this skips it.
 */
async function liftInspoStopAfterInstall(communityId: string): Promise<void> {
  const feed = await prisma.discordTrendingFeedConfig.findUnique({
    where: { brandId: communityId },
    select: { id: true, enabled: true, blockedAt: true },
  });
  if (!feed?.enabled || !feed.blockedAt) return;
  await prisma.discordTrendingFeedConfig.update({
    where: { id: feed.id },
    data: { blockedAt: null, blockedReason: null, blockedCode: null },
  });
  await reviveRefusedDeliveries(feed.id, false);
}

/** The Discord authorize URL for one leader's install. */
export function inspoInstallUrl(params: {
  clientId: string;
  communityId: string;
  userId: string;
  baseUrl: string;
}): string {
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", params.clientId);
  // This is also the shared Coaching Discord connection for leaderboards.
  url.searchParams.set("permissions", (INSPO_REQUIRED_PERMISSIONS | DISCORD_LEADERBOARD_PERMISSIONS).toString());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", discordInstallRedirectUri(params.baseUrl));
  url.searchParams.set(
    "state",
    createBrandOAuthState(params.communityId, { kind: "community", userId: params.userId }),
  );
  // Appended by hand so the space is %20, not URLSearchParams' `+` (the brand
  // route's 2026-08-10 lesson).
  return `${url.toString()}&scope=${encodeURIComponent(DISCORD_BOT_SCOPE)}`;
}

/**
 * The community branch of /api/oauth/discord/callback. Same verification as the
 * brand branch (lib/messaging/discord-bot-install.ts), but the session is a
 * COMMUNITY leader's, the state must name THIS community AND THIS user, and it
 * lands on community settings with `?inspo=<status>`.
 */
export async function finishCommunityDiscordInstall(
  req: NextRequest,
  searchParams: URLSearchParams,
  baseUrl: string,
): Promise<NextResponse> {
  const back = (status: string) =>
    NextResponse.redirect(`${baseUrl}${INSPO_RETURN_PATH}?inspo=${status}`);

  // A browser hop, so every outcome is a redirect the card can announce, never
  // raw JSON (a lapsed session, or a state that only claims to be community).
  const leader = await requireCommunityLeader();
  if (leader.error) return back("invalid_state");
  if (await refuseInspoWrite(req)) return back("read_only");

  if (searchParams.get("error")) return back("denied");

  const bound = verifyCommunityOAuthState(searchParams.get("state"));
  if (!bound || bound.communityId !== leader.communityId || bound.userId !== leader.userId) {
    return back("invalid_state");
  }

  const status = await completeDiscordBotInstall(leader.communityId, searchParams, baseUrl);
  if (status === "connected") {
    // The server IS connected; a failed lift must not turn that into an error.
    await liftInspoStopAfterInstall(leader.communityId).catch((err) =>
      console.error("[community/inspo-install] could not lift the channel stop:", err),
    );
  }
  return back(status);
}
