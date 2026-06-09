/**
 * DELETE /api/community/creators/[creatorId] — remove a creator (member) from
 * THIS community's roster.
 *
 * The community-side mirror of DELETE /api/brand/creators/[id]. It reuses
 * the SAME {@link removeCreatorFromOrg} engine; the only difference is the
 * authorization gate.
 *
 * Authorization: `requireCommunityLeader` resolves the leader's `communityId`
 * (the community org entity that owns the BrandMembership rows) and admits the
 * OWNER or a BrandTeamMember manager of a COMMUNITY org. A non-leader / non-
 * community org → 403 (propagated).
 *
 * IDOR-safe: removal is keyed on the session-derived `communityId` (NEVER a
 * request value), so a leader can only remove a CURRENT member of THEIR OWN
 * community. A creatorId that is not a member → 404 (no existence leak).
 *
 * Effect (see lib/remove-creator.ts): deletes the BrandMembership row — dropping
 * the member from `getCommunityMemberIds` and every cross-brand rollup —
 * detaches their ConnectedAccounts attached to this community's own campaign,
 * unlinks their community campaigns (clears brandId), removes their
 * CreatorPayoutInfo for this community, and cleans the bidirectional inspiration
 * links — all inside one transaction, scoped to THIS community. The creator's
 * User/Video/PlatformPost data is never deleted. Reversible by re-inviting.
 * Idempotent + concurrent-double-remove safe.
 */
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireCommunityLeader } from "@/lib/community/auth";
import { removeCreatorFromOrg } from "@/lib/remove-creator";

type Params = { params: Promise<{ creatorId: string }> };

export async function DELETE(_req: NextRequest, { params }: Params) {
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;

  const { creatorId } = await params;
  if (!creatorId) {
    return NextResponse.json({ error: "Missing creatorId" }, { status: 400 });
  }

  // The community entity is never a member of itself; reject removing self/org.
  if (creatorId === leader.communityId || creatorId === leader.userId) {
    return NextResponse.json(
      { error: "Cannot remove yourself" },
      { status: 400 },
    );
  }

  const result = await removeCreatorFromOrg(leader.communityId, creatorId);

  if (!result.removed) {
    return NextResponse.json(
      { error: "Member not found in your roster" },
      { status: 404 },
    );
  }

  return NextResponse.json({
    removed: true,
    detachedAccounts: result.detachedAccounts,
  });
}
