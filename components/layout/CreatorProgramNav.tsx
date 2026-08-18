"use client";

/**
 * Program (community) nav sections — rendered INSIDE the one sidebar nav list,
 * not as a second nav of its own.
 *
 * It used to render a "Communities" super-header over per-program collapsible
 * dropdowns, which read as a whole second nav bar stacked under the real one
 * (owner: *"theres 2 different parts of the nav bar for some reaosn, combine it
 * into the collapsable one"*). What that meant was MOVE it into the one
 * sidebar, and only that: the super-header is gone and every group now uses the
 * sidebar's own heading, item row, divider and icon rail, mounted inside
 * Sidebar.tsx's <LayoutGroup> so a reader scrolls ONE list top to bottom.
 *
 * The per-program COLLAPSE stays, because it is what keeps that one list short
 * (owner, after it was briefly removed: *"why did you make the nav row items
 * the other style, I liked the collapsable thing for the orgs"*). Two joined
 * orgs are ten rows flat; folded, they are two. So each group heading is a real
 * <button> with aria-expanded and a chevron.
 *
 * OPEN BY DEFAULT: the FIRST group only, plus whichever group owns the current
 * route (an active item is never hidden behind a fold). One org open is the
 * common case; five orgs all open is the wall the owner complained about. The
 * choice is persisted per user under "ripple:program-nav-open" in localStorage
 * — same idiom as useSidebarCollapse / JoinDiscordCard — read in an effect, not
 * during render, so SSR and the first client render agree.
 *
 * ICON RAIL (collapsed sidebar): no headings, no chevrons, no folding — every
 * item shows as an icon row. A 64px rail has no room for a label to fold, and a
 * toggle you cannot see is a link you cannot reach.
 *
 * WHICH HAT: the heading leads with the relation, then the org name
 * ("Student · Acme", "Owner · Acme"), so a person who is BOTH staff and a
 * member of the same org sees two labelled groups and can tell them apart —
 * the leader group keeps its existing "Community" heading from Sidebar.tsx.
 * Hat first, name second, because the name is what truncates in a 240px rail.
 *
 * ONE GROUP PER RELATION, not per org. A person can hold several relations to
 * the same community at once and the owner wants every one of them
 * (*"for orgs though if im an owner and student I should be able to see both
 * views ... or team member or student"*), so /api/creator/programs now reports
 * `relations: []` and this renders a separate labelled, collapsible group for
 * each. `relation` (the single highest-ranked one) is still read as the
 * fallback for an older/cached payload.
 *
 * What each group contains is decided by what THAT relation can actually open —
 * a group never grants a link the viewer cannot follow:
 *
 *  - "MEMBER" (a community they JOINED) — deep links into that community's
 *    member view (/community-view/[id]?tab=...), omitting any tab the org has
 *    switched off via its master toggles (mirrors CommunityMemberTabs' own
 *    visible-tab logic, through the shared lib/community/student-nav.ts).
 *  - "OWNER" (a community they CREATED) — the leader dashboard they can already
 *    reach, plus "Student view", which starts a read-only self-scoped preview
 *    and lands on the member surface. Deliberately NOT the member tab links: a
 *    founder holds no BrandMembership in their own community, so those deep
 *    links would 404 for them. Never a dead link.
 *  - "STAFF" (a community they help run) — the team workspace, labelled
 *    "Team · <Org>" because a person invited as a manager or an editor reads
 *    "Team", not "Staff". One row, the workspace home: a non-owner seat holds
 *    no BrandMembership either, so the member deep links would 404 for them
 *    just as they do for an owner.
 *
 * DEDUPE, via `hasLeaderNav`: the Sidebar already renders this session's whole
 * community WORKSPACE nav whenever it owns or staffs a community. When it does,
 * the OWNER group drops its "Leader dashboard" row and the STAFF group drops
 * its "Team workspace" row — both would be literal duplicates of that nav, and
 * a duplicated nav is exactly what "2 different parts of the nav bar" meant. A
 * group left with no rows is not rendered at all (no empty heading).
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
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ChevronDown,
  FolderOpen,
  GraduationCap,
  Handshake,
  LayoutDashboard,
  ListChecks,
  Map,
  Target,
  Users,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import {
  visibleStudentNavTabs,
  type StudentNavTabId,
} from "@/lib/community/student-nav";

type ProgramRelation = "MEMBER" | "OWNER" | "STAFF";

/** Group order for a person holding several relations to one org. LOWER first
 *  — mirrors RELATION_RANK in app/api/creator/programs/route.ts. */
