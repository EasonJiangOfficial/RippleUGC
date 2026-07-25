/**
 * "Student view" — the server enforcement chokepoint.
 *
 * A community founder has NO `BrandMembership` row in their own community
 * (verified in production: 0 of 3 communities have one), so every member
 * surface — which resolves membership through `requireCommunityMember` and
 * friends — correctly refuses them: *"A leader hitting a member route as
 * themselves is NOT a member of their own community → 403 (they use the leader
 * routes)."* That refusal is deliberate and stays in place for everyone.
 *
 * This module adds ONE narrow, explicitly-entered, audited exception on top of
 * it: while a valid `rc_student_view` cookie is live, the viewer may read the
 * member SHELL of a community THEY THEMSELVES own or staff.
 *
 * INVARIANTS (all enforced in {@link resolveStudentView}):
 *  - SELF-SCOPED, NEVER AN IDENTITY SWAP. The acting user id is unchanged. The
 *    preview returns the VIEWER's own id as the member id, so every per-member
 *    surface (to-dos, weekly goals, progress log, roadmap progress, opportunity
 *    applications) resolves against the viewer's OWN row and returns their OWN —
 *    empty — data. No other member's private data is reachable through it. This
 *    is the property that makes it safe where widening `requireCommunityMember`
 *    for all staff would not have been.
 *  - COMMUNITY-BOUND. `claim.communityId` must equal the community being read.
 *    One preview unlocks exactly one community — never a second one the viewer
 *    also owns, and never one they do not.
 *  - VIEWER-BOUND. `claim.viewerUserId` must equal the LIVE session user. A
 *    stolen or replayed cookie is inert in anyone else's browser; the cookie is
 *    a capability for the person who minted it and nobody else.
 *  - LIVE STANDING RE-CHECKED ON EVERY READ. The viewer must STILL own or staff
 *    the community (owner seat removed / community deleted ⇒ the preview dies
 *    mid-session), and the audit row must still be un-ended (server-side
 *    revocation).
 *  - PRECEDENCE / NO NESTING. The two REAL impersonations win: with an
 *    `admin_impersonation` or `rc_impersonate` cookie present the preview yields
 *    entirely (they own the acting identity; the start route also refuses to
 *    begin under them). A preview must never compose with an identity swap.
 *  - READ-ONLY. Enforced OUT OF BAND by the middleware non-GET wall
 *    (lib/community/mutation-guard.ts) — cookie presence alone blocks every
 *    non-GET /api request except the exit handler, so it cannot be bypassed by a
 *    route that forgets to guard itself. This module never authorizes a write.
 *  - FAIL-CLOSED. Any DB error, missing request scope, or failed check returns
 *    "not previewing" — i.e. the caller's ordinary membership rules apply
 *    unchanged. Off-preview this module is byte-identical to no-op.
 *
 * NOT Edge-safe (imports Prisma). The middleware read-only wall uses the
 * Edge-safe cookie-name constant instead (lib/community/student-view-cookie.ts).
 */
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import {
  STUDENT_VIEW_COOKIE,
  verifyStudentViewToken,
  type StudentViewRelation,
} from "@/lib/community/student-view-cookie";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { ADMIN_IMPERSONATION_COOKIE } from "@/lib/admin/impersonation-cookie";

/** A live student-view preview, resolved and re-verified against the DB. */
export interface ActiveStudentView {
  active: true;
  /** The community the preview is bound to (=== the one being read). */
  communityId: string;
  /** The viewer — unchanged from the live session. Never another user. */
  viewerUserId: string;
  /** The viewer's CURRENT standing (re-read live, not the minted claim). */
  relation: StudentViewRelation;
  /**
   * Membership anchor handed to member surfaces in place of
   * `BrandMembership.joinedAt`. The preview's own start time, so the roadmap
   * renders as it would for a brand-new student joining today — which is
   * exactly the question a founder opens this to answer.
   */
  joinedAt: Date;
}

export type StudentViewState = ActiveStudentView | { active: false };

const NOT_PREVIEWING: StudentViewState = { active: false };

