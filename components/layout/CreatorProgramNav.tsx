"use client";

/**
 * Program (community) nav sections — rendered INSIDE the one sidebar nav list,
 * not as a second nav of its own.
 *
 * It used to render a "Communities" super-header with one per-program
 * COLLAPSIBLE dropdown, which read as a whole second nav bar stacked under the
 * real one (owner: *"theres 2 different parts of the nav bar for some reaosn,
 * combine it into the collapsable one"*). It is now a plain run of labelled
 * SECTIONS in exactly the sidebar's own pattern — the same uppercase heading,
 * the same divider rule, the same item row, and the same icon rail when the
 * sidebar is collapsed. Sidebar.tsx mounts it inside its <LayoutGroup>, so the
 * result is ONE list a reader scrolls top to bottom.
 *
 * WHICH HAT: the heading leads with the relation, then the org name
 * ("Student · Acme", "Owner · Acme"), so a person who is BOTH staff and a
 * member of the same org sees two labelled groups and can tell them apart —
 * the leader group keeps its existing "Community" heading from Sidebar.tsx.
 * Hat first, name second, because the name is what truncates in a 240px rail.
 *
 * Fetches GET /api/creator/programs on mount and renders by that route's
 * `relation` discriminator:
 *
 *  - "MEMBER" (a community they JOINED) — deep links into that community's
 *    member view (/community-view/[id]?tab=...), omitting any tab the org has
 *    switched off via its master toggles (mirrors CommunityMemberTabs' own
 *    visible-tab logic, through the shared lib/community/student-nav.ts).
 *  - "OWNER" (a community they CREATED) — the leader dashboard they can already
 *    reach, plus "Student view", which starts a read-only self-scoped preview
 *    and lands on the member surface. Deliberately NOT the member tab links: a
 *    founder holds no BrandMembership in their own community, so those deep
 *    links would 404 for them. Never a dead link. The "Leader dashboard" entry
 *    is DROPPED when `hasLeaderNav` says the sidebar already renders that
 *    org's leader nav above — it would be a literal duplicate of that nav's
 *    Dashboard row, which is half of what "2 different parts" meant.
 *  - "STAFF" (a community they merely help run) — NOT rendered. The owner's
 *    rule: *"as a part of the team I shouldn't see it on the sidebar."* Such a
 *    user reaches the community through their org workspace nav instead.
 *
 * WHERE THE MOUNT DECISION LIVES: `showsCommunityProgramNav` in
 * components/layout/Sidebar.tsx. It excludes only impersonation and coach-ONLY
 * sessions — notably NOT org-account sessions, which is what lets a community
 * founder logged in as their own org see their community here at all.
 *
 * BRAND-orgType rows are fetched (the API is intentionally generic for the
 * membership branch) but NOT rendered — there is no member-facing surface for a
 * brand program today. Community-only until one exists.
 *
 * Self-hides entirely (renders null, no heading) while loading, on a fetch
 * failure, or when nothing is left after filtering — matching CreatorTodoCard's
 * fail-silent-empty convention. That is what makes the relaxed mount gate safe:
 * an account with no communities sees no group.
 *
 * Refetches on the "ripple:creator-programs-refresh" window event (mirrors
 * the settings pages' "brand-logo-updated" → Sidebar pattern) — the Sidebar
 * persists across client-side navigation, so a fresh mount is never
 * guaranteed after a creator joins a new community mid-session (e.g. the
 * invite-code "Join Brand/Community" flow on the campaigns page).
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  FolderOpen,
  GraduationCap,
  Handshake,
  LayoutDashboard,
  ListChecks,
  Map,
  Target,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import {
  visibleStudentNavTabs,
  type StudentNavTabId,
} from "@/lib/community/student-nav";

type ProgramRelation = "MEMBER" | "OWNER" | "STAFF";

interface CreatorProgram {
  id: string;
  name: string;
  orgType: string | null;
  roadmapEnabled: boolean;
  opportunitiesEnabled: boolean;
  /** Member-view BLOCK state for the Course tab (owner, 2026-08-08), already
   *  resolved by /api/creator/programs through the shared reconciler. Optional
   *  so an older/cached payload without it reads as enabled — the same
   *  fail-open convention the tab bar itself uses. */
  courseEnabled?: boolean;
  /** Org-level To-Dos + Weekly Goals MASTER toggle
   *  (User.todosAndWeeklyGoalsEnabled), served by /api/creator/programs.
   *  Optional + fail-open for the same reason as `courseEnabled`: an
   *  older/cached payload without it must show the tabs, never flash-hide
   *  them. */
  todosAndWeeklyGoalsEnabled?: boolean;
  /** Master member block for the Recorded calls tab (Course twin). */
  recordedCallsEnabled?: boolean;
  showMemberDashboardRoadmap?: boolean;
  showMemberDashboardTodos?: boolean;
  dashboardEnabled?: boolean;
  resourcesEnabled?: boolean;
  relation: ProgramRelation;
}

