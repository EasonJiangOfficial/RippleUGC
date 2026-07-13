/**
 * POST /api/brand/alerts/[id]/ping-discord — manually post one creator trend
 * alert to a chosen Discord channel (Phase 1 fallback for the Alerts page).
 *
 * Body: { channelId: string } — the channel the brand picked on the card.
 *
 * Guarded by `requireBrandSession()` (owner OR team seat) and scoped to the
 * session-resolved brandId server-side, so a brand can only ever ping its OWN
 * alerts through its OWN connection — the client never supplies an org id.
 * COMMUNITY orgs are rejected 403 (their surface is /api/community/alerts).
 *
 * MONEY-FREE: the embed carries alert content only (see lib/alerts/discord-ping).
 * Best-effort: every failure maps to a clean status the UI toasts.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { blockIfCommunityOrg } from "@/lib/community/gating";
import { pingAlertToDiscord } from "@/lib/alerts/discord-ping";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export const runtime = "nodejs";

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const blocked = await blockIfCommunityOrg(brand.brandId);
  if (blocked) return blocked;

  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const channelId = typeof body?.channelId === "string" ? body.channelId : "";

  const result = await pingAlertToDiscord(brand.brandId, id, channelId);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ success: true });
}

export const POST = withJsonErrorBoundary("brand/alerts/[id]/ping-discord POST", postHandler);
