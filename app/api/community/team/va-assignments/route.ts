/**
 * COMMUNITY VA↔creator assignment routes — the community-scoped twin of
 * `/api/brand/team/va-assignments`.
 *
 * WHY THIS EXISTS (H7). The brand twin resolves its org via
 * `requireBrandSession()`, which is brand-PREFERRED (lib/brand-auth.ts
 * `requireOrgSession` with no `orgKind`). So a leader holding OWNER/MANAGER in
 * BOTH a brand org and a community org opened /community/team?tab=vas and got
 * the BRAND's VA roster in the assignment half of the page — and "Assign" wrote
 * against the BRAND. `requireCommunityLeader()` resolves ONLY a COMMUNITY
 * membership and re-asserts `orgType === "COMMUNITY"` from the DB, so this route
 * is scoped to the community org and nothing else.
 *
 * The guards are otherwise a PRECISE mirror of the brand route
 * (nav-feature gate on "vas"; raw-role OWNER/MANAGER re-check on the
 * mutations), and every read/write shares one implementation in
 * lib/va/assignments.ts.
 *
 * MONEY-FREE: only names/emails are read — never pay/payout fields.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireCommunityLeader } from "@/lib/community/auth";
import { requireTeamInviteManager } from "@/lib/team/invite-link-http";
import {
  getOrgVaData,
  assignVaToCreator,
  unassignVaCreator,
} from "@/lib/va/assignments";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

/** GET — the community's VAs, assignable creators, and existing links. */
export async function GET() {
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "vas");
  if (disabled) return disabled;

  return NextResponse.json(await getOrgVaData(communityId!));
}

const assignSchema = z.object({
  vaUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
});

/** POST — assign a creator to a VA within this community. */
export async function POST(req: NextRequest) {
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "vas");
  if (disabled) return disabled;

  const denied = await requireTeamInviteManager(communityId!, userId!);
  if (denied) return denied;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = assignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const result = await assignVaToCreator(
    communityId!,
    parsed.data.vaUserId,
    parsed.data.creatorUserId,
  );

  switch (result.status) {
    case "ok":
      return NextResponse.json({ ok: true });
    case "invalid-va":
      return NextResponse.json(
        { error: "VA not found in this org" },
        { status: 404 },
      );
    case "invalid-creator":
      return NextResponse.json(
        { error: "Creator is not a member of this org" },
        { status: 404 },
      );
    case "taken":
      return NextResponse.json(
        { error: "This creator is already assigned to another VA" },
        { status: 409 },
      );
    case "cap":
      return NextResponse.json(
        { error: `A VA can manage at most ${result.cap} creators` },
        { status: 409 },
      );
    case "conflict":
      return NextResponse.json(
        { error: "That assignment changed, please try again" },
        { status: 409 },
      );
  }
}

const unassignSchema = z.object({
  creatorUserId: z.string().min(1),
});

/** DELETE — unassign a creator from their VA (scoped to this community). */
export async function DELETE(req: NextRequest) {
  const { userId, communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(communityId!, userId!, "vas");
  if (disabled) return disabled;

  const denied = await requireTeamInviteManager(communityId!, userId!);
  if (denied) return denied;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = unassignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const removed = await unassignVaCreator(
    communityId!,
    parsed.data.creatorUserId,
  );
  if (!removed) {
    return NextResponse.json({ error: "Assignment not found" }, { status: 404 });
  }

  return NextResponse.json({ ok: true });
}
