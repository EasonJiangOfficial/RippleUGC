/**
 * COMMUNITY-wide DAILY DISCORD DIGEST bulk control — the community sibling of
 * /api/brand/alerts/digest. Lives on the community Alerts page's Discord
 * section (AlertsDiscordCard variant="community" → AlertsDigestToggle).
 *
 *  - GET   /api/community/alerts/digest → { enabledCount, totalCount }
 *  - PATCH /api/community/alerts/digest → { discordDigestEnabled } bulk-sets
 *          discordDigestEnabled on EVERY BrandMembership row of the caller's
 *          community org.
 *
 * The ONLY difference from the brand route is the guard: this resolves the
 * acting community via `requireCommunityLeader` (DB-verified COMMUNITY
 * orgType) — so a DUAL brand+community leader hitting the community Alerts
 * surface acts on their COMMUNITY org, not their brand-preferred org (the
 * regression the relocation to a brand-only endpoint introduced). The shared
 * data logic lives in lib/alerts/digest-admin.ts; no handler is copy-pasted.
 *
 * Cross-tenant safety: `communityId` is resolved server-side from the
 * session/DB — never client input — and every query scopes `where: { brandId:
 * communityId }`. No client-supplied org id exists on this route.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  getDigestCounts,
  setDigestForAllCreators,
} from "@/lib/alerts/digest-admin";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export async function GET() {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  return NextResponse.json(await getDigestCounts(communityId!));
}

const patchSchema = z.object({ discordDigestEnabled: z.boolean() });

async function patchHandler(req: NextRequest) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const updatedCount = await setDigestForAllCreators(
    communityId!,
    parsed.data.discordDigestEnabled,
  );

  return NextResponse.json({ ok: true, updatedCount });
}

export const PATCH = withJsonErrorBoundary(
  "community/alerts/digest PATCH",
  patchHandler,
);
