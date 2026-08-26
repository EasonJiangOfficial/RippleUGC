/**
 * GET /api/team-invite/[token] — PUBLIC metadata for the shareable
 * staff-invite landing page.
 *
 * Returns ONLY what the accept page needs to render: the org display name,
 * the granted role, and validity. It NEVER leaks emails, member lists, or any
 * other org internals — a shareable link is, by design, seen by people who do
 * not yet have an account.
 *
 * Invalid/expired/exhausted/revoked tokens return `valid: false` with a coarse
 * `reason` (never anything identifying) so the page can show a friendly "no
 * longer valid" state; a completely unknown token is a 404.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { teamInviteState } from "@/lib/team/invite-link";
import { isEditorStaffRole } from "@/lib/editor/session";
import { editorExclusivityNotice } from "@/lib/editor/exclusivity";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ token: string }> },
) {
  const { token } = await ctx.params;

  if (!token || token.length < 8) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }

  const invite = await prisma.teamInvite.findUnique({
    where: { token },
    select: {
      role: true,
      revokedAt: true,
      expiresAt: true,
      maxUses: true,
      useCount: true,
      brand: {
        select: {
          brandName: true,
          name: true,
          orgType: true,
          editorsExclusive: true,
        },
      },
    },
  });

  if (!invite) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }

  const state = teamInviteState(invite);
  const orgName = invite.brand.brandName ?? invite.brand.name ?? "the team";
  const orgKind =
    invite.brand.orgType === COMMUNITY_ORG_TYPE ? "COMMUNITY" : "BRAND";

  // DISCLOSURE AT JOIN (owner: "the editor should know that when joining the
  // organization"). Told BEFORE acceptance, not after — so it ships in the
  // pre-accept metadata this screen already fetches, not in the accept
  // response. Only meaningful for an editor seat, so it is null for every
  // other role rather than leaking an org setting to unrelated invitees.
  const editorsExclusiveNotice =
    isEditorStaffRole(invite.role) && invite.brand.editorsExclusive
      ? editorExclusivityNotice(orgName)
      : null;

  return NextResponse.json({
    valid: state === "valid",
    reason: state === "valid" ? null : state,
    role: invite.role,
    orgName,
    orgKind,
    editorsExclusiveNotice,
  });
}
