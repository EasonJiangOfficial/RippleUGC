/**
 * Per-creator rows for the COMMUNITY Alerts page's "Manage per creator" Daily
 * Discord digest list — the community sibling of
 * /api/brand/alerts/digest/creators.
 *
 *  - GET /api/community/alerts/digest/creators → { creators: [{ id, name,
 *    email, image, discordDigestEnabled, discord: {connected, channelMapped} }] }
 *
 * Guarded by `requireCommunityLeader` (DB-verified COMMUNITY orgType) so a
 * dual brand+community leader resolves their COMMUNITY org here, not the
 * brand-preferred one. Shared data logic in lib/alerts/digest-admin.ts.
 *
 * Cross-tenant safety: `communityId` is resolved server-side — never client
 * input — and the underlying query scopes `where: { brandId: communityId }`.
 */
import { NextResponse } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { listDigestCreators } from "@/lib/alerts/digest-admin";

export async function GET() {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  return NextResponse.json({
    creators: await listDigestCreators(communityId!),
  });
}
