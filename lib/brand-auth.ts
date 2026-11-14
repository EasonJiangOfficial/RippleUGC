import { getAppSession } from "@/lib/auth/app-session";
import { currentMcpActor } from "@/lib/mcp/actor";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { resolveEffectiveSession } from "@/lib/admin/effective-user";
import { applyPreviewRoleCap } from "@/lib/org/preview-role";
import { CONFINED_STAFF_ROLES } from "@/lib/team/seat-conflict";
import { STAFF_TEAM_ROLE } from "@/lib/org/staff-content-access";

type TeamRole = "OWNER" | "MANAGER";

/** Org sub-type filter for membership resolution (prisma `OrgType`). */
export type OrgKind = "BRAND" | "COMMUNITY";

/**
 * The ONLY `BrandTeamMember.role` values that carry ORG AUTHORITY — i.e. the
 * only seats an org session may ever resolve.
 *
 * SECURITY (C1, 2026-08-02). This query used to have NO role predicate, and
 * the mapper below collapsed every non-OWNER row to `teamRole: "MANAGER"`. So a
 * staff-only seat — EDITOR / HEAD_EDITOR / VA — that reached ANY
 * `requireBrandSession` / `requireOrgSession` route was served as a brand
 * MANAGER, with write access to money fields (creator paymentPerVideo / cpmRate),
 * payout info, pay cycles and "view as". The ONLY thing stopping them was the
 * middleware /editor|/va confinement — and that confinement was liftable by
 * setting a forged `admin_impersonation` cookie, because middleware only checked
 * the cookie's PRESENCE (see middleware.ts).
 *
 * MIDDLEWARE IS NO LONGER LOAD-BEARING FOR THIS. A staff seat now fails to
 * resolve an org session at the DATA layer, so every one of the ~80
 * `requireBrandSession` routes 403s it regardless of how it got past the edge.
 *
 * Deliberately an ALLOWLIST rather than `notIn: ["EDITOR","HEAD_EDITOR","VA"]`:
 * `BrandTeamMember.role` is a free-text String column (prisma/schema.prisma),
 * so a NEW staff role — or a typo'd row — must be DENIED by default instead of
 * silently collapsing to MANAGER.
 */
const ORG_AUTHORITY_TEAM_ROLES = ["OWNER", "MANAGER"] as const;

/**
 * TRUE (database-read) org authority for `actingUserId` on `orgId`: the org
 * ACCOUNT itself, or an OWNER/MANAGER `BrandTeamMember` row on THAT org.
 *
 * Identical rule to `canManageTeamInvites` (lib/team/invite-link-http.ts),
 * re-read here so {@link requireBrandManager} is an INDEPENDENT assertion and
 * not merely a restatement of whatever `requireOrgSession` happened to resolve.
 * Fail-closed on a DB error, matching the posture of the membership query.
 */
async function hasOrgAuthority(
  orgId: string,
  actingUserId: string,
): Promise<boolean> {
  // The org account (role=BRAND) has no BrandTeamMember row of its own.
  if (actingUserId === orgId) return true;
  const member = await prisma.brandTeamMember
    .findFirst({
      where: { brandId: orgId, userId: actingUserId },
      select: { role: true },
    })
    .catch(() => null);
  return (
    member != null &&
    (ORG_AUTHORITY_TEAM_ROLES as readonly string[]).includes(member.role)
  );
}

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

export type BrandSessionResult = BrandSessionSuccess | BrandSessionError;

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
  const realSession = await getAppSession();

  if (!realSession?.user) {
    return sessionError(401, "Unauthorized");
  }

  // Admin "Log in as": when a fully validated act-as claim is live, resolve
  // the org for the TARGET user (shared chokepoint — see
  // lib/admin/effective-user.ts). With no claim the original session is
  // returned untouched, so behavior is byte-identical. An MCP actor (Claude /
  // ChatGPT connector) is never acting-as: its identity is the token's user,
  // never a cookie's, exactly as requireSession treats it (lib/session.ts).
  const session = currentMcpActor()
    ? realSession
    : (await resolveEffectiveSession(realSession)).session;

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
        // SECURITY: staff-only seats (EDITOR / HEAD_EDITOR / VA) must not
        // resolve an org session AT ALL — see ORG_AUTHORITY_TEAM_ROLES. They
        // have their own workspaces + guards (lib/editor/auth.ts requireEditor,
        // lib/va/auth.ts requireVa); they are not org managers.
        role: { in: [...ORG_AUTHORITY_TEAM_ROLES] },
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
      // The `: "MANAGER"` arm is now reachable ONLY for a true MANAGER row —
      // the query above admits no other non-OWNER role.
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

