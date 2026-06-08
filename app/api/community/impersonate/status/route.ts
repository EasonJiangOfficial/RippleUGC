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

export interface ImpersonationStatusResponse {
  impersonating: boolean;
  creatorId: string | null;
  name: string | null;
  image: string | null;
  /** The leader's correct dashboard, so the banner's Exit routes there even if
   *  the exit POST later fails (community → /community/dashboard, else brand). */
  home: string | null;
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
  const { actingUserId, impersonating, error } = await resolveActingUserId();
  if (error) return error;

  if (!impersonating) {
    const body: ImpersonationStatusResponse = {
      impersonating: false,
      creatorId: null,
      name: null,
      image: null,
      home: null,
    };
    return NextResponse.json(body);
  }

  const creator = await prisma.user.findUnique({
    where: { id: actingUserId },
    select: { name: true, image: true },
  });

  const body: ImpersonationStatusResponse = {
    impersonating: true,
    creatorId: actingUserId,
    name: creator?.name ?? null,
    image: creator?.image ?? null,
    home: await resolveLeaderHome(),
  };
  return NextResponse.json(body);
}
