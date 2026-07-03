/**
 * Brand TEAM (staff) member routes — role changes, email preference, removal.
 *
 * PATCH  /api/brand/team/[id] — change a member's role (owner only) and/or
 *        flip their "Creator alert emails" digest toggle (owner may flip
 *        anyone's; a MANAGER may flip only their OWN membership row).
 * DELETE /api/brand/team/[id] — remove a team member (owner only).
 *
 * Thin HTTP shims over lib/team/manage.ts (shared with the community staff
 * routes); cross-org access is rejected inside the helpers (no IDOR via a
 * guessed membership id).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandOwner, requireBrandSession } from "@/lib/brand-auth";
import {
  changeTeamRole,
  removeTeamMember,
  setTeamMemberAlertEmailPref,
} from "@/lib/team/manage";

const patchSchema = z
  .object({
    role: z.enum(["OWNER", "MANAGER", "EDITOR", "VA"]).optional(),
    emailOnCreatorAlerts: z.boolean().optional(),
  })
  .refine(
    (v) => v.role !== undefined || v.emailOnCreatorAlerts !== undefined,
    { message: "No fields to update" },
  );

/**
 * PATCH /api/brand/team/[id] — change a member's role and/or their
 * creator-alert email toggle.
 *
 * Permission rules (per field, mirroring the route family's pattern):
 *  - `role`: OWNER only (org account or delegated membership OWNER), same
 *    as before. Promoting to OWNER demotes the current membership-row owner
 *    (ownership transfer).
 *  - `emailOnCreatorAlerts`: OWNER may flip ANY member's toggle; a MANAGER
 *    may flip only their OWN row (enforced in
 *    lib/team/manage.setTeamMemberAlertEmailPref).
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Any team member may reach this far; the per-field rules above decide.
  const { userId, brandId, teamRole, error } = await requireBrandSession();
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

  // Role changes keep the original owner-only rule.
  if (parsed.data.role !== undefined && teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Owner access required" },
      { status: 403 },
    );
  }

  let member: unknown;

  if (parsed.data.role !== undefined) {
    const result = await changeTeamRole(brandId!, memberId, parsed.data.role);
    if (result.status === "not-found") {
      return NextResponse.json(
        { error: "Team member not found" },
        { status: 404 },
      );
    }
    member = result.member;
  }

  if (parsed.data.emailOnCreatorAlerts !== undefined) {
    const result = await setTeamMemberAlertEmailPref(
      brandId!,
      memberId,
      { userId: userId!, teamRole: teamRole! },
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
 * DELETE /api/brand/team/[id] — remove a team member. The acting owner may
 * not remove themself.
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, brandId, error } = await requireBrandOwner();
  if (error) return error;

  const { id: memberId } = await params;

  const result = await removeTeamMember(brandId!, memberId, userId!);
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