type NavIcon = typeof LayoutDashboard;

interface ProgramTab {
  tab: StudentNavTabId;
  label: string;
  icon: NavIcon;
}

// Mirrors lib/community/student-nav.ts. Dashboard is always a member link.
const PROGRAM_TABS: ProgramTab[] = [
  { tab: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { tab: "course", label: "Course", icon: GraduationCap },
  { tab: "roadmap", label: "Roadmap", icon: Map },
  { tab: "opportunities", label: "Opportunities", icon: Handshake },
  { tab: "todos", label: "To-Dos", icon: ListChecks },
  { tab: "weekly-goals", label: "Weekly Goals", icon: Target },
  { tab: "resources", label: "Resources", icon: FolderOpen },
];

function visibleTabsFor(program: CreatorProgram): ProgramTab[] {
  const ids = new Set(
    visibleStudentNavTabs({
      courseEnabled: program.courseEnabled,
      opportunitiesEnabled: program.opportunitiesEnabled,
      roadmapEnabled: program.roadmapEnabled,
      todosAndWeeklyGoalsEnabled: program.todosAndWeeklyGoalsEnabled,
      recordedCallsEnabled: program.recordedCallsEnabled,
      showMemberDashboardRoadmap: program.showMemberDashboardRoadmap,
      showMemberDashboardTodos: program.showMemberDashboardTodos,
      dashboardEnabled: program.dashboardEnabled,
      resourcesEnabled: program.resourcesEnabled,
    }),
  );
  return PROGRAM_TABS.filter((t) => ids.has(t.tab));
}

/**
 * A row is rendered when it is a COMMUNITY org the user JOINED or OWNS. An
 * unrecognized relation is dropped (fail closed) rather than rendered as a
 * member row — an older/newer server should never be able to widen this list.
 */
function isRenderable(p: CreatorProgram): boolean {
  return (
    p.orgType === COMMUNITY_ORG_TYPE &&
    (p.relation === "MEMBER" || p.relation === "OWNER")
  );
}

/** Section heading — byte-identical to the Sidebar's own section label, plus
 *  the divider variant it uses for every section after the first (a program
 *  section is never first). */
const SECTION_LABEL_CLASS =
  "mt-4 truncate border-t border-themed px-2.5 pt-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim";

/** Item row — the Sidebar's own inactive nav-item classes. */
const ITEM_CLASS =
  "group relative flex items-center rounded-lg text-sm font-medium text-themed-muted transition-colors duration-150 hover:bg-[var(--surface-hover)] hover:text-themed";

export function CreatorProgramNav({
  onNavigate,
  collapsed = false,
  hasLeaderNav = false,
}: {
  onNavigate?: () => void;
  /** Icon rail: labels become sr-only, headings become a plain rule. */
  collapsed?: boolean;
  /** The sidebar already renders this session's community LEADER nav, so an
   *  owned program must not repeat its dashboard link. */
  hasLeaderNav?: boolean;
}) {
  const [programs, setPrograms] = useState<CreatorProgram[] | null>(null);
  const [startingId, setStartingId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      fetch("/api/creator/programs")
        .then((res) => (res.ok ? res.json() : { programs: [] }))
        .then((data) => {
          if (!active) return;
          const rows = (Array.isArray(data?.programs) ? data.programs : []) as CreatorProgram[];
          // Community-only, joined-or-owned — see module docstring.
          setPrograms(rows.filter(isRenderable));
        })
        .catch(() => {
          if (active) setPrograms([]);
        });
    };
    load();
    window.addEventListener("ripple:creator-programs-refresh", load);
    return () => {
      active = false;
      window.removeEventListener("ripple:creator-programs-refresh", load);
    };
  }, []);

  /**
   * Start a read-only student-view preview of an OWNED community, then land on
   * its member surface. A full-page assign (not a router push) so the new
   * httpOnly cookie is in play for the server render of the destination.
   */
  const startStudentView = async (communityId: string) => {
    if (startingId) return;
    setStartingId(communityId);
    try {
      const res = await fetch(`/api/community/${communityId}/student-view`, {
        method: "POST",
      });
      if (!res.ok) {
        setStartingId(null);
        return;
      }
      const data = (await res.json().catch(() => null)) as { redirect?: unknown } | null;
      const redirect =
        data && typeof data.redirect === "string"
          ? data.redirect
          : `/community-view/${communityId}`;
      onNavigate?.();
      window.location.assign(redirect);
    } catch {
      setStartingId(null);
    }
  };

  if (!programs || programs.length === 0) return null;

  const rowClass = cn(ITEM_CLASS, collapsed ? "justify-center px-2 py-2" : "gap-x-2.5 px-2.5 py-1.5");
  const iconClass = "relative z-10 h-[18px] w-[18px] shrink-0 text-themed-dim transition-colors group-hover:text-themed-muted";

  return (
    <>
      {programs.map((program) => {
        const isOwner = program.relation === "OWNER";
        const heading = `${isOwner ? "Owner" : "Student"} · ${program.name}`;
        const basePath = `/community-view/${program.id}`;

        return (
          <div key={program.id} className="space-y-1">
            {collapsed ? (
              <div
                className="mx-2 mt-3 mb-1 border-t border-themed"
                aria-hidden="true"
              />
            ) : (
              /* `title` because the sidebar is narrow enough that most real
                 community names truncate — the full name must stay reachable. */
              <p className={SECTION_LABEL_CLASS} title={program.name}>
                {heading}
              </p>
            )}

            {isOwner ? (
              <>
                {/* The leader surface they can already reach — suppressed when
                    the leader nav above already links it. */}
                {!hasLeaderNav && (
                  <Link
                    href="/community/dashboard"
                    onClick={onNavigate}
                    className={rowClass}
                    title={collapsed ? "Leader dashboard" : undefined}
                    aria-label={collapsed ? "Leader dashboard" : undefined}
                  >
                    <LayoutDashboard className={iconClass} aria-hidden="true" />
                    <span className={collapsed ? "sr-only" : "relative z-10"}>
                      Leader dashboard
                    </span>
                  </Link>
                )}
                {/* Starts the read-only preview, then lands on the member
                    surface. A plain ?tab= deep link would 404 for an owner
                    (no BrandMembership) — this is the working route. */}
                <button
                  type="button"
                  onClick={() => void startStudentView(program.id)}
                  disabled={startingId === program.id}
                  className={cn(
                    rowClass,
                    "w-full disabled:cursor-not-allowed disabled:opacity-60",
                  )}
                  title={collapsed ? "Student view" : undefined}
                  aria-label={collapsed ? "Student view" : undefined}
                >
                  <GraduationCap className={iconClass} aria-hidden="true" />
                  <span className={collapsed ? "sr-only" : "relative z-10"}>
                    {startingId === program.id ? "Opening…" : "Student view"}
                  </span>
                </button>
              </>
            ) : (
              visibleTabsFor(program).map((t) => (
                <Link
                  key={t.tab}
                  href={`${basePath}?tab=${t.tab}`}
                  onClick={onNavigate}
                  className={rowClass}
                  title={collapsed ? t.label : undefined}
                  aria-label={collapsed ? t.label : undefined}
                >
                  <t.icon className={iconClass} aria-hidden="true" />
                  <span className={collapsed ? "sr-only" : "relative z-10"}>
                    {t.label}
                  </span>
                </Link>
              ))
            )}
          </div>
        );
      })}
    </>
  );
}
