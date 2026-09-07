/**
 * CREATOR-FACING community page (member view).
 *
 * Reached when a creator clicks a "Community" card on /campaigns. This is a
 * COMPLETELY DIFFERENT surface from the normal campaign detail — it shows the
 * OTHER creators in the community, their videos and metrics, in a leaderboard
 * ranked by views with the viewer highlighted. NO money/earnings/payment
 * anywhere.
 *
 * Lives OUTSIDE the leader-guarding `app/community/layout.tsx` (that layout
 * bounces non-leaders to /dashboard, which would lock members out). Access is
 * enforced server-side by the member-guarded
 * `GET /api/community/[communityId]/members-view` (403 for non-members).
 *
 * `[communityId]` is the COMMUNITY org id directly. The campaigns "Community"
 * card link (handled during integration) points here. See
 * docs/plans/community-feature.md.
 */
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { isImpersonationCommunityMismatch } from "@/lib/community/member-access";
import { resolveStudentView } from "@/lib/community/student-view";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/gating";
import { parseBrandThemeColors } from "@/lib/brand-theme";
import { BrandThemeStyle } from "@/components/brand/BrandThemeStyle";
import { CommunityMemberTabs } from "@/components/community/CommunityMemberTabs";
import { isMemberBlockHidden } from "@/lib/org/member-blocks";

// Per-viewer org page backed by Postgres; never prerendered. See
// __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";
import {
  isStudentNavTab,
  visibleStudentNavTabs,
} from "@/lib/community/student-nav";

interface PageProps {
  params: Promise<{ communityId: string }>;
  searchParams?: Promise<{ tab?: string }>;
}

/**
 * CREATOR-FACING community member page.
 *
 * SERVER-AUTHORIZED before ANY org field is read (codex finding 13). This page
 * previously read `User.brandColors` with NO auth — an unauthenticated or
 * non-member visitor could probe a community's branding (and, once the
 * Opportunities flag was added, would read it too). The authorization now runs
 * FIRST, ordered so a non-member is denied BEFORE the sensitive org fields
 * (`brandColors`, `opportunitiesEnabled`, `roadmapEnabled`) are ever selected:
 *
 *   1. session identity (impersonation-aware) — no session → notFound().
 *   2. the target is a real role=BRAND, orgType=COMMUNITY org — else notFound().
 *   3. a live BrandMembership for the acting user — else notFound().
 *   4. ONLY THEN read brandColors + opportunitiesEnabled + roadmapEnabled +
 *      todosAndWeeklyGoalsEnabled and hand the validated flags to
 *      CommunityMemberTabs (which omits the Opportunities tab and resets a
 *      disabled `?tab=opportunities` deep-link when that flag is false, drops
 *      the Roadmap tab entirely when its org-level MASTER toggle is off, and
 *      drops BOTH the To-Dos and Weekly Goals tabs when the org switched their
 *      shared MASTER toggle off).
 *
 * `notFound()` (not a 403) is used throughout so a non-member learns nothing
 * about the community — including whether Opportunities or Roadmap is enabled.
 */
