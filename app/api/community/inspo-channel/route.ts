/**
 * /api/community/inspo-channel — the community "Inspo channel" card
 * (handoffs/2026-10-22-community-discord-inspo-channel.md). Ripple's daily
 * inspo drops, posted into a channel of the community's own Discord server.
 *
 *   GET     → InspoChannelView: { connected, guildName, channels[{id,name,canPost}],
 *             channelId, channelName, enabled, status, recovery }. `status` is
 *             the chip: posting | missing_permission | disconnected | off |
 *             paused | unknown. Rate-limited per community (429).
 *   PUT     body { channelId, enabled? } → link / re-save. A re-save also
 *             clears a Missing-permission stop (lib/community/inspo-channel.ts).
 *   DELETE  → disconnect the community's Discord server. This is the same
 *             connection the Alerts page uses (digest, alert routing), so
 *             those stop too; the inspo feed is switched off with it.
 *
 * Connect Discord is GET ./connect (the bot install).
 *
 * D4: requireCommunityLeader on every verb — the community's OWNER or MANAGER
 * seat, resolved as a COMMUNITY (never the brand-preferred requireBrandSession,
 * which hands a brand-and-community leader their BRAND org). Writes are also
 * refused from a read-only preview or an admin act-as (refuseInspoWrite). Not
 * plan-gated: no community feature is.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { refuseInspoWrite } from "@/lib/community/inspo-install";
import { loadInspoChannel, saveInspoChannel } from "@/lib/community/inspo-channel";
import { removeDiscordConnection } from "@/lib/messaging/connect";
import { checkRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/** GETs per community per minute. Each one is up to four Discord reads on
 *  Ripple's ONE bot token, whose global limit Ripple's own drops share, so a
 *  reload loop is cut off here before it spends it. */
const GET_LIMIT = { maxRequests: 20, windowSec: 60 };

export async function GET(): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  const limit = await checkRateLimit(`community-inspo-channel:${leader.communityId}`, GET_LIMIT);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Try again shortly" },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }
  return NextResponse.json(await loadInspoChannel(leader.communityId));
}

/** A Discord snowflake: digits only, so it can never smuggle a path segment. */
const SNOWFLAKE = /^\d{5,25}$/;

export async function PUT(req: NextRequest): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  const refused = await refuseInspoWrite(req);
  if (refused) return refused;

  const body = (await req.json().catch(() => null)) as { channelId?: unknown; enabled?: unknown } | null;
  const channelId = typeof body?.channelId === "string" ? body.channelId.trim() : "";
  if (!SNOWFLAKE.test(channelId)) {
    return NextResponse.json({ error: "Pick a channel" }, { status: 400 });
  }
  if (body?.enabled !== undefined && typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "enabled must be true or false" }, { status: 400 });
  }

  const result = await saveInspoChannel({
    communityId: leader.communityId,
    userId: leader.userId,
    channelId,
    enabled: body?.enabled as boolean | undefined,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result.view);
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  const refused = await refuseInspoWrite(req);
  if (refused) return refused;

  try {
    const { removed } = await removeDiscordConnection(leader.communityId);
    return NextResponse.json({ ok: true, removed });
  } catch (err) {
    console.error("[community/inspo-channel] failed to disconnect:", err);
    return NextResponse.json({ error: "Couldn't disconnect Discord. Try again" }, { status: 500 });
  }
}
