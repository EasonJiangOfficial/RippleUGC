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
 */
import { NextRequest, NextResponse } from "next/server";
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

/** The Discord authorize URL for one leader's install. */
export function inspoInstallUrl(params: {
  clientId: string;
  communityId: string;
  userId: string;
  baseUrl: string;
}): string {
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("permissions", INSPO_REQUIRED_PERMISSIONS.toString());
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

  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  if (await refuseInspoWrite(req)) return back("read_only");

  if (searchParams.get("error")) return back("denied");

  const bound = verifyCommunityOAuthState(searchParams.get("state"));
  if (!bound || bound.communityId !== leader.communityId || bound.userId !== leader.userId) {
    return back("invalid_state");
  }

  return back(await completeDiscordBotInstall(leader.communityId, searchParams, baseUrl));
}
