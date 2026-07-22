/**
 * "Preview as a team-member role" — the server enforcement chokepoint.
 *
 * `applyPreviewRoleCap` is called inside `requireOrgSession` (lib/brand-auth.ts)
 * at BOTH sites that resolve `teamRole: "OWNER"`. When a valid, live
 * `rc_preview_role` cookie is present for the org the live session controls, it
 * CAPS the effective `teamRole` from OWNER down to a non-owner seat ("MANAGER").
 * Because every owner-only gate in the app reads `teamRole`, they all begin
 * 403-ing exactly as they would for a real Manager — so the owner previews the
 * permission surface of a seat without any userId session-swap.
 *
 * INVARIANTS (all enforced here):
 *  - MONOTONIC-DOWN ONLY: a preview can only ever LOWER authority. A non-owner
 *    seat is returned unchanged (never escalated); a claimed OWNER role is
 *    rejected (verify already rejects it — belt-and-suspenders here too).
 *  - ORG-BOUND: `claim.orgId` must equal the org the session controls, and
 *    `claim.orgKind` must match when the caller passes an org kind — a
 *    stolen/foreign cookie cannot cap.
 *  - PRECEDENCE / NO NESTING: the two REAL impersonations win. If an
 *    `admin_impersonation` or `rc_impersonate` cookie is present, the cap yields
 *    (they own the surface; the start route also blocks starting under them).
 *  - LIVE SEAT + LIVE AUDIT: the PreviewRoleSession row must be un-ended AND the
 *    target must still hold a live non-owner BrandTeamMember seat on this org
 *    (owner invariant) — a revoked preview or a removed seat stops capping.
 *  - FAIL-CLOSED to NO-CAP: any DB error or missing request scope returns the
 *    ORIGINAL role. That is safe — the owner simply retains their own (owner)
 *    authority (no escalation), and the read-only middleware wall still blocks
 *    every write while the cookie is present. Off-preview it is byte-identical.
 *
 * NOT Edge-safe (imports Prisma) — that is fine: this is called only from
 * `requireOrgSession`, which is server-only. The middleware read-only wall uses
 * the Edge-safe cookie-name constant instead (lib/community/mutation-guard.ts).
 */
import { prisma } from "@/lib/prisma";
import {
  PREVIEW_ROLE_COOKIE,
  verifyPreviewRoleToken,
} from "@/lib/org/preview-role-cookie";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { ADMIN_IMPERSONATION_COOKIE } from "@/lib/admin/impersonation-cookie";

type TeamRole = "OWNER" | "MANAGER";
type OrgKindParam = "BRAND" | "COMMUNITY" | undefined;

/**
 * Return `currentRole`, or a capped role when a valid live preview-role cookie
 * for `orgId` is in effect. Only ever caps OWNER → MANAGER.
 */
export async function applyPreviewRoleCap(
  orgId: string,
  orgKind: OrgKindParam,
  currentRole: TeamRole,
): Promise<TeamRole> {
  // Monotonic-down: nothing to cap on a non-owner seat.
  if (currentRole !== "OWNER") return currentRole;

  // Read the request-scoped cookies. Outside a request scope (unit tests /
  // non-request server code) there is no preview → byte-identical off-preview.
  let store: Awaited<ReturnType<typeof importCookies>>;
  try {
    store = await importCookies();
  } catch {
    return currentRole;
  }

  // Precedence: the two REAL impersonations win (no nesting).
  if (
    store.get(ADMIN_IMPERSONATION_COOKIE)?.value ||
    store.get(IMPERSONATION_COOKIE)?.value
  ) {
    return currentRole;
  }

  const claim = await verifyPreviewRoleToken(
    store.get(PREVIEW_ROLE_COOKIE)?.value,
  );
  if (!claim) return currentRole;

  // Org-bound: a stolen/foreign cookie cannot cap this org.
  if (claim.orgId !== orgId) return currentRole;
  const wantKind =
    orgKind === "COMMUNITY"
      ? "community"
      : orgKind === "BRAND"
        ? "brand"
        : undefined;
  if (wantKind && claim.orgKind !== wantKind) return currentRole;

  // Defensive: verify already rejects OWNER, but never escalate regardless.
  if ((claim.role as string) === "OWNER") return currentRole;

  // Live-audit + live-seat re-check. Fail-closed to no-cap on any DB error.
  try {
    const [session, seat] = await Promise.all([
      prisma.previewRoleSession.findFirst({
        where: { id: claim.previewId, orgId, endedAt: null },
        select: { id: true },
      }),
      prisma.brandTeamMember.findUnique({
        where: {
          brandId_userId: { brandId: orgId, userId: claim.targetUserId },
        },
        select: { role: true },
      }),
    ]);
    if (!session) return currentRole;
    if (!seat || seat.role === "OWNER") return currentRole;
  } catch {
    return currentRole;
  }

  // Cap OWNER → MANAGER (teamRole is binary; VA/EDITOR collapse to MANAGER).
  return "MANAGER";
}

/** Isolated so tests can mock `next/headers` without a request scope. */
async function importCookies() {
  const mod = await import("next/headers");
  return mod.cookies();
}