export default async function CommunityMemberViewPage({
  params,
  searchParams,
}: PageProps) {
  const { communityId } = await params;

  // 1. Authenticate — identity comes from the SESSION, never the client. A
  //    leader "viewing as" a member resolves to the impersonated creator.
  const { userId: sessionUserId, error } = await requireSession();
  if (error || !sessionUserId) notFound();
  const acting = await resolveActingUserId(sessionUserId);
  const userId = acting.actingUserId ?? sessionUserId;

  // 1b. J2-3 (was CJ-7): reconcile the impersonation binding via the ONE shared
  // predicate (lib/community/member-access) BEFORE any org field is read → a
  // leader of A "viewing as" a member shared with B cannot render B's member page
  // through the impersonation. notFound() (learns nothing); the member's OWN,
  // non-impersonated access is unaffected.
  if (isImpersonationCommunityMismatch(acting, communityId)) notFound();

  // 2. The target must be a real role=BRAND, orgType=COMMUNITY org. Selected
  //    WITHOUT brandColors/opportunitiesEnabled/roadmapEnabled — existence/type
  //    only, so no org data or feature-flag state is read for a would-be
  //    non-member yet.
  const org = await prisma.user.findUnique({
    where: { id: communityId },
    select: { role: true, orgType: true },
  });
  if (!org || org.role !== "BRAND" || org.orgType !== COMMUNITY_ORG_TYPE) {
    notFound();
  }

  // 3. Live membership — a non-member is denied HERE, before any org field or
  //    the Opportunities/Roadmap flags are read. Ordered ahead of the field
  //    read so a non-member never learns either flag (codex finding 13).
  const membership = await prisma.brandMembership.findUnique({
    where: {
      brandId_creatorId: { brandId: communityId, creatorId: userId },
    },
    select: { id: true },
  });
  // 3b. "Student view": the ONE narrow exception to the notFound() above — a
  //     live, explicitly entered, read-only preview held by the LIVE session
  //     user (`sessionUserId`, never the acting id) for THIS community, which
  //     they own or staff. Skipped under an impersonation so a preview can never
  //     compose with an identity swap. With no `rc_student_view` cookie this is
  //     a no-op and a non-member still learns nothing (same notFound()).
  //     The preview keeps the acting identity as the viewer's own, so the
  //     per-member tabs below render the viewer's OWN empty progress — never
  //     another member's. The persistent teal StudentViewBanner (mounted in
  //     AppLayout) is the visible affordance. See lib/community/student-view.ts.
  if (!membership) {
    const preview = acting.impersonating
      ? { active: false as const }
      : await resolveStudentView(communityId, sessionUserId);
    if (!preview.active) notFound();
  }

  // 4. ONLY NOW read the org fields. brandColors themes every tab at the PAGE
  //    level so `--color-primary` covers every tab, including Roadmap's
  //    journey trail (the per-tab mount inside MemberLeaderboardClient only
  //    themed Members). opportunitiesEnabled gates the member Opportunities
  //    tab — fail OPEN (`?? true`), same as Roadmap: a missing flag must
  //    never invent a hide the manager did not save. roadmapEnabled gates
  //    the Roadmap tab — fail OPEN (`?? true`), matching the Sidebar.
  const communityFields = await prisma.user.findUnique({
    where: { id: communityId },
    select: {
      brandColors: true,
      opportunitiesEnabled: true,
      roadmapEnabled: true,
      // PER-BLOCK member visibility (owner, 2026-08-08). Read on the SAME query
      // as the other member-facing flags — no extra round trip, and (like them)
      // only AFTER the membership guard above, so a non-member never learns
      // which blocks this community hides.
      hiddenMemberBlocks: true,
      showMemberCommunityAnalytics: true,
      showMemberDashboardRoadmap: true,
      showMemberDashboardTodos: true,
      // To-Dos + Weekly Goals MASTER toggle (owner, 2026-08-09). Same query,
      // same post-membership ordering as the flags above, for the same reason:
      // a non-member never learns which features this community switched off.
      todosAndWeeklyGoalsEnabled: true,
    },
  });
  const theme = parseBrandThemeColors(communityFields?.brandColors ?? null);
  const opportunitiesEnabled = communityFields?.opportunitiesEnabled ?? true;
  const roadmapEnabled = communityFields?.roadmapEnabled ?? true;
  // The Course tab is a "master"-kind block: dropping the tab here is only the
  // visible half — every member-facing course route also 404s
  // (requireCommunityMember(..., { block: "course" })), so this is not a CSS
  // hide. Fail OPEN on a missing row (`?? {}` → nothing hidden), matching the
  // roadmapEnabled convention: a read that returns nothing must never invent a
  // hide the manager did not configure.
  const courseEnabled = !isMemberBlockHidden(
    communityFields ?? {},
    "course",
  );
  // Recorded calls tab follows the same master-block pattern as Course: a
  // Course twin (kind=RECORDED_CALLS), fail OPEN on a missing row.
  const recordedCallsEnabled = !isMemberBlockHidden(
    communityFields ?? {},
    "recorded-calls",
  );
  const dashboardEnabled = !isMemberBlockHidden(
    communityFields ?? {},
    "dashboard",
  );
  const resourcesEnabled = !isMemberBlockHidden(
    communityFields ?? {},
    "resources",
  );
  // To-Dos + Weekly Goals MASTER toggle. Fail OPEN (`?? true`), matching
  // roadmapEnabled: the owner's directive is that these default ON, so a read
  // that returns nothing must never invent a hide. Dropping the two tabs here
  // is the visible half only — the member to-do/weekly-goal payloads withhold
  // this org's assigned rows too, so a deep link cannot reach them.
  const todosAndWeeklyGoalsEnabled =
    communityFields?.todosAndWeeklyGoalsEnabled ?? true;
  const showMemberDashboardRoadmap =
    communityFields?.showMemberDashboardRoadmap ?? true;
  const showMemberDashboardTodos =
    communityFields?.showMemberDashboardTodos ?? true;

  const requestedTab = searchParams
    ? (await searchParams).tab
    : undefined;
  if (requestedTab && isStudentNavTab(requestedTab)) {
    const visible = visibleStudentNavTabs({
      courseEnabled,
      recordedCallsEnabled,
      opportunitiesEnabled,
      roadmapEnabled,
      todosAndWeeklyGoalsEnabled,
      showMemberDashboardRoadmap,
      showMemberDashboardTodos,
      dashboardEnabled,
      resourcesEnabled,
    });
    if (!visible.includes(requestedTab)) notFound();
  }

  return (
    <div className="container mx-auto px-4 py-8">
      <BrandThemeStyle colors={theme} />
      {/* Suspense boundary: CommunityMemberTabs reads `?tab=` via
          useSearchParams, which Next requires to be wrapped. */}
      <Suspense fallback={null}>
        <CommunityMemberTabs
          communityId={communityId}
          opportunitiesEnabled={opportunitiesEnabled}
          roadmapEnabled={roadmapEnabled}
          courseEnabled={courseEnabled}
          recordedCallsEnabled={recordedCallsEnabled}
          todosAndWeeklyGoalsEnabled={todosAndWeeklyGoalsEnabled}
          showMemberDashboardRoadmap={showMemberDashboardRoadmap}
          showMemberDashboardTodos={showMemberDashboardTodos}
          dashboardEnabled={dashboardEnabled}
          resourcesEnabled={resourcesEnabled}
        />
      </Suspense>
    </div>
  );
}
