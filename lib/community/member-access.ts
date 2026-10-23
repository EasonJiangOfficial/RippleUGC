/**
 * Member-access guard for community course/roadmap routes.
 *
 * Resolves the ACTING member (via resolveActingUserId, so a leader "viewing as"
 * a member resolves to that member) and verifies a live BrandMembership to the
 * community. Returns the member id + their joinedAt (the anchor for
 * roadmap due dates). A leader hitting a member route as themselves is NOT a
 * member of their own community → 403 (they use the leader routes).
 *
 * That refusal still holds for every ambient session. The ONE exception, added
 * with the "Student view" feature, is a live, explicitly-entered, read-only
 * `rc_student_view` preview: a viewer who owns or staffs THIS community may read
 * its member shell as THEMSELVES (never as another member, never another
 * community). Nothing about a leader's or staffer's ordinary authority changed —
 * without the cookie this guard behaves exactly as it did before. See
 * lib/community/student-view.ts for the enforced invariants.
 *
 * This module is ALSO the single home of the impersonation→community
 * reconciliation ({@link reconcileImpersonatedCommunity}) shared by every
 * community-member surface (this guard, the Opportunities guard, and the
 * members-view leaderboard), so the CJ-7 binding lives in exactly ONE place.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { resolveStudentView } from "@/lib/community/student-view";
import {
  approvedEditorSince,
  isPlatformCourseOrg,
} from "@/lib/editor/course-access";
import {
  isMemberBlockHidden,
  type MemberBlockKey,
} from "@/lib/org/member-blocks";

export type CommunityMember =
  | {
      memberId: string;
      joinedAt: Date;
      /**
       * True when admission came from a live, self-scoped "Student view"
       * preview rather than a real `BrandMembership` — the viewer owns or
       * staffs this community and is looking at their OWN empty member shell.
       * `memberId` is still the VIEWER's own id (never another member's), so
       * every downstream per-member read stays self-scoped.
       */
      preview: boolean;
      error: null;
    }
  | { memberId: null; joinedAt: null; preview: false; error: NextResponse };

/**
 * CJ-7 / panel CV-1 / J2-3: the SINGLE impersonation→community reconciliation
 * predicate. An active impersonation ("view as") is bound to the ONE community
 * the leader controls (`acting.leaderId`); a leader of A viewing a member M who
 * is ALSO shared with community B must NEVER reach B's surfaces through it. TRUE
 * when the impersonation is bound to a DIFFERENT community than the one accessed.
 * A non-impersonated caller is never reconciled (their own membership is the
 * boundary). Route handlers wrap this in {@link reconcileImpersonatedCommunity}
 * (→ 404 NextResponse); SSR pages call it directly then `notFound()`.
 */
export function isImpersonationCommunityMismatch(
  acting: { impersonating: boolean; leaderId: string | null },
  communityId: string,
): boolean {
  return acting.impersonating && acting.leaderId !== communityId;
}

/**
 * Route-handler wrapper around {@link isImpersonationCommunityMismatch}: returns
 * a 404 "Community not found" response to short-circuit on (so B's org, branding,
 * and flags are never revealed), or null to proceed. Called by every
 * community-member surface BEFORE any target-community query.
 */
export function reconcileImpersonatedCommunity(
  acting: { impersonating: boolean; leaderId: string | null },
  communityId: string,
): NextResponse | null {
  if (isImpersonationCommunityMismatch(acting, communityId)) {
    return NextResponse.json({ error: "Community not found" }, { status: 404 });
  }
  return null;
}

/** Options for {@link requireCommunityMember}. */
export interface RequireCommunityMemberOptions {
  /**
   * Also require that this MEMBER-VIEW BLOCK is switched on for the org (owner,
   * 2026-08-08: *"allow managers to turn off or on what blocks students see"*).
   * Only "master"-kind block keys belong here — the ones whose whole
   * member-facing feature goes out of effect, not the payload-only ones. See
   * lib/org/member-blocks.ts.
   *
   * ORDERING: checked AFTER membership, deliberately, exactly like the
   * Opportunities guard checks `opportunitiesEnabled` after membership — a
   * non-member must never learn which blocks an org has hidden. The refusal is
   * a 404 (not a 403) for the same reason `opportunities_disabled` is: to a
   * member, a switched-off feature and a non-existent one are the same thing.
   *
   * Omit it and NO org row is read at all, so every existing call site keeps
   * its exact query profile.
   */
  block?: MemberBlockKey;
  /**
   * Admit an APPROVED, ACTIVE Ripple editor as a member — of THE PLATFORM ORG
   * AND NOTHING ELSE (owner, 2026-08-14: the editor-training course).
   *
   * The editor course is a `Course` row on the platform org, and the learner
   * surfaces (member course tree, lesson play, playhead progress, finish) all
   * funnel through this one guard — so admitting the editor HERE is what makes
   * all four work, instead of forking four handlers.
   *
   * ⚠️ WHY THIS CANNOT LEAK A CUSTOMER ORG. The branch first requires
   * `communityId` to be the platform org (`isPlatformOrg = true`). For every
   * other org id it is a NO-OP, byte-identical to omitting the flag — so the
   * routes that pass it unconditionally (they receive the org id from the
   * lesson, not the client) still refuse an editor on a brand's or community's
   * course exactly as before. And it is OPT-IN, so no other member surface
   * (roadmap, opportunities, leaderboards) admits editors at all.
   *
   * Ordering: checked only AFTER a real `BrandMembership` misses, and the block
   * gate is applied to it just like a real member's.
   */
  allowPlatformEditor?: boolean;
  /**
   * Team members tab gate. After membership, 404 when the org hid that
   * member-dashboard surface. Same ordering as `block`.
   */
  memberDashboard?: "roadmap" | "todos";
}