/**
 * MONEY / ROSTER guard — `requireBrandSession` PLUS a second, independent,
 * database-authoritative assertion that the acting user is a true OWNER or
 * MANAGER of the resolved org.
 *
 * Defense in depth for the C1 escalation. `requireOrgSession` already refuses
 * to resolve a staff-only seat, so for every legitimate caller this is a no-op
 * (the org account short-circuits without a query; an OWNER/MANAGER seat
 * re-reads its own row). What it buys is INDEPENDENCE: if the membership-query
 * allowlist above is ever loosened or bypassed, the endpoints that write real
 * money — creator paymentPerVideo / cpmRate, payout info, payments, pay cycles
 * — and the "view as" starter still refuse anything but a real manager.
 *
 * Returns the same {@link BrandSessionResult} shape as `requireBrandSession`,
 * so a route swaps one for the other with no other change.
 */
export async function requireBrandManager(): Promise<BrandSessionResult> {
  const result = await requireBrandSession();
  if (result.error) return result;

  if (!(await hasOrgAuthority(result.brandId, result.userId))) {
    return sessionError(403, "Owner or manager access required");
  }

  return result;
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

/**
 * Resolve the acting org for a CONFINED STAFF seat (VA / EDITOR / HEAD_EDITOR).
 *
 * Deliberately SEPARATE from {@link requireOrgSession}, which must keep
 * refusing staff seats (the C1 escalation above): resolving one there would
 * hand a VA a MANAGER `teamRole` across ~80 money/roster routes.
 *
 * This resolver grants NOTHING on its own — it only names the org a staff seat
 * belongs to. The single caller is `requireOrgLeader` (lib/community/auth.ts),
 * and ONLY when that guard is called with `{ allowStaff: true }` — which only
 * the routes under `STAFF_ORG_CONTENT_API_PREFIXES` do: Resources and
 * Courses / Recorded calls. Roadmap and editor-productivity share the guard
 * but keep the default and deny staff. Owner directive 2026-08-19: a VA or editor is org staff, not a
 * creator, and must be able to add resources and call recordings for the org
 * that employs them. Money, roster and team management stay closed — those
 * guards (`requireOrgManager`, `requireBrandOwner`, `canManageTeamInvites`)
 * re-read the RAW `BrandTeamMember.role` and still deny every staff seat.
 *
 * Deterministic for a multi-seat staffer (editors may hold several): oldest
 * `invitedAt`, then id — never row order.
 */
export type OrgStaffSessionResult =
  | {
      userId: string;
      brandId: string;
      /** Content-only seat — never "OWNER"/"MANAGER", so every money gate denies it. */
      teamRole: typeof STAFF_TEAM_ROLE;
      error: null;
    }
  | BrandSessionError;

export async function requireOrgStaffSession(): Promise<OrgStaffSessionResult> {
  const realSession = await getAppSession();
  if (!realSession?.user) {
    return sessionError(401, "Unauthorized");
  }
  const session = currentMcpActor()
    ? realSession
    : (await resolveEffectiveSession(realSession)).session;
  const user = session.user as { id?: string; role?: string };
  const userId = user.id;
  if (!userId || user.role === "BRAND") {
    return sessionError(403, "Forbidden");
  }

  const membership = await prisma.brandTeamMember
    .findFirst({
      where: { userId, role: { in: [...CONFINED_STAFF_ROLES] } },
      select: { brandId: true },
      orderBy: [{ invitedAt: "asc" }, { id: "asc" }],
    })
    .catch(() => null);

  if (!membership) {
    return sessionError(403, "Forbidden");
  }

  return {
    userId,
    brandId: membership.brandId,
    teamRole: STAFF_TEAM_ROLE,
    error: null,
  };
}
