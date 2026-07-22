/**
 * GET /api/org/preview-role/status — read-only preview state for the client
 * banner.
 *
 * The `rc_preview_role` cookie is httpOnly, so the PreviewRoleBanner polls this
 * to learn whether a preview is live, the seat's role, and the previewed
 * member's display name. Reports `previewing: true` ONLY for a signed cookie
 * bound to the CURRENT session's org whose audit row is still live — so a stale
 * cookie (or one minted for a different org) never shows a banner.
 *
 * Does NOT call resolveActingUserId (this is not the View-as acting-user lane);
 * classified `exempt` in impersonation-route-classes.ts.
 */
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import {
  PREVIEW_ROLE_COOKIE,
  verifyPreviewRoleToken,
} from "@/lib/org/preview-role-cookie";

export interface PreviewRoleStatusResponse {
  previewing: boolean;
  role: string | null;
  /** Display name of the previewed team member (for "Viewing as <name>"). */
  name: string | null;
  /** The owner's correct dashboard (community vs brand), for the Exit fallback. */
  home: string | null;
}

const NOT_PREVIEWING: PreviewRoleStatusResponse = {
  previewing: false,
  role: null,
  name: null,
  home: null,
};

export async function GET() {
  let raw: string | undefined;
  try {
    const store = await cookies();
    raw = store.get(PREVIEW_ROLE_COOKIE)?.value;
  } catch {
    return NextResponse.json(NOT_PREVIEWING);
  }
  const claim = await verifyPreviewRoleToken(raw);
  if (!claim) return NextResponse.json(NOT_PREVIEWING);

  // Bind to the CURRENT session's org — never surface a banner for a cookie
  // minted for a different org the viewer doesn't control right now.
  const brand = await requireBrandSession();
  if (brand.error || claim.orgId !== brand.brandId) {
    return NextResponse.json(NOT_PREVIEWING);
  }

  // Only a LIVE (un-ended) audit row is a real preview.
  const [session, target, org] = await Promise.all([
    prisma.previewRoleSession.findFirst({
      where: { id: claim.previewId, orgId: claim.orgId, endedAt: null },
      select: { id: true },
    }),
    prisma.user.findUnique({
      where: { id: claim.targetUserId },
      select: { name: true },
    }),
    prisma.user.findUnique({
      where: { id: claim.orgId },
      select: { orgType: true },
    }),
  ]);
  if (!session) return NextResponse.json(NOT_PREVIEWING);

  const body: PreviewRoleStatusResponse = {
    previewing: true,
    role: claim.role,
    name: target?.name ?? null,
    home:
      org?.orgType === COMMUNITY_ORG_TYPE
        ? "/community/dashboard"
        : "/brand/dashboard",
  };
  return NextResponse.json(body);
}
