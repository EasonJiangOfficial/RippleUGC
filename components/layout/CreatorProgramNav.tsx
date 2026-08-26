"use client";

/**
 * Program (community) nav sections — rendered INSIDE the one sidebar nav list,
 * not as a second nav of its own.
 *
 * The complaint that moved it here was that it read as a whole second nav bar
 * stacked under the real one (owner: *"theres 2 different parts of the nav bar
 * for some reaosn, combine it into the collapsable one"*). What that meant was
 * MOVE it into the one sidebar, and only that — it is still mounted inside
 * Sidebar.tsx's <LayoutGroup>, still follows the icon rail, and still scrolls as
 * ONE list top to bottom.
 *
 * The LOOK is the nested tree it had before aec55ccc, restored on the owner's
 * ask (*"I was referring to the previous style you had before, where it's
 * collapsible but it looked different. I like that style better"*): ONE
 * "Communities" section header over the whole block, then one COMPACT row per
 * group — a Building2 icon, the org name, a tiny role badge, a chevron — whose
 * items live indented under a left border rail as small text links, not as
 * full-size icon rows. One shared header is not the second nav bar: that was one
 * heading per program, each with the sidebar's own full section chrome.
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
 * ONE MENU PER ORG, ROLES INSIDE IT. The org is the top level and the hats are
 * sub-categories within it (owner: *"What I wanted was one menu for the
 * community and then under that one menu you see options for if youre a student
 * and then owner ... I should be one dropdown with sub categories within"*). An
 * earlier pass gave each relation its own top-level group, so a person who was
 * both student and owner of one community saw that community listed TWICE as
 * two sibling menus. That is the mess this replaces.
 *
 * The role sub-heading is a plain label on the indent rail, not a second fold —
 * two collapsible levels in a 256px sidebar is a filing cabinet, not a nav. It
 * is deliberately lighter than the org row (10px, dim, uppercase) so it reads as
 * subordinate. With only ONE relation it is not rendered at all: a menu whose
 * single sub-section always holds everything is pure noise.
 *
 * EVERY relation the viewer holds still renders — the owner wants all of them
 * (*"for orgs though if im an owner and student I should be able to see both
 * views ... or team member or student"*), so /api/creator/programs reports
 * `relations: []` and each one becomes a sub-section of that org's single menu.
 * `relation` (the highest-ranked one) is still read as the fallback for an
 * older/cached payload.
 *
 * What each sub-section contains is decided by what THAT relation can actually
 * open — it never grants a link the viewer cannot follow:
 *
 *  - "MEMBER" (a community they JOINED) — deep links into that community's
 *    member view (/community-view/[id]?tab=...), omitting any tab the org has
 *    switched off via its master toggles (mirrors CommunityMemberTabs' own
 *    visible-tab logic, through the shared lib/community/student-nav.ts).
 *  - "STAFF" (a community they help run) — the team workspace, labelled "Team"
 *    because a person invited as a manager or an editor reads "Team", not
 *    "Staff". One row, the workspace home: a non-owner seat holds no
 *    BrandMembership, so the member deep links would 404 for them. Dropped
 *    entirely under `hasLeaderNav`, which is the real app's normal case.
 *  - "OWNER" (a community they CREATED) — NOT RENDERED HERE AT ALL. An owned
 *    org is already represented by the community WORKSPACE nav that Sidebar.tsx
 *    renders (Dashboard, Creators, Course, …); that IS the owner's view of it,
 *    and a second "Owner ·" dropdown beside it is the duplication the owner
 *    objected to twice (*"owner view shuold Not be separate. I don't know why
 *    you did that."*). The read-only "Student view" preview that used to live
 *    in that group moved to the leader dashboard header — see
 *    components/community/StudentViewLauncher.tsx. It was the ONLY way to start
 *    a preview, so it was relocated rather than deleted.
 *
 * DEDUPE, via `hasLeaderNav`: the Sidebar already renders this session's whole
 * community WORKSPACE nav whenever it owns or staffs a community. When it does,
 * the OWNER sub-section drops its "Leader dashboard" row and the STAFF
 * sub-section drops its "Team workspace" row — both would be literal duplicates
 * of that nav, and a duplicated nav is exactly what "2 different parts of the
 * nav bar" meant. A sub-section left with no rows is dropped, and an org left
 * with no sub-sections is not rendered at all (never a bare heading).
 *
 * NOT FOLDED IN (yet): that community WORKSPACE nav itself. It is a different
 * mechanism — `communityNavigation` in Sidebar.tsx, with its own gating and
 * hideable/staff-role filtering — and moving it under this menu is a much
 * larger change than restyling this component. Left where it is deliberately.
 *
 * ICON RAIL, two levels down: the rail keeps ONE flat list of icon rows. No org
 * row, no sub-heading, no fold — a 64px rail has room for neither level, and a
 * toggle you cannot see is a link you cannot reach. Every row's accessible name
 * still carries its org ("Resources · Acme"), which is what disambiguates the
 * same seven icons stacked once per org.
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
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Building2,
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

/** The relations that get a sub-section. OWNER is deliberately absent — the
 *  Sidebar's own community workspace nav already is the owner's view. */
