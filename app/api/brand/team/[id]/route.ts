/**
 * Brand TEAM (staff) member routes — role changes and removal.
 *
 * PATCH  /api/brand/team/[id] — change a member's role (owner only).
 * DELETE /api/brand/team/[id] — remove a team member (owner only).
 *
 * Thin HTTP shims over lib/team/manage.ts (shared with the community staff
 * routes); cross-org access is rejected inside the helpers (no IDOR via a
 * guessed membership id).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandOwner } from "@/lib/brand-auth";
import { changeTeamRole, removeTeamMember } from "@/lib/team/manage";

const patchSchema = z.object({
  role: z.enum(["OWNER", "MANAGER"]),
});

/**
 * PATCH /api/brand/team/[id] — change a member's role. Promoting to OWNER
 * demotes the current membership-row owner (ownership transfer).
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandOwner();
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

  const result = await changeTeamRole(brandId!, memberId, parsed.data.role);
  if (result.status === "not-found") {
    return NextResponse.json(
      { error: "Team member not found" },
      { status: 404 },
    );
  }

  return NextResponse.json(result.member);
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
