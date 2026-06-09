/**
 * Community LEADERSHIP team member routes — role changes and removal.
 *
 * PATCH  /api/community/team/[id] — change a leader's role (owner only).
 * DELETE /api/community/team/[id] — remove a leader (owner only).
 *
 * Thin HTTP shims over lib/team/manage.ts (shared with /api/brand/team/[id]);
 * cross-org access is rejected inside the helpers.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import { changeTeamRole, removeTeamMember } from "@/lib/team/manage";

interface OwnerCheck {
  userId: string | null;
  communityId: string | null;
  error: NextResponse | null;
}

/** Resolve the acting leader and require the OWNER seat for mutations. */
async function requireCommunityOwner(): Promise<OwnerCheck> {
  const leader = await requireCommunityLeader();
  if (leader.error) {
    return { userId: null, communityId: null, error: leader.error };
  }
  if (leader.teamRole !== "OWNER") {
    return {
      userId: null,
      communityId: null,
      error: NextResponse.json(
        { error: "Only the owner can manage team members" },
        { status: 403 },
      ),
    };
  }
  return { userId: leader.userId, communityId: leader.communityId, error: null };
}

const patchSchema = z.object({
  role: z.enum(["OWNER", "MANAGER"]),
});

/**
 * PATCH /api/community/team/[id] — change a leader's role. Promoting to
 * OWNER demotes the current membership-row owner (ownership transfer).
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityOwner();
  if (error) return error;

  const { id: memberId } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const result = await changeTeamRole(communityId!, memberId, parsed.data.role);
  if (result.status === "not-found") {
    return NextResponse.json(
      { error: "Team member not found" },
      { status: 404 },
    );
  }

  return NextResponse.json(result.member);
}

/**
 * DELETE /api/community/team/[id] — remove a leader. The acting owner may
 * not remove themself.
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, communityId, error } = await requireCommunityOwner();
  if (error) return error;

  const { id: memberId } = await params;

  const result = await removeTeamMember(communityId!, memberId, userId!);
  if (result.status === "not-found") {
    return NextResponse.json(
      { error: "Team member not found" },
      { status: 404 },
    );
  }
  if (result.status === "self") {
    return NextResponse.json(
      { error: "You cannot remove yourself" },
      { status: 400 },
    );
  }

  return NextResponse.json({ success: true });
}
