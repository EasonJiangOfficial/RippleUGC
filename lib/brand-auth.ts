import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { resolveEffectiveSession } from "@/lib/admin/effective-user";
import { applyPreviewRoleCap } from "@/lib/org/preview-role";

type TeamRole = "OWNER" | "MANAGER";

/** Org sub-type filter for membership resolution (prisma `OrgType`). */
export type OrgKind = "BRAND" | "COMMUNITY";

interface BrandSessionSuccess {
  userId: string;
  brandId: string;
  teamRole: TeamRole;
  error: null;
}

interface BrandSessionError {
  userId: null;
  brandId: null;
  teamRole: null;
  error: NextResponse;
}

type BrandSessionResult = BrandSessionSuccess | BrandSessionError;

interface MembershipRow {
  brandId: string;
  role: string;
  brand: { orgType: string };
}

function sessionError(status: 401 | 403, message: string): BrandSessionError {
  return {
    userId: null,
    brandId: null,
    teamRole: null,
    error: NextResponse.json({ error: message }, { status }),
  };
}

/**
 * Resolve the acting org for the current session, DETERMINISTICALLY.
 *
 * BRAND-role users are their own org (OWNER seat). `orgKind` is NOT verified
 * for them here — callers that need the org sub-type (requireCommunityLeader)
 * re-check it from the DB so a stale token can't lie about it.
 *
 * TEAM MEMBERS (coaching accounts / creators-who-coach) resolve through
 * their BrandTeamMember rows joined with each org's `orgType`:
 *   - `orgKind` given → only memberships of that org kind qualify (so the
 *     community APIs resolve a COMMUNITY membership even when the user is
 *     ALSO on a brand team — Bugbot: the previous single-row LIMIT 1 with
 *     no ORDER BY made multi-org users 403 on community routes whenever
 *     the arbitrary row happened to be the brand one);
 *   - no `orgKind` → brand-preferred, community org only when the user has
 *     no brand-org membership (mirrors the client home-workspace rule in
 *     lib/team/workspace.ts);
 *   - ties broken by oldest `invitedAt` (then id) — never row order.
 */
export async function requireOrgSession(
  orgKind?: OrgKind,
): Promise<BrandSessionResult> {
  const realSession = await getServerSession(authOptions);

  if (!realSession?.user) {
    return sessionError(401, "Unauthorized");
  }

  // Admin "Log in as": when a fully validated act-as claim is live, resolve
  // the org for the TARGET user (shared chokepoint — see
  // lib/admin/effective-user.ts). With no claim the original session is
  // returned untouched, so behavior is byte-identical.
  const { session } = await resolveEffectiveSession(realSession);

  const user = session.user as { id?: string; role?: string };
  const userId = user.id;

  if (!userId) {
    return sessionError(401, "Unauthorized");
  }

  if (user.role === "BRAND") {
    return {
      userId,
      brandId: userId,
      // "Preview as a team-member role": when the OWNER has a live preview
      // cookie for THIS org, cap their effective teamRole down to a non-owner
      // seat so every owner-only gate 403s as it would for a real Manager.
      // No-op (byte-identical) off-preview. See lib/org/preview-role.ts.
      teamRole: await applyPreviewRoleCap(userId, orgKind, "OWNER"),
      error: null,
    };
  }

  // A transient DB error is treated as "no membership" (403) — preserves the
  // long-standing fail-closed behavior of this helper.
  const memberships: MembershipRow[] = await prisma.brandTeamMember
    .findMany({
      where: {
        userId,
        ...(orgKind ? { brand: { orgType: orgKind } } : {}),
      },
      select: {
        brandId: true,
        role: true,
        brand: { select: { orgType: true } },
      },
      orderBy: [{ invitedAt: "asc" }, { id: "asc" }],
    })
    .catch(() => [] as MembershipRow[]);

  const membership = orgKind
    ? memberships[0]
    : (memberships.find((m) => m.brand.orgType !== COMMUNITY_ORG_TYPE) ??
      memberships[0]);

  if (membership) {
    return {
      userId,
      brandId: membership.brandId,
      // Same preview cap at the team-member site — only an OWNER seat is ever
      // capped (monotonic-down); a real MANAGER seat is returned unchanged.
      teamRole: await applyPreviewRoleCap(
        membership.brandId,
        orgKind,
        membership.role === "OWNER" ? "OWNER" : "MANAGER",
      ),
      error: null,
    };
  }

  return sessionError(403, "Forbidden");
}

/**
 * The generic org-session resolver used by the brand-workspace APIs (and the
 * shared brand infra the community pages reuse, e.g. settings/theme):
 * brand-preferred membership resolution, no org-kind filter.
 */
export async function requireBrandSession(): Promise<BrandSessionResult> {
  return requireOrgSession();
}

export async function requireBrandOwner(): Promise<BrandSessionResult> {
  const result = await requireBrandSession();

  if (result.error) {
    return result;
  }

  if (result.teamRole !== "OWNER") {
    return sessionError(403, "Owner access required");
  }

  return result;
}