const RENDERED_RELATIONS: ReadonlySet<ProgramRelation> = new Set<ProgramRelation>([
  "MEMBER",
  "STAFF",
]);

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
    if (RENDERED_RELATIONS.has(r)) seen.add(r);
  }
  return [...seen].sort((a, b) => RELATION_ORDER[a] - RELATION_ORDER[b]);
}

/** The ONE section header over the whole block — the Sidebar's own section
 *  label type scale, with the divider rule it uses for every section after the
 *  first (a program section is never first). */
const SECTION_HEADER_CLASS =
  "mt-3 border-t border-themed px-3 pb-1 pt-3 text-label font-medium uppercase tracking-[0.06em] text-themed-dim";

/** One program row: compact, and a real button so the group can fold.
 *  gap-x-2 (not 2.5) — every pixel here comes straight out of the truncated
 *  community name in a 256px sidebar. */
const GROUP_TOGGLE_CLASS =
  "flex min-h-11 w-full items-center gap-x-2 rounded-md px-3 py-2 text-control transition-colors duration-state ease-state focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] lg:min-h-0";

/** The role sub-heading INSIDE an org's menu. Lighter and smaller than the org
 *  row so it reads as subordinate, and a plain label rather than a third fold. */
const SUB_HEADING_CLASS =
  "px-2 pt-1 text-micro uppercase text-themed-dim";

/** An expanded item — a small text link on the indent rail, not an icon row. */
const SUB_ITEM_CLASS =
  "flex min-h-11 w-full items-center gap-1.5 truncate rounded-md px-2 py-1.5 text-left text-xs text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] lg:min-h-0";

/** Persisted open groups (array of program ids). Absent = use the default. */
const OPEN_STORAGE_KEY = "ripple:program-nav-open";

/**
 * The stored value is a list of OPEN ORG IDS. An earlier build keyed it per
 * relation ("<orgId>:MEMBER"), so anything before the colon is taken as the org
 * id — a stored fold migrates in place instead of leaving somebody with a menu
 * collapsed for a reason they cannot see. A plain org id has no colon and is
 * unaffected.
 */