export async function requireCommunityMember(
  communityId: string,
  options?: RequireCommunityMemberOptions,
): Promise<CommunityMember> {
  const acting = await resolveActingUserId();
  if (acting.error || !acting.actingUserId) {
    return {
      memberId: null,
      joinedAt: null,
      preview: false,
      error:
        acting.error ??
        NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  // J2-3: reconcile the impersonation binding BEFORE any target-community query
  // (course/roadmap/lesson member routes all flow through here).
  const mismatch = reconcileImpersonatedCommunity(acting, communityId);
  if (mismatch) {
    return { memberId: null, joinedAt: null, preview: false, error: mismatch };
  }

  /**
   * BLOCK GATE (owner, 2026-08-08). Runs only for a PROVEN member/previewer and
   * only when the caller asked for a block — so a non-member never learns the
   * org's block settings, and a call site that passes no block never issues this
   * query. Hidden → the SAME 404 shape the Opportunities master toggle uses.
   */
  const blockGate = async (): Promise<NextResponse | null> => {
    const block = options?.block;
    if (!block) return null;
    const org = await prisma.user.findUnique({
      where: { id: communityId },
      select: { hiddenMemberBlocks: true, showMemberCommunityAnalytics: true },
    });
    // Fail OPEN on a missing row: this guard's job is membership, and the org's
    // existence is already proven by the membership row that got us here. A
    // read that returns nothing must not invent a hide that the manager never
    // configured (matches every other flag on this row: absent → default ON).
    if (!org) return null;
    if (!isMemberBlockHidden(org, block)) return null;
    return NextResponse.json({ error: `${block}_hidden` }, { status: 404 });
  };

  const memberDashboardGate = async (): Promise<NextResponse | null> => {
    const tab = options?.memberDashboard;
    if (!tab) return null;
    const org = await prisma.user.findUnique({
      where: { id: communityId },
      select: {
        showMemberDashboardRoadmap: true,
        showMemberDashboardTodos: true,
        roadmapEnabled: true,
        todosAndWeeklyGoalsEnabled: true,
      },
    });
    if (!org) return null;
    if (tab === "roadmap") {
      if (
        org.showMemberDashboardRoadmap === false ||
        org.roadmapEnabled === false
      ) {
        return NextResponse.json({ error: "roadmap_hidden" }, { status: 404 });
      }
      return null;
    }
    if (
      org.showMemberDashboardTodos === false ||
      org.todosAndWeeklyGoalsEnabled === false
    ) {
      return NextResponse.json({ error: "todos_hidden" }, { status: 404 });
    }
    return null;
  };

  const membership = await prisma.brandMembership.findUnique({
    where: {
      brandId_creatorId: { brandId: communityId, creatorId: acting.actingUserId },
    },
    select: { joinedAt: true },
  });
  if (membership) {
    const blocked = (await blockGate()) ?? (await memberDashboardGate());
    if (blocked) {
      return { memberId: null, joinedAt: null, preview: false, error: blocked };
    }
    return {
      memberId: acting.actingUserId,
      joinedAt: membership.joinedAt,
      preview: false,
      error: null,
    };
  }

  // No live membership. The Ripple editor-training course lives on the PLATFORM
  // org, whose "members" are its approved editors rather than BrandMembership
  // rows. Opt-in per call site and gated on `isPlatformOrg`, so this is a no-op
  // for every customer org (see `allowPlatformEditor`).
  if (options?.allowPlatformEditor && (await isPlatformCourseOrg(communityId))) {
    const approvedAt = await approvedEditorSince(acting.actingUserId);
    if (approvedAt) {
      const blocked = await blockGate();
      if (blocked) {
        return { memberId: null, joinedAt: null, preview: false, error: blocked };
      }
      return {
        memberId: acting.actingUserId,
        joinedAt: approvedAt,
        preview: false,
        error: null,
      };
    }
  }

  // BEFORE 403-ing, allow exactly one narrow, explicitly
  // entered exception: a live "Student view" preview held by the LIVE session
  // user for THIS community, which they own or staff. Everything about the
  // refusal above is unchanged for everyone else — with no `rc_student_view`
  // cookie this branch is a no-op and the 403 below fires exactly as before.
  //
  // Pinned to `acting.sessionUserId` (the REAL logged-in user), never the acting
  // id, and skipped outright under an impersonation — a preview must never
  // compose with an identity swap. The returned memberId is the VIEWER's own,
  // so downstream per-member reads return the viewer's own (empty) data and no
  // other member's private data is reachable. See lib/community/student-view.ts.
  if (!acting.impersonating) {
    const preview = await resolveStudentView(communityId, acting.sessionUserId);
    if (preview.active) {
      // Student view is a PREVIEW OF THE MEMBER SURFACE, so it must honour the
      // block gate too — otherwise the one surface built to show a leader what
      // their members see would be the one surface that lies about it.
      const blocked = (await blockGate()) ?? (await memberDashboardGate());
      if (blocked) {
        return { memberId: null, joinedAt: null, preview: false, error: blocked };
      }
      return {
        memberId: preview.viewerUserId,
        joinedAt: preview.joinedAt,
        preview: true,
        error: null,
      };
    }
  }

  return {
    memberId: null,
    joinedAt: null,
    preview: false,
    error: NextResponse.json(
      { error: "You are not a member of this community" },
      { status: 403 },
    ),
  };
}