/**
 * The SINGLE authority on "may `userId` preview `communityId`?" — used by the
 * start route (to authorize minting) AND by every read (to re-verify live
 * standing). Returns the viewer's relation, or `null` when they have no
 * standing at all.
 *
 * Ownership is read the same way the rest of the app reads it:
 *  - the community org's OWN login (`userId === communityId`) is the OWNER —
 *    the org account holds no `BrandTeamMember` row for itself (mirrors
 *    `resolveViewerMembershipRole`, lib/team/manage.ts).
 *  - otherwise a live `BrandTeamMember` seat: role "OWNER" ⇒ OWNER, any other
 *    seat (MANAGER / HEAD_EDITOR / EDITOR / VA) ⇒ STAFF.
 *
 * The target must be a real role=BRAND, orgType=COMMUNITY org — a brand org, a
 * plain user, or a missing row all resolve to `null`, so this can never be used
 * as an existence oracle for non-community rows.
 */
export async function resolveCommunityRelation(
  communityId: string,
  userId: string,
): Promise<StudentViewRelation | null> {
  const org = await prisma.user.findUnique({
    where: { id: communityId },
    select: { role: true, orgType: true },
  });
  if (!org || org.role !== "BRAND" || org.orgType !== COMMUNITY_ORG_TYPE) {
    return null;
  }

  // The community org's own login owns itself.
  if (userId === communityId) return "OWNER";

  const seat = await prisma.brandTeamMember.findUnique({
    where: { brandId_userId: { brandId: communityId, userId } },
    select: { role: true },
  });
  if (!seat) return null;
  return seat.role === "OWNER" ? "OWNER" : "STAFF";
}

/** Isolated so tests can mock `next/headers` without a request scope. */
async function importCookies() {
  const mod = await import("next/headers");
  return mod.cookies();
}

/**
 * Resolve the live student-view preview for `communityId` and `sessionUserId`,
 * enforcing every invariant in the module header. `sessionUserId` MUST be the
 * REAL logged-in user (never an acting/impersonated id) — it is the value
 * `claim.viewerUserId` is pinned to.
 *
 * Returns `{ active: false }` for every failure mode, so callers can treat a
 * non-preview exactly as they did before this feature existed.
 */
export async function resolveStudentView(
  communityId: string,
  sessionUserId: string | null | undefined,
): Promise<StudentViewState> {
  if (!sessionUserId) return NOT_PREVIEWING;

  // Read the request-scoped cookies. Outside a request scope (unit tests /
  // non-request server code) there is no preview → byte-identical off-preview.
  let store: Awaited<ReturnType<typeof importCookies>>;
  try {
    store = await importCookies();
  } catch {
    return NOT_PREVIEWING;
  }

  // Precedence: the two REAL impersonations own the acting identity (no nesting).
  if (
    store.get(ADMIN_IMPERSONATION_COOKIE)?.value ||
    store.get(IMPERSONATION_COOKIE)?.value
  ) {
    return NOT_PREVIEWING;
  }

  const claim = await verifyStudentViewToken(
    store.get(STUDENT_VIEW_COOKIE)?.value,
  );
  if (!claim) return NOT_PREVIEWING;

  // COMMUNITY-BOUND: one preview unlocks exactly one community.
  if (claim.communityId !== communityId) return NOT_PREVIEWING;
  // VIEWER-BOUND: a cookie replayed in someone else's browser is inert.
  if (claim.viewerUserId !== sessionUserId) return NOT_PREVIEWING;

  // Live audit row + live standing. Fail-closed to not-previewing on any error.
  try {
    const [session, relation] = await Promise.all([
      prisma.communityStudentViewSession.findFirst({
        where: {
          id: claim.previewId,
          communityId,
          viewerUserId: sessionUserId,
          endedAt: null,
        },
        select: { startedAt: true },
      }),
      resolveCommunityRelation(communityId, sessionUserId),
    ]);
    if (!session) return NOT_PREVIEWING;
    // Standing is re-read LIVE — a removed seat kills an in-flight preview.
    if (!relation) return NOT_PREVIEWING;

    return {
      active: true,
      communityId,
      viewerUserId: sessionUserId,
      relation,
      joinedAt: session.startedAt,
    };
  } catch {
    return NOT_PREVIEWING;
  }
}
