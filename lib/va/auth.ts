/**
 * VA (virtual-assistant) workspace authentication + assignment scoping.
 *
 * A VA is ORG TEAM STAFF — a `BrandTeamMember` row whose `role === "VA"` under
 * a community/brand org (brandId). The account type is rooted in that
 * membership (DB truth), NOT the global `User.role`. A VA manages the warmup +
 * posting schedules of specific CREATORS who are members (BrandMembership) of
 * the SAME org, linked one-to-one via VaAssignment (creatorUserId is UNIQUE).
 *
 * SECURITY BOUNDARY — org + assignment scoping (DOUBLE scope):
 *   `requireVa()` resolves the acting VA's org (brandId) from their VA
 *   BrandTeamMember row, then the exact creators they are assigned to
 *   INTERSECTED with that org's membership. A VA can therefore only ever see
 *   creators that are BOTH (a) assigned to them AND (b) members of their org —
 *   never another VA's creators, never an unassigned creator, never a creator
 *   outside their org (IDOR guard). The middleware /va gate is the coarse
 *   session check; THIS is the per-creator authorization layer.
 *
 * MONEY SAFETY: a VA manages posting/warmup, NOT money. Consumers must never
 * select or return earnings / pay / payout / Stripe fields for a managed
 * creator. There is deliberately no pay helper in this module.
 *
 * Mirrors the discriminated success/error union shape of lib/brand-auth.ts /
 * lib/community/auth.ts. Server-only (imports next-auth + prisma).
 */
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveEffectiveSession } from "@/lib/admin/effective-user";
import { VA_MAX_CREATORS, resolveVaMaxCreators } from "@/lib/va/session";
import { resolveLivePreviewRole } from "@/lib/org/preview-role-session";

export { VA_MAX_CREATORS, resolveVaMaxCreators };

/** BrandTeamMember.role value marking a virtual-assistant staff seat. */
export const VA_ROLE = "VA" as const;

/** The VA workspace landing route. */
export const VA_HOME = "/va" as const;

export interface VaSessionSuccess {
  /** The acting VA's user id (BrandTeamMember.userId). */
  vaUserId: string;
  /** The org (brandId) this VA staffs. */
  brandId: string;
  /** The creatorUserIds this VA is assigned to WITHIN this org (0..VA_MAX). */
  creatorIds: string[];
  error: null;
}

export interface VaSessionError {
  vaUserId: null;
  brandId: null;
  creatorIds: null;
  error: NextResponse;
}

export type VaSessionResult = VaSessionSuccess | VaSessionError;

function vaError(status: 401 | 403, message: string): VaSessionError {
  return {
    vaUserId: null,
    brandId: null,
    creatorIds: null,
    error: NextResponse.json({ error: message }, { status }),
  };
}

/** The org + assignment-scoped creatorIds a VA may act on (session-independent). */
export interface VaScope {
  /** The org (brandId) this VA staffs. */
  brandId: string;
  /** The creatorUserIds this VA is assigned to WITHIN this org (0..VA_MAX). */
  creatorIds: string[];
}

/**
 * Session-LESS assignment→creatorIds resolver (org-membership intersected).
 *
 * Given a `vaUserId`, resolve their org (oldest VA `BrandTeamMember` membership,
 * deterministically) and the exact creators assigned to them that are ALSO
 * members of that org (the DOUBLE scope / IDOR guard). Returns `null` when the
 * user is not a VA at all — callers WITHOUT a session (the token-guarded
 * calendar feed) map that to a 404, so a bad token or a since-demoted VA both
 * yield the same no-enumeration response.
 *
 * Shared by `requireVa` (the session path) so the calendar feed is scoped
 * IDENTICALLY to `/api/va/today`. Touches NO money fields — selects ids only.
 */
export async function resolveVaCreatorIds(
  vaUserId: string,
): Promise<VaScope | null> {
  const membership = await prisma.brandTeamMember.findFirst({
    where: { userId: vaUserId, role: VA_ROLE },
    select: { brandId: true },
    orderBy: { invitedAt: "asc" },
  });

  if (!membership) return null;

  const brandId = membership.brandId;

  // DOUBLE scope: assigned to this VA AND a member of this VA's org.
  const assignments = await prisma.vaAssignment.findMany({
    where: {
      vaUserId,
      creator: { creatorMemberships: { some: { brandId } } },
    },
    select: { creatorUserId: true },
    orderBy: { createdAt: "asc" },
  });

  return { brandId, creatorIds: assignments.map((a) => a.creatorUserId) };
}

/**
 * Resolve the acting VA (org + assigned creatorIds) from the session.
 *
 * - Unauthenticated → 401.
 * - No `BrandTeamMember` row with role "VA" → 403 (a creator/manager/owner is
 *   NOT a VA). Re-asserted from the DB, so a stale token cannot keep access.
 * - Otherwise → success with the org's `brandId` and the assignment-scoped
 *   `creatorIds` (possibly empty — a freshly invited, not-yet-assigned VA).
 *
 * A VA who somehow staffs more than one org resolves their OLDEST VA
 * membership deterministically (invitedAt asc). VaAssignment rows are always
 * intersected against THAT org's membership, so a cross-org assignment can
 * never leak.
 */
export async function requireVa(): Promise<VaSessionResult> {
  const realSession = await getServerSession(authOptions);
  if (!realSession?.user) {
    return vaError(401, "Unauthorized");
  }

  const { session } = await resolveEffectiveSession(realSession);
  const sessionUser = session.user as { id?: string } | undefined;

  if (!sessionUser?.id) {
    return vaError(401, "Unauthorized");
  }

  // ── "Preview as a team-member role": the owner sees THIS VA's workspace ────
  // An org owner previewing a VA seat acts as that seat here, read-only (the
  // middleware non-GET wall blocks every write while the cookie is present).
  // Resolved BEFORE the caller's own VA membership so an owner who also holds a
  // VA seat sees the PREVIEWED VA, not themselves.
  //
  // ⚠️ The org is pinned to `preview.orgId`, NOT re-derived by
  // `resolveVaCreatorIds` (which picks the target's OLDEST VA membership and
  // could therefore resolve a DIFFERENT org this owner has no authority over).
  // The DOUBLE scope is preserved verbatim against that one org: assigned to
  // this VA AND still a member of THIS org.
  const preview = await resolveLivePreviewRole(sessionUser.id, [VA_ROLE]);
  if (preview) {
    const previewAssignments = await prisma.vaAssignment
      .findMany({
        where: {
          vaUserId: preview.targetUserId,
          creator: { creatorMemberships: { some: { brandId: preview.orgId } } },
        },
        select: { creatorUserId: true },
        orderBy: { createdAt: "asc" },
      })
      .catch(() => [] as { creatorUserId: string }[]);

    return {
      vaUserId: preview.targetUserId,
      brandId: preview.orgId,
      creatorIds: previewAssignments.map((a) => a.creatorUserId),
      error: null,
    };
  }

  const scope = await resolveVaCreatorIds(sessionUser.id);

  if (!scope) {
    return vaError(403, "VA access required");
  }

  return {
    vaUserId: sessionUser.id,
    brandId: scope.brandId,
    creatorIds: scope.creatorIds,
    error: null,
  };
}
