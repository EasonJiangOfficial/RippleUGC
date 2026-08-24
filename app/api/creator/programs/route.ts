/**
 * GET /api/creator/programs
 *
 * Every program org the signed-in user should see in the Sidebar's per-program
 * nav group, each tagged with HOW they are attached to it (`relation`):
 *
 *  - "MEMBER" — a live `BrandMembership` (the org they JOINED). Unchanged from
 *    the original behavior of this route.
 *  - "OWNER"  — a COMMUNITY org they OWN: the community org's own login
 *    (`userId === orgId`, which holds no `BrandTeamMember` row for itself —
 *    mirrors `resolveViewerMembershipRole` in lib/team/manage.ts) or an "OWNER"
 *    `BrandTeamMember` seat.
 *  - "STAFF"  — a COMMUNITY org they hold a NON-owner `BrandTeamMember` seat on
 *    (MANAGER / HEAD_EDITOR / EDITOR / VA).
 *
 * WHY the union exists: ownership and membership live in DIFFERENT tables. A
 * community founder has NO `BrandMembership` row in their own community, so the
 * membership-only query this route used to run could not structurally see the
 * community they created — the reported bug ("I don't see my own community that
 * I've created as a creator. I only see the one I'm joined to").
 *
 * A person can hold MORE THAN ONE of these at once — ownership lives in
 * `BrandTeamMember`, membership in `BrandMembership`, so "I own this community
 * AND I am a student in it" is two rows in two tables, both true. This route
 * used to collapse them to the single highest-ranked one, which silently threw
 * the other away: an owner who was also a student saw only the student view
 * (owner, 2026-08-18: *"for orgs though if im an owner and student I should be
 * able to see both views ... or team member or student"*). It now reports ALL of
 * them in `relations`, rank-ordered. `relation` stays as the highest-ranked one
 * so an older client keeps working unchanged.
 *
 * The tags are REPORTED, not acted on, here: the client decides what to render
 * (see CreatorProgramNav). Keeping the decision on the client and the FACT on
 * the server means neither side has to re-derive the other's rule.
 *
 * This route grants NO access. It reports orgs the caller is already provably
 * attached to; every member/leader surface re-authorizes independently.
 *
 * Auth via the SAME impersonation-aware resolver
 * (lib/community/acting-user.ts) the creator-todos summary route uses —
 * admin "Log in as" is handled transparently there (requireSession already
 * resolves to the act-as target).
 *
 * READ-ONLY "View as": this route used to return a hard-coded EMPTY list for a
 * live preview, which is why a leader viewing one of their own members saw no
 * community nav at all — the member's Creator Catalyst surface simply was not
 * in the payload (owner, 2026-08-23: *"the impersonation should allow the org
 * leader ... to see basically everything except for other organziations"*).
 * It now runs the SAME query for the previewed member and then FENCES the
 * result to `acting.scopeOrgId` — the ONE org the cookie is bound to and the
 * live session proved it controls. So a leader of org A previewing member M
 * sees M's rows for A and NEVER M's rows for org B, even though M holds them.
 * The fence is applied to the RESULT of the union, so no branch of the union
 * can escape it. `scopeOrgId` null while impersonating stays an empty list
 * (fail closed).
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community/acting-user";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { isMemberBlockHidden } from "@/lib/org/member-blocks";

/** How the caller is attached to a program org. */
export type CreatorProgramRelation = "MEMBER" | "OWNER" | "STAFF";

export interface CreatorProgramRow {
  id: string;
  name: string;
  orgType: string | null;
  roadmapEnabled: boolean;
  opportunitiesEnabled: boolean;
  /**
   * Member-view BLOCK state for the Course tab (owner, 2026-08-08 — "allow
   * managers to turn off or on what blocks students see"). RESOLVED server-side
   * through the shared reconciler (lib/org/member-blocks.ts) so the sidebar
   * never re-derives the precedence rule, and so the raw hidden-key array is
   * not shipped. False → CreatorProgramNav drops the "Course" deep link, exactly
   * as it already drops Roadmap/Opportunities for their master toggles.
   */
  courseEnabled: boolean;
  /** Member-view BLOCK state for the Recorded calls tab. Same master shape and
   *  same reconciler as `courseEnabled` — Recorded calls is a Course twin. */
  recordedCallsEnabled: boolean;
  /**
   * Org-level To-Dos + Weekly Goals MASTER toggle
   * (`User.todosAndWeeklyGoalsEnabled`, owner 2026-08-09). False →
   * CreatorProgramNav drops BOTH deep links, exactly as it already drops
   * Roadmap/Opportunities/Course for their own gates — otherwise the sidebar
   * would keep pointing `?tab=todos` at a tab bar that no longer has the tab.
   */
  todosAndWeeklyGoalsEnabled: boolean;
  showMemberDashboardRoadmap: boolean;
  showMemberDashboardTodos: boolean;
  dashboardEnabled: boolean;
  resourcesEnabled: boolean;
  /**
   * The highest-ranked relation. Kept so a client that has not been updated for
   * `relations` behaves exactly as it did before.
   */
  relation: CreatorProgramRelation;
  /** EVERY relation the caller holds to this org, rank-ordered. Never empty. */
  relations: CreatorProgramRelation[];
}

