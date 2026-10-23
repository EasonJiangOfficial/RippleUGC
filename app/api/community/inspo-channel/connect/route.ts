/**
 * GET /api/community/inspo-channel/connect — "Connect Discord" on the community
 * "Inspo channel" card. Redirects the leader to Discord's bot-install screen
 * (Discord shows the server picker) with only the permissions a drop needs
 * (INSPO_REQUIRED_PERMISSIONS). Discord returns to the SAME callback the brand
 * install uses, /api/oauth/discord/callback, which hands a community state to
 * lib/community/inspo-install.ts and lands on /settings?inspo=<status>.
 *
 * Connecting again re-authorizes the bot with these permissions. That is the
 * fix for a server first connected from the Alerts page, whose install lacks
 * the two thread permissions.
 *
 * The state is HMAC-signed and bound to the community AND the leader who
 * clicked (CSRF + org/user binding); the callback re-checks both against the
 * session. A GET that leads to a write, so the read-only and act-as guard runs
 * here as well as in the callback.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { inspoInstallUrl, refuseInspoWrite } from "@/lib/community/inspo-install";
import { appUrl } from "@/lib/email/app-url";

export const runtime = "nodejs";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  const refused = await refuseInspoWrite(req);
  if (refused) return refused;

  const clientId = process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APP_ID;
  if (!clientId) {
    return NextResponse.json(
      { error: "Discord OAuth is not configured (DISCORD_CLIENT_ID)" },
      { status: 500 },
    );
  }

  return NextResponse.redirect(
    inspoInstallUrl({
      clientId,
      communityId: leader.communityId,
      userId: leader.userId,
      baseUrl: appUrl(),
    }),
  );
}