function readOpenIds(): string[] | null {
  try {
    const raw = window.localStorage.getItem(OPEN_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!Array.isArray(parsed)) return null;
    const ids = parsed
      .filter((x): x is string => typeof x === "string")
      .map((x) => x.split(":")[0]);
    return [...new Set(ids)];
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

  if (!programs) return null;

  const rowClass = collapsed
    ? cn(ITEM_CLASS, "justify-center px-2 py-2")
    : SUB_ITEM_CLASS;
  const iconClass = collapsed
    ? "relative z-10 h-4 w-4 shrink-0 text-themed-dim transition-colors duration-state ease-state group-hover:text-themed-muted"
    : "h-3.5 w-3.5 shrink-0 text-themed-dim";

  /**
   * ONE entry per ORG, with one sub-section per relation the viewer holds to
   * it. A sub-section whose only rows the sidebar already renders (see
   * `hasLeaderNav`) yields none and is dropped; an org left with no
   * sub-sections is dropped whole rather than rendered as a bare heading.
   */
  const orgs = programs.flatMap((program) => {
    const sections = renderableRelations(program)
      .map((relation) => ({
        relation,
        label: RELATION_HAT[relation],
        // MEMBER: the tabs this org still has switched on.
        tabs: relation === "MEMBER" ? visibleTabsFor(program) : [],
        // STAFF: the workspace home, unless the sidebar already links it.
        showWorkspaceRow: relation === "STAFF" && !hasLeaderNav,
      }))
      .filter((sec) => sec.tabs.length > 0 || sec.showWorkspaceRow);
    return sections.length > 0 ? [{ program, sections }] : [];
  });

  if (orgs.length === 0) return null;

  // Default: the first org only. The org owning the current route is forced
  // open on top of whatever is stored, so an active item is never folded away.
  defaultOpenRef.current = orgs.slice(0, 1).map((o) => o.program.id);
  const openSet = new Set(openIds ?? defaultOpenRef.current);
  for (const { program } of orgs) {
    if (pathname?.startsWith(`/community-view/${program.id}`)) openSet.add(program.id);
  }

  /** The rows of one sub-section. Text links on the rail indent when expanded;
   *  icon rows with an org-bearing accessible name in the 64px rail. */
  const rowsFor = (
    program: CreatorProgram,
    section: (typeof orgs)[number]["sections"][number],
  ) =>
    section.showWorkspaceRow ? (
      <Link
        href="/community/dashboard"
        onClick={onNavigate}
        className={rowClass}
        title={collapsed ? `Team workspace · ${program.name}` : undefined}
        aria-label={collapsed ? `Team workspace · ${program.name}` : undefined}
      >
        <Users className={iconClass} aria-hidden="true" />
        <span className={collapsed ? "sr-only" : "relative z-10 truncate"}>
          Team workspace
        </span>
      </Link>
    ) : (
      section.tabs.map((t) => (
        <Link
          key={t.tab}
          href={`/community-view/${program.id}?tab=${t.tab}`}
          onClick={onNavigate}
          className={rowClass}
          /* The rail stacks the same seven icons once per org, so the label
             alone cannot say WHICH org this row belongs to. */
          title={collapsed ? `${t.label} · ${program.name}` : undefined}
          aria-label={collapsed ? `${t.label} · ${program.name}` : undefined}
        >
          {/* Expanded, this is a compact TEXT tree — the icon is rail-only. */}
          {collapsed && <t.icon className={iconClass} aria-hidden="true" />}
          <span className={collapsed ? "sr-only" : "relative z-10 truncate"}>
            {t.label}
          </span>
        </Link>
      ))
    );

  return (
    <div className="space-y-px">
      {!collapsed && <p className={SECTION_HEADER_CLASS}>Communities</p>}
      {orgs.map(({ program, sections }) => {
        // The rail has no org row to fold, so it always shows its items.
        const isOpen = collapsed || openSet.has(program.id);
        const active = pathname?.startsWith(`/community-view/${program.id}`) ?? false;

        return (
          <div key={program.id} className="space-y-0.5">
            {collapsed ? (
              <div className="mx-1 mt-2 mb-1 border-t border-themed" aria-hidden="true" />
            ) : (
              <button
                type="button"
                onClick={() => toggleOpen(program.id)}
                aria-expanded={isOpen}
                className={cn(
                  GROUP_TOGGLE_CLASS,
                  active ? "text-themed" : "text-themed-muted hover:text-themed",
                )}
              >
                <Building2
                  className={cn(
                    "h-4 w-4 shrink-0",
                    active ? "text-themed" : "text-themed-dim",
                  )}
                  aria-hidden="true"
                />
                {/* `title` because the sidebar is narrow enough that most real
                    community names truncate — the full name must stay
                    reachable. */}
                <span
                  className="min-w-0 flex-1 truncate text-left"
                  title={program.name}
                >
                  {program.name}
                </span>
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 shrink-0 text-themed-dim transition-transform duration-150 motion-reduce:transition-none",
                    isOpen ? "rotate-0" : "-rotate-90",
                  )}
                  aria-hidden="true"
                />
              </button>
            )}

            {!isOpen ? null : collapsed ? (
              sections.map((section) => (
                <Fragment key={section.relation}>{rowsFor(program, section)}</Fragment>
              ))
            ) : (
              <div className="ml-3 space-y-0.5 border-l border-themed pl-2">
                {sections.map((section) => (
                  <div key={section.relation} className="space-y-0.5">
                    {/* One relation needs no sub-heading: a lone sub-section
                        that always holds everything is noise. */}
                    {sections.length > 1 && (
                      <p className={SUB_HEADING_CLASS}>{section.label}</p>
                    )}
                    {rowsFor(program, section)}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