/** The org columns every branch of the union selects. */
const ORG_SELECT = {
  id: true,
  name: true,
  brandName: true,
  orgType: true,
  roadmapEnabled: true,
  opportunitiesEnabled: true,
  // Per-block member visibility (owner, 2026-08-08). Both columns the shared
  // reconciler needs; neither is serialized — only the resolved `courseEnabled`
  // boolean is.
  hiddenMemberBlocks: true,
  showMemberCommunityAnalytics: true,
  showMemberDashboardRoadmap: true,
  showMemberDashboardTodos: true,
  // To-Dos + Weekly Goals MASTER toggle (owner, 2026-08-09).
  todosAndWeeklyGoalsEnabled: true,
} as const;

type OrgRow = {
  id: string;
  name: string | null;
  brandName: string | null;
  orgType: string | null;
  roadmapEnabled: boolean;
  opportunitiesEnabled: boolean;
  hiddenMemberBlocks?: string[] | null;
  showMemberCommunityAnalytics?: boolean | null;
  showMemberDashboardRoadmap?: boolean | null;
  showMemberDashboardTodos?: boolean | null;
  todosAndWeeklyGoalsEnabled?: boolean | null;
};

/**
 * ORDER only — no longer a dedup precedence. It used to decide which single
 * relation survived; it now decides which group the sidebar lists first, and
 * which one `relation` reports for an older client.
 *
 * MEMBER leads deliberately: it is the most direct route into the org — real
 * data, no preview needed — and leading with it keeps a row that renders as
 * MEMBER today behaving exactly as it does today.
 */
const RELATION_RANK: Record<CreatorProgramRelation, number> = {
  MEMBER: 0,
  OWNER: 1,
  STAFF: 2,
};

function toRow(org: OrgRow, relations: CreatorProgramRelation[]): CreatorProgramRow {
  const ranked = [...relations].sort((a, b) => RELATION_RANK[a] - RELATION_RANK[b]);
  return {
    id: org.id,
    name: org.brandName ?? org.name ?? "Untitled program",
    orgType: org.orgType,
    roadmapEnabled: org.roadmapEnabled !== false,
    opportunitiesEnabled: org.opportunitiesEnabled !== false,
    courseEnabled: !isMemberBlockHidden(org, "course"),
    recordedCallsEnabled: !isMemberBlockHidden(org, "recorded-calls"),
    // Fail OPEN on a null/absent column (a pre-migration or cached row): the
    // owner's directive is that these tabs default ON.
    todosAndWeeklyGoalsEnabled: org.todosAndWeeklyGoalsEnabled !== false,
    showMemberDashboardRoadmap: org.showMemberDashboardRoadmap !== false,
    showMemberDashboardTodos: org.showMemberDashboardTodos !== false,
    dashboardEnabled: !isMemberBlockHidden(org, "dashboard"),
    resourcesEnabled: !isMemberBlockHidden(org, "resources"),
    relation: ranked[0],
    relations: ranked,
  };
}

export async function GET() {
  const acting = await resolveActingUserId();
  if (acting.error) return acting.error;

  // While previewing, act as the member but never leave the bound org.
  const orgFence = acting.impersonating ? acting.scopeOrgId : null;
  if (acting.impersonating && !orgFence) {
    return NextResponse.json({ programs: [] });
  }

  const userId = acting.actingUserId;

  const [memberships, teamSeats, self] = await Promise.all([
    // JOINED programs — unchanged. Deliberately NOT filtered by orgType (the
    // API stays generic; the client renders community rows only).
    prisma.brandMembership.findMany({
      where: { creatorId: userId },
      select: { brand: { select: ORG_SELECT } },
    }),
    // OWNED / STAFFED programs, via the team table where ownership actually
    // lives. Scoped to COMMUNITY orgs: a BRAND org has no member-facing surface
    // for this nav group to link to, so surfacing one could only produce a dead
    // link (the same reason CreatorProgramNav renders community rows only).
    prisma.brandTeamMember.findMany({
      where: { userId, brand: { orgType: COMMUNITY_ORG_TYPE } },
      select: { role: true, brand: { select: ORG_SELECT } },
    }),
    // The caller's OWN row: a community org account logged in as itself owns
    // itself and holds no team seat for itself.
    prisma.user.findUnique({
      where: { id: userId },
      select: { ...ORG_SELECT, role: true },
    }),
  ]);

  // Merge by org id, ACCUMULATING every relation rather than picking one.
  const byId = new Map<
    string,
    { org: OrgRow; relations: Set<CreatorProgramRelation> }
  >();
  const add = (org: OrgRow, relation: CreatorProgramRelation) => {
    const existing = byId.get(org.id);
    if (existing) existing.relations.add(relation);
    else byId.set(org.id, { org, relations: new Set([relation]) });
  };

  for (const m of memberships) add(m.brand, "MEMBER");
  for (const seat of teamSeats) {
    add(seat.brand, seat.role === "OWNER" ? "OWNER" : "STAFF");
  }
  if (self && self.role === "BRAND" && self.orgType === COMMUNITY_ORG_TYPE) {
    add(self, "OWNER");
  }

  const programs = [...byId.values()]
    // CROSS-ORG BOUNDARY. Non-preview sessions have no fence (they see their
    // own orgs); a preview sees exactly one org and nothing else.
    .filter(({ org }) => orgFence === null || org.id === orgFence)
    .map(({ org, relations }) => toRow(org, [...relations]));
  return NextResponse.json({ programs });
}