const RELATION_ORDER: Record<ProgramRelation, number> = {
  MEMBER: 0,
  OWNER: 1,
  STAFF: 2,
};

const RELATION_HAT: Record<ProgramRelation, string> = {
  MEMBER: "Student",
  OWNER: "Owner",
  STAFF: "Team",
};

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
  /** Highest-ranked relation. The fallback when `relations` is absent. */
  relation: ProgramRelation;
  /** Every relation the viewer holds to this org. Absent on an older payload. */
  relations?: ProgramRelation[];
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
 * The relations of a COMMUNITY org that get their own group, rank-ordered. An
 * unrecognized relation is dropped (fail closed) rather than rendered as a
 * member row — an older/newer server should never be able to widen this list.
 * A non-community org yields nothing: there is no member-facing surface for a
 * brand program today, so any group would only hold dead links.
 */
function renderableRelations(p: CreatorProgram): ProgramRelation[] {
  if (p.orgType !== COMMUNITY_ORG_TYPE) return [];
  const raw = p.relations ?? [p.relation];
  const seen = new Set<ProgramRelation>();
  for (const r of raw) {
    if (r === "MEMBER" || r === "OWNER" || r === "STAFF") seen.add(r);
  }
  return [...seen].sort((a, b) => RELATION_ORDER[a] - RELATION_ORDER[b]);
}

/** Section heading — the Sidebar's own section label (same type scale, same
 *  divider rule it uses for every section after the first; a program section is
 *  never first), worn by a real button so the group can fold. */
const SECTION_TOGGLE_CLASS =
  "mt-4 flex w-full items-center gap-x-2 rounded-sm border-t border-themed px-2.5 pt-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim transition-colors hover:text-themed-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600";

/** Persisted open groups (array of program ids). Absent = use the default. */
const OPEN_STORAGE_KEY = "ripple:program-nav-open";

