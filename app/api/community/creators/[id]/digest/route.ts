/**
 * Community leader — per-creator DAILY DISCORD DIGEST toggle. The community
 * sibling of /api/brand/creators/[id]/digest, backing the community Alerts
 * page's "Manage per creator" list (AlertsDigestCreatorList variant="community").
 *
 *  - GET   /api/community/creators/[id]/digest → { discordDigestEnabled, discord: {connected, channelMapped} }
 *  - PATCH /api/community/creators/[id]/digest → { discordDigestEnabled }
 *
 * IDOR-safe: `requireCommunityLeader` resolves the acting community org
 * (DB-verified COMMUNITY orgType) and we verify [id] is a current member
 * before reading/writing (404 otherwise — no existence leak). This is the
 * guard the removed community creator-detail controls used; relocating the
 * per-creator digest toggle to the brand-only endpoint dropped it for dual
 * brand+community leaders, which this route restores. Shared data logic lives
 * in lib/alerts/digest-admin.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  getCreatorDigestStatus,
  isOrgMember,
  setCreatorDigest,
} from "@/lib/alerts/digest-admin";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  if (!(await isOrgMember(communityId!, id))) {
    return NextResponse.json(
      { error: "Not a member of this community" },
      { status: 404 },
    );
  }

  return NextResponse.json(await getCreatorDigestStatus(communityId!, id));
}

const patchSchema = z.object({ discordDigestEnabled: z.boolean() });

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  if (!(await isOrgMember(communityId!, id))) {
    return NextResponse.json(
      { error: "Not a member of this community" },
      { status: 404 },
    );
  }

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  await setCreatorDigest(communityId!, id, parsed.data.discordDigestEnabled);

  return NextResponse.json({ ok: true });
}

export const PATCH = withJsonErrorBoundary(
  "community/creators/[id]/digest PATCH",
  patchHandler,
);
