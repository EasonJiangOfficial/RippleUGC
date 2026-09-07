/**
 * GET /api/admin/impersonate/status — admin act-as state for the client UI.
 *
 * The `admin_impersonation` cookie is httpOnly (unreadable by client JS), so
 * the AdminImpersonationBanner / Sidebar / brand & community layout guards
 * poll this endpoint to learn whether a live act-as session is in effect and
 * the TARGET's identity (name/email/role/orgType + team memberships) so the
 * client chrome can render as the target.
 *
 * Validation is the FULL trust chain (signature + live-session binding + DB
 * admin re-check + live audit row) via the shared validator, so this returns
 * `impersonating: true` ONLY for a genuine live session. The REAL session is
 * resolved directly (getServerSession) — the claim binds to the real admin.
 *
 * Note: middleware's /api/admin wall is COARSE — since scoped admins exist
 * (lib/admin/surfaces.ts) it admits anyone holding at least one grant, not
 * only `adminRole === "ADMIN"`. This handler is still safe without its own
 * guard: it returns `impersonating: true` only for a claim that passes the
 * full trust chain, and a claim can only be MINTED by
 * app/api/admin/impersonate/route.ts, which is full-admin-only (a bare
 * `requireAdmin()`; the `manage.impersonate` grant was retired). The
 * client hook treats any non-OK as "not impersonating".
 */
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  readAdminImpersonationClaim,
  validateAdminImpersonationClaimForSession,
} from "@/lib/admin/impersonation";

export interface AdminImpersonationStatusResponse {
  impersonating: boolean;
  target: {
    id: string;
    name: string | null;
    email: string;
    image: string | null;
    role: string;
    orgType: string;
    brandName: string | null;
    isCoachingAccount: boolean;
    teamMemberships: {
      brandId: string;
      role: string;
      brandName: string | null;
      orgType: string;
    }[];
  } | null;
}

const NOT_IMPERSONATING: AdminImpersonationStatusResponse = {
  impersonating: false,
  target: null,
};

export async function GET() {
  const claim = await readAdminImpersonationClaim();
  if (!claim) return NextResponse.json(NOT_IMPERSONATING);

  const session = await getServerSession(authOptions);
  const sessionUserId =
    (session?.user as { id?: string } | undefined)?.id ?? null;

  const valid = await validateAdminImpersonationClaimForSession(
    sessionUserId,
    claim,
  );
  if (!valid) return NextResponse.json(NOT_IMPERSONATING);

  const target = await prisma.user.findUnique({
    where: { id: valid.targetUserId },
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      role: true,
      orgType: true,
      brandName: true,
      isCoachingAccount: true,
      teamMemberships: {
        select: {
          brandId: true,
          role: true,
          brand: { select: { brandName: true, orgType: true } },
        },
      },
    },
  });
  if (!target) return NextResponse.json(NOT_IMPERSONATING);

  const body: AdminImpersonationStatusResponse = {
    impersonating: true,
    target: {
      id: target.id,
      name: target.name,
      email: target.email,
      image: target.image,
      role: target.role,
      orgType: target.orgType,
      brandName: target.brandName,
      isCoachingAccount: target.isCoachingAccount,
      teamMemberships: target.teamMemberships.map((m) => ({
        brandId: m.brandId,
        role: m.role,
        brandName: m.brand.brandName,
        orgType: m.brand.orgType,
      })),
    },
  };
  return NextResponse.json(body);
}