function readOpenIds(): string[] | null {
  try {
    const raw = window.localStorage.getItem(OPEN_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : null;
  } catch {
    return null;
  }
}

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
  const pathname = usePathname();
  const [programs, setPrograms] = useState<CreatorProgram[] | null>(null);
  const [startingId, setStartingId] = useState<string | null>(null);
  /** null = nothing chosen or restored yet, so the default (first group) wins. */
  const [openIds, setOpenIds] = useState<string[] | null>(null);

  // Restore the persisted choice on mount (effect, not render — hydration).
  useEffect(() => {
    setOpenIds(readOpenIds());
  }, []);

  // The default set, kept in a ref so the toggle can fold the FIRST group
  // without the caller passing it in — a plain argument goes stale between two
  // clicks in the same tick and silently drops the earlier one.
  const defaultOpenRef = useRef<string[]>([]);

  const toggleOpen = useCallback((key: string) => {
    setOpenIds((prev) => {
      const base = prev ?? defaultOpenRef.current;
      return base.includes(key)
        ? base.filter((x) => x !== key)
        : [...base, key];
    });
  }, []);

  // Persist every deliberate choice (never the untouched default).
  useEffect(() => {
    if (openIds === null) return;
    try {
      window.localStorage.setItem(OPEN_STORAGE_KEY, JSON.stringify(openIds));
    } catch {
      // private mode / quota — the fold still works for this session.
    }
  }, [openIds]);

  useEffect(() => {
    let active = true;
    const load = () => {
      fetch("/api/creator/programs")
        .then((res) => (res.ok ? res.json() : { programs: [] }))
        .then((data) => {
          if (!active) return;
          const rows = (Array.isArray(data?.programs) ? data.programs : []) as CreatorProgram[];
          setPrograms(rows);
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

  if (!programs) return null;

  const rowClass = cn(ITEM_CLASS, collapsed ? "justify-center px-2 py-2" : "gap-x-2.5 px-2.5 py-1.5");
  const iconClass = "relative z-10 h-[18px] w-[18px] shrink-0 text-themed-dim transition-colors group-hover:text-themed-muted";

  /**
   * One entry per (program, relation) — the rows it may show and the heading
   * that names the hat. A relation whose only rows the sidebar already renders
   * (see `hasLeaderNav`) yields none, and an empty group is dropped rather than
   * rendered as a bare heading.
   */
  const groups = programs.flatMap((program) =>
    renderableRelations(program)
      .map((relation) => ({
        key: `${program.id}:${relation}`,
        program,
        relation,
        heading: `${RELATION_HAT[relation]} · ${program.name}`,
        // MEMBER: the tabs this org still has switched on.
        tabs: relation === "MEMBER" ? visibleTabsFor(program) : [],
        // OWNER: the leader dashboard, unless the sidebar already links it.
        // "Student view" is always present — no other nav carries it.
        showLeaderRow: relation === "OWNER" && !hasLeaderNav,
        // STAFF: the workspace home, on the same dedupe rule.
        showWorkspaceRow: relation === "STAFF" && !hasLeaderNav,
      }))
      // Drop a group with nothing left to show rather than render a bare
      // heading — a staffed org whose workspace nav is already on screen, or a
      // membership whose every tab the org switched off.
      .filter(
        (g) =>
          g.relation === "OWNER" ||
          g.tabs.length > 0 ||
          g.showWorkspaceRow,
      ),
  );

  if (groups.length === 0) return null;

  // Default: the first group only. The group owning the current route is forced
  // open on top of whatever is stored, so an active item is never folded away.
  defaultOpenRef.current = groups.slice(0, 1).map((g) => g.key);
  const openSet = new Set(openIds ?? defaultOpenRef.current);
  for (const g of groups) {
    if (pathname?.startsWith(`/community-view/${g.program.id}`)) openSet.add(g.key);
  }

  return (
    <>
      {groups.map((group) => {
        const { program, relation, heading } = group;
        const basePath = `/community-view/${program.id}`;
        // The rail has no heading to fold, so it always shows its items.
        const isOpen = collapsed || openSet.has(group.key);

        return (
          <div key={group.key} className="space-y-1">
            {collapsed ? (
              <div
                className="mx-2 mt-3 mb-1 border-t border-themed"
                aria-hidden="true"
              />
            ) : (
              /* `title` because the sidebar is narrow enough that most real
                 community names truncate — the full name must stay reachable. */
              <button
                type="button"
                onClick={() => toggleOpen(group.key)}
                aria-expanded={isOpen}
                title={program.name}
                className={SECTION_TOGGLE_CLASS}
              >
                <span className="min-w-0 flex-1 truncate text-left">{heading}</span>
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                    isOpen ? "rotate-0" : "-rotate-90",
                  )}
                  aria-hidden="true"
                />
              </button>
            )}

            {!isOpen ? null : relation === "OWNER" ? (
              <>
                {/* The leader surface they can already reach — suppressed when
                    the leader nav above already links it. */}
                {group.showLeaderRow && (
                  <Link
                    href="/community/dashboard"
                    onClick={onNavigate}
                    className={rowClass}
                    title={collapsed ? `Leader dashboard · ${program.name}` : undefined}
                    aria-label={collapsed ? `Leader dashboard · ${program.name}` : undefined}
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
                  title={collapsed ? `Student view · ${program.name}` : undefined}
                  aria-label={collapsed ? `Student view · ${program.name}` : undefined}
                >
                  <GraduationCap className={iconClass} aria-hidden="true" />
                  <span className={collapsed ? "sr-only" : "relative z-10"}>
                    {startingId === program.id ? "Opening…" : "Student view"}
                  </span>
                </button>
              </>
            ) : relation === "STAFF" ? (
              /* A non-owner seat holds no BrandMembership either, so the member
                 deep links would 404 for them. The workspace home is the one
                 surface the seat actually opens. */
              group.showWorkspaceRow && (
                <Link
                  href="/community/dashboard"
                  onClick={onNavigate}
                  className={rowClass}
                  title={collapsed ? `Team workspace · ${program.name}` : undefined}
                  aria-label={collapsed ? `Team workspace · ${program.name}` : undefined}
                >
                  <Users className={iconClass} aria-hidden="true" />
                  <span className={collapsed ? "sr-only" : "relative z-10"}>
                    Team workspace
                  </span>
                </Link>
              )
            ) : (
              group.tabs.map((t) => (
                <Link
                  key={t.tab}
                  href={`${basePath}?tab=${t.tab}`}
                  onClick={onNavigate}
                  className={rowClass}
                  /* The rail stacks the same seven icons once per org, so the
                     label alone cannot say WHICH org this row belongs to. */
                  title={collapsed ? `${t.label} · ${program.name}` : undefined}
                  aria-label={collapsed ? `${t.label} · ${program.name}` : undefined}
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
