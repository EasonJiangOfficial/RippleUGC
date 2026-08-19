/**
 * Community LEADERSHIP team member routes — role changes, email preference,
 * removal.
 *
 * PATCH  /api/community/team/[id] — change a leader's role (owner only)
 *        and/or flip their "Creator alert emails" digest toggle (owner may
 *        flip anyone's; a MANAGER leader may flip only their OWN row).
 * DELETE /api/community/team/[id] — remove a leader (owner only).
 *
 * Thin HTTP shims over lib/team/manage.ts (shared with /api/brand/team/[id]);
 * cross-org access is rejected inside the helpers.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import {
  changeTeamRole,
  removeTeamMember,
  setTeamMemberAlertEmailPref,
} from "@/lib/team/manage";
import { CROSS_ORG_STAFF_ERROR } from "@/lib/team/seat-conflict";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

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

const patchSchema = z
  .object({
    role: z.enum(["OWNER", "MANAGER", "EDITOR", "HEAD_EDITOR", "VA"]).optional(),
    emailOnCreatorAlerts: z.boolean().optional(),
  })
  .refine(
    (v) => v.role !== undefined || v.emailOnCreatorAlerts !== undefined,
    { message: "No fields to update" },
  );

/**
 * PATCH /api/community/team/[id] — change a leader's role and/or their
 * creator-alert email toggle.
 *
 * Permission rules (per field, mirroring /api/brand/team/[id]):
 *  - `role`: OWNER only, same as before. Promoting to OWNER demotes the
 *    current membership-row owner (ownership transfer).
 *  - `emailOnCreatorAlerts`: org account / membership OWNER / MANAGER may
 *    flip ANY leader's toggle; other staff only their OWN row.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Any leader may reach this far; the per-field rules above decide.
  const leader = await requireCommunityLeader();
  if (leader.error) return leader.error;
  const disabled = await refuseHiddenNavFeature(leader.communityId!, leader.userId!, "team");
  if (disabled) return disabled;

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

  // Role changes keep the original owner-only rule.
  if (parsed.data.role !== undefined && leader.teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only the owner can manage team members" },
      { status: 403 },
    );
  }

  let member: unknown;

  if (parsed.data.role !== undefined) {
    const result = await changeTeamRole(
      leader.communityId!,
      memberId,
      parsed.data.role,
    );
    if (result.status === "not-found") {
      return NextResponse.json(
        { error: "Team member not found" },
        { status: 404 },
      );
    }
    if (result.status === "cross-org-staff") {
      return NextResponse.json(
        { error: CROSS_ORG_STAFF_ERROR },
        { status: 409 },
      );
    }
    member = result.member;
  }

  if (parsed.data.emailOnCreatorAlerts !== undefined) {
    const result = await setTeamMemberAlertEmailPref(
      leader.communityId!,
      memberId,
      leader.userId!,
      parsed.data.emailOnCreatorAlerts,
    );
    if (result.status === "not-found") {
      return NextResponse.json(
        { error: "Team member not found" },
        { status: 404 },
      );
    }
    if (result.status === "forbidden") {
      return NextResponse.json(
        { error: "You can only change your own email preference" },
        { status: 403 },
      );
    }
    member = result.member;
  }

  return NextResponse.json(member);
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
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "team");
  if (disabled) return disabled;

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
