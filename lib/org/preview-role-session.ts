/**
 * "Preview as a team-member role" — the SEAT-SURFACE resolver.
 *
 * `lib/org/preview-role.ts` (`applyPreviewRoleCap`) answers one half of the
 * question a previewing owner is asking: *what am I no longer allowed to do?*
 * It caps the owner's effective `teamRole` OWNER → MANAGER inside
 * `requireOrgSession`, so every owner-only gate on the LEADER dashboard starts
 * 403-ing.
 *
 * It never answered the other half — *what does that seat actually look like?*
 * A VA works at `/va`, an editor at `/editor`; neither surface is reachable
 * from the leader dashboard, and neither `requireVa()` nor `requireEditor()`
 * ever consulted the preview cookie. An owner who "previewed as" their editor
 * was bounced off `/editor` by middleware and, on the dashboard, saw a MANAGER
 * (the cap collapses VA/EDITOR/HEAD_EDITOR to MANAGER because `teamRole` is
 * binary). That is the whole of the "view-as is super inaccurate" report: the
 * preview showed a role the previewed person does not hold, on a surface they
 * never use.
 *
 * This module closes it WITHOUT a fifth view-as mechanism. It reads the SAME
 * `rc_preview_role` cookie, the SAME `PreviewRoleSession` audit row and the
 * SAME live-seat invariant, and resolves the claim into "act as this seat, on
 * this org, read-only" for the staff-workspace guards.
 *
 * ── SECURITY (this is an authorisation boundary, not a UI affordance) ──
 *  - SIGNED + AUDIENCE-PINNED: `verifyPreviewRoleToken` rejects a forged token
 *    and a View-as / admin / student-view token replayed under this name.
 *  - OWNER-ONLY, RE-CHECKED HERE: the start route is owner-only, but a cookie
 *    outlives the request that minted it, so the live session user must STILL
 *    own `claim.orgId` on every read (org's own login, or a live `OWNER`
 *    `BrandTeamMember` seat). A manager who somehow holds a cookie gets
 *    nothing.
 *  - ORG-BOUND, SINGLE ORG: callers scope EVERY query to `claim.orgId` alone.
 *    The previewed staffer may hold seats in several orgs (editors explicitly
 *    do — lib/editor/auth.ts is multi-seat); org A's owner must see ONLY org A's
 *    work. Never widen a preview to the target's other seats.
 *  - LIVE SEAT + LIVE AUDIT: the audit row must be un-ended (server-side
 *    revocation) and the target must STILL hold that exact non-owner seat.
 *  - NEVER ESCALATES: an `OWNER` target seat is refused, so a preview can only
 *    ever move sideways/down into a non-owner staff surface. It is not admin.
 *  - PRECEDENCE / NO NESTING: the two REAL impersonations win — with an
 *    `admin_impersonation` or `rc_impersonate` cookie present this yields
 *    entirely, matching `applyPreviewRoleCap`.
 *  - READ-ONLY: enforced OUT OF BAND by the middleware non-GET wall
 *    (lib/community/mutation-guard.ts) on cookie PRESENCE, so it covers every
 *    /api path uniformly, including routes written after this one. This module
 *    never authorizes a write.
 *  - FAIL-CLOSED to "not previewing": any DB error, missing request scope, or
 *    failed check returns `null`, i.e. the caller's ordinary rules apply
 *    unchanged. Off-preview this module is a no-op.
 *
 * NOT Edge-safe (imports Prisma). The middleware gate uses the Edge-safe
 * cookie/verify helpers in lib/org/preview-role-cookie.ts instead.
 */
import { prisma } from "@/lib/prisma";
import {
  PREVIEW_ROLE_COOKIE,
  verifyPreviewRoleToken,
  type PreviewRole,
  type PreviewRoleClaim,
} from "@/lib/org/preview-role-cookie";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { ADMIN_IMPERSONATION_COOKIE } from "@/lib/admin/impersonation-cookie";

/** A live, fully re-validated seat preview. */
export interface LivePreviewRole extends PreviewRoleClaim {
  /** Always true — the surface must refuse writes and say so. */
  readOnly: true;
}

/** Isolated so tests can mock `next/headers` without a request scope. */
async function importCookies() {
  const mod = await import("next/headers");
  return mod.cookies();
}

/**
 * Resolve a live seat preview for `viewerUserId`, restricted to `allowedRoles`.
 *
 * Returns `null` — "not previewing", the caller's ordinary rules apply — unless
 * EVERY invariant in the module header holds AND the previewed seat's role is
 * one of `allowedRoles`. Passing the role filter is what keeps a VA preview out
 * of `/editor` and an editor preview out of `/va`.
 */
export async function resolveLivePreviewRole(
  viewerUserId: string | null | undefined,
  allowedRoles: readonly PreviewRole[],
): Promise<LivePreviewRole | null> {
  if (!viewerUserId) return null;

  // Outside a request scope (unit tests / non-request server code) there is no
  // preview → byte-identical to off-preview.
  let store: Awaited<ReturnType<typeof importCookies>>;
  try {
    store = await importCookies();
  } catch {
    return null;
  }

  // Precedence: the two REAL impersonations own the acting identity.
  if (
    store.get(ADMIN_IMPERSONATION_COOKIE)?.value ||
    store.get(IMPERSONATION_COOKIE)?.value
  ) {
    return null;
  }

  const claim = await verifyPreviewRoleToken(
    store.get(PREVIEW_ROLE_COOKIE)?.value,
  );
  if (!claim) return null;
  if (!allowedRoles.includes(claim.role)) return null;
  // Defensive: `verifyPreviewRoleToken` already rejects OWNER; never escalate.
  if ((claim.role as string) === "OWNER") return null;
  // A preview is never a self-swap.
  if (claim.targetUserId === viewerUserId) return null;

  try {
    const [session, viewerSeat, org, targetSeat] = await Promise.all([
      // Live audit row — the server-side revocation handle.
      prisma.previewRoleSession.findFirst({
        where: { id: claim.previewId, orgId: claim.orgId, endedAt: null },
        select: { id: true },
      }),
      // OWNER standing #1: a live OWNER seat on this org.
      prisma.brandTeamMember.findUnique({
        where: { brandId_userId: { brandId: claim.orgId, userId: viewerUserId } },
        select: { role: true },
      }),
      // OWNER standing #2: the org's OWN login (which holds no seat of its own).
      prisma.user.findUnique({
        where: { id: claim.orgId },
        select: { id: true, role: true },
      }),
      // The previewed seat must STILL exist, still be non-owner, and still be
      // the role the cookie claims — a demoted/removed staffer stops the
      // preview mid-session.
      prisma.brandTeamMember.findUnique({
        where: {
          brandId_userId: { brandId: claim.orgId, userId: claim.targetUserId },
        },
        select: { role: true },
      }),
    ]);

    if (!session) return null;
    if (!org || org.role !== "BRAND") return null;

    const viewerOwnsOrg =
      viewerUserId === claim.orgId || viewerSeat?.role === "OWNER";
    if (!viewerOwnsOrg) return null;

    if (!targetSeat) return null;
    if (targetSeat.role === "OWNER") return null;
    if (targetSeat.role !== claim.role) return null;
  } catch {
    return null;
  }

  return { ...claim, readOnly: true };
}
