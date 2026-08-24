/**
 * GET /api/community/impersonate/status — read-only impersonation state for the
 * client banner.
 *
 * The impersonation cookie is httpOnly (unreadable by client JS), so the
 * `ImpersonationBanner` polls this endpoint to learn whether a read-only
 * session is live and the impersonated creator's display name. Uses the shared
 * `resolveActingUserId` (validates the signed cookie, the live JWT leader match,
 * and the audit-row liveness) so this returns `impersonating: true` ONLY for a
 * genuine live session.
 *
 * See docs/plans/community-feature.md.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community";
import { requireBrandSession } from "@/lib/brand-auth";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import {
  EDITOR_STAFF_ROLES,
  isEditorStaffRole,
  type EditorStaffRole,
} from "@/lib/editor/session";

export interface ImpersonationStatusResponse {
  impersonating: boolean;
  creatorId: string | null;
  name: string | null;
  image: string | null;
  /** The leader's correct dashboard, so the banner's Exit routes there even if
   *  the exit POST later fails (community → /community/dashboard, else brand). */
  home: string | null;
  /**
   * The ONE org this preview is bound to (the cookie's `leaderId`, === the org
   * the live session proved it controls). Everything below is resolved INSIDE
   * this org and nothing outside it is ever reported.
   */
  orgId: string | null;
  /**
   * The previewed member's editor seat IN THE BOUND ORG — "EDITOR",
   * "HEAD_EDITOR", or null when they hold neither. The sidebar uses it to offer
   * the member's own editing workspace, so a leader can see what their
   * student-editors see, with the same role label the member gets.
   *
   * SCOPED DELIBERATELY: a seat the member holds in ANOTHER org is not counted
   * and is not reachable — `requireEditor` applies the same fence server-side
   * (lib/editor/auth.ts). This reports a fact about the bound org; it grants
   * nothing.
   */
  editorRole: EditorStaffRole | null;
}

// Mirrors the exit route's resolver: a COMMUNITY leader → /community/dashboard,
// any other brand owner/manager → /brand/dashboard. Best-effort.
async function resolveLeaderHome(): Promise<string> {
  const brand = await requireBrandSession();
  if (brand.error) return "/brand/dashboard";
  const org = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: { orgType: true },
  });
  return org?.orgType === COMMUNITY_ORG_TYPE
    ? "/community/dashboard"
    : "/brand/dashboard";
}

export async function GET() {
  const { actingUserId, impersonating, scopeOrgId, error } =
    await resolveActingUserId();
  if (error) return error;

  if (!impersonating) {
    const body: ImpersonationStatusResponse = {
      impersonating: false,
      creatorId: null,
      name: null,
      image: null,
      home: null,
      orgId: null,
      editorRole: null,
    };
    return NextResponse.json(body);
  }

  const [creator, editorSeat] = await Promise.all([
    prisma.user.findUnique({
      where: { id: actingUserId },
      select: { name: true, image: true },
    }),
    // Fenced to the bound org. `scopeOrgId` is non-null whenever
    // `impersonating` is true, but the guard is kept so a future shape change
    // cannot turn this into an unscoped "any seat anywhere" lookup.
    scopeOrgId
      ? prisma.brandTeamMember.findFirst({
          where: {
            userId: actingUserId,
            brandId: scopeOrgId,
            role: { in: [...EDITOR_STAFF_ROLES] },
          },
          select: { role: true },
        })
      : Promise.resolve(null),
  ]);

  const body: ImpersonationStatusResponse = {
    impersonating: true,
    creatorId: actingUserId,
    name: creator?.name ?? null,
    image: creator?.image ?? null,
    home: await resolveLeaderHome(),
    orgId: scopeOrgId,
    editorRole:
      editorSeat && isEditorStaffRole(editorSeat.role) ? editorSeat.role : null,
  };
  return NextResponse.json(body);
}
