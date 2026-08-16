"use client";

/**
 * Communities nav section (leader-UX item 5, generalized from the "Creator
 * Catalyst" ask) — a "Communities" section header followed by one labeled
 * collapsible dropdown per community the signed-in user should see. Fetches
 * GET /api/creator/programs on mount and renders by that route's `relation`
 * discriminator:
 *
 *  - "MEMBER" (a community they JOINED) — the original behavior: deep links
 *    into that community's member view (/community-view/[id]?tab=...), omitting
 *    any tab the org has switched off via its roadmapEnabled /
 *    opportunitiesEnabled master toggle (mirrors CommunityMemberTabs' own
 *    visible-tab logic).
 *  - "OWNER" (a community they CREATED) — the leader dashboard they can already
 *    reach, plus "Student view", which starts a read-only self-scoped preview
 *    and lands on the member surface. Deliberately NOT the member tab links: a
 *    founder holds no BrandMembership in their own community, so those deep
 *    links would 404 for them. Never a dead link.
 *  - "STAFF" (a community they merely help run) — NOT rendered. The owner's
 *    rule: *"as a part of the team I shouldn't see it on the sidebar."* Such a
 *    user reaches the community through their org workspace nav instead.
 *
 * WHERE THE MOUNT DECISION LIVES: `showsCommunityProgramNav` in
 * components/layout/Sidebar.tsx. It excludes only impersonation and coach-ONLY
 * sessions — notably it does NOT exclude org-account sessions any more, which is
 * what lets a community founder logged in as their own org see their community
 * here at all. (The previous version of this docstring claimed the group renders
 * "whenever THIS session's own creator nav section renders". That was false for
 * a role=BRAND/orgType=COMMUNITY account, which is exactly the bug this fixes.)
 *
 * BRAND-orgType rows are fetched (the API is intentionally generic for the
 * membership branch) but NOT rendered — there is no member-facing surface for a
 * brand program today (investigated: unlike a COMMUNITY org, a brand org has no
 * `/…-view/[id]` equivalent a creator can browse). Community-only until one
 * exists.
 *
 * Self-hides entirely (renders null, no "Communities" header) while loading, on
 * a fetch failure, or when nothing is left after filtering — matching
 * CreatorTodoCard's fail-silent-empty convention. That is what makes the relaxed
 * mount gate safe: an account with no communities sees no group.
 *
 * Visual pattern borrowed from components/workspace/WorkspaceAssigneeNav.tsx
 * (indented sub-list under a left border), extended with a real expand/
 * collapse toggle per program since there can be more than one.
 *
 * Refetches on the "ripple:creator-programs-refresh" window event (mirrors
 * the settings pages' "brand-logo-updated" → Sidebar pattern) — the Sidebar
 * persists across client-side navigation, so a fresh mount is never
 * guaranteed after a creator joins a new community mid-session (e.g. the
 * invite-code "Join Brand/Community" flow on the campaigns page).
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, Building2, GraduationCap, LayoutDashboard } from "lucide-react";
import { cn } from "@/lib/utils";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { isTodosAndWeeklyGoalsTabHidden } from "@/lib/org/todos-weekly-goals";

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
  /** Members tab (community analytics). Optional + fail-open so an older
   *  payload without it keeps the existing `?tab=members` deep link. */
  membersEnabled?: boolean;
  relation: ProgramRelation;
}

interface ProgramTab {
  tab: string;
  label: string;
}

// Mirrors CommunityMemberTabs' Tab union (components/community/CommunityMemberTabs.tsx).
const PROGRAM_TABS: ProgramTab[] = [
  { tab: "members", label: "Members" },
  { tab: "course", label: "Course" },
  { tab: "roadmap", label: "Roadmap" },
  { tab: "opportunities", label: "Opportunities" },
  { tab: "todos", label: "To-Dos" },
  { tab: "weekly-goals", label: "Weekly Goals" },
];

function visibleTabsFor(program: CreatorProgram): ProgramTab[] {
  return PROGRAM_TABS.filter((t) => {
    // The org's To-Dos + Weekly Goals MASTER toggle — the SAME one predicate
    // the member tab bar reads (lib/org/todos-weekly-goals.ts). Without this
    // the sidebar would keep deep-linking `?tab=todos` / `?tab=weekly-goals` at
    // a tab bar that no longer has those tabs (the link would just land on
    // Members) — the entry has to disappear here too. Fail OPEN on an
    // older/cached payload that omits the field.
    if (
      isTodosAndWeeklyGoalsTabHidden(
        t.tab,
        program.todosAndWeeklyGoalsEnabled !== false,
      )
    ) {
      return false;
    }
    if (t.tab === "roadmap") return program.roadmapEnabled;
    if (t.tab === "opportunities") return program.opportunitiesEnabled;
    // Per-block member visibility (owner, 2026-08-08). Without this the sidebar
    // would keep deep-linking `?tab=course` at a tab bar that no longer has the
    // tab — the same dead-link the temporary hide above had to fix.
    if (t.tab === "course") return program.courseEnabled !== false;
    // Same fail-open as courseEnabled: an older/cached payload without the
    // field must keep the Members deep link. The live /api/creator/programs
    // always sends the resolved boolean.
    if (t.tab === "members") return program.membersEnabled !== false;
    return true;
  });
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

const SUB_ITEM_CLASS =
  "block w-full truncate rounded-md px-2 py-1 text-left text-xs font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed";

export function CreatorProgramNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const [programs, setPrograms] = useState<CreatorProgram[] | null>(null);
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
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
          const shown = rows.filter(isRenderable);
          setPrograms(shown);
          // Every program starts open — its entries are visible without an extra
          // click (never flash a collapsed-then-expanding UI on first load).
          setOpenIds(new Set(shown.map((p) => p.id)));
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

  return (
    <div className="space-y-1">
      <p className="mt-4 border-t border-themed px-2.5 pt-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
        Communities
      </p>
      {programs.map((program) => {
        const isOwner = program.relation === "OWNER";
        const isOpen = openIds.has(program.id);
        const basePath = `/community-view/${program.id}`;
        const sectionActive = pathname.startsWith(basePath);

        return (
          <div key={program.id} className="space-y-0.5">
            <button
              type="button"
              onClick={() =>
                setOpenIds((prev) => {
                  const next = new Set(prev);
                  if (next.has(program.id)) next.delete(program.id);
                  else next.add(program.id);
                  return next;
                })
              }
              aria-expanded={isOpen}
              className={cn(
                // gap-x-2 (not 2.5): every pixel here comes straight out of the
                // truncated community name in a 256px sidebar.
                "flex w-full items-center gap-x-2 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors",
                sectionActive ? "text-themed" : "text-themed-muted hover:text-themed",
              )}
            >
              <Building2
                className={cn(
                  "h-[18px] w-[18px] shrink-0",
                  sectionActive ? "text-themed" : "text-themed-dim",
                )}
                aria-hidden="true"
              />
              {/* `title` because the sidebar is narrow enough that most real
                  community names truncate — the full name must stay reachable. */}
              <span
                className="min-w-0 flex-1 truncate text-left"
                title={program.name}
              >
                {program.name}
              </span>
              {/* Which of these is MINE? An owned community is otherwise
                  indistinguishable from a joined one when the group is collapsed.
                  Kept deliberately tiny (no tracking, no vertical padding) — it
                  competes with the name for width and the name wins. */}
              {isOwner && (
                <span className="shrink-0 rounded bg-[var(--surface-hover)] px-1 text-[9px] font-semibold uppercase leading-[1.4] text-themed-muted">
                  Owner
                </span>
              )}
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 shrink-0 text-themed-dim transition-transform duration-150",
                  isOpen ? "rotate-0" : "-rotate-90",
                )}
                aria-hidden="true"
              />
            </button>

            {isOpen && (
              <div className="ml-3 space-y-0.5 border-l border-themed pl-2">
                {isOwner ? (
                  <>
                    {/* The leader surface they can already reach. */}
                    <Link
                      href="/community/dashboard"
                      onClick={onNavigate}
                      className={cn(SUB_ITEM_CLASS, "flex items-center gap-1.5")}
                    >
                      <LayoutDashboard
                        className="h-3.5 w-3.5 shrink-0 text-themed-dim"
                        aria-hidden="true"
                      />
                      Leader dashboard
                    </Link>
                    {/* Starts the read-only preview, then lands on the member
                        surface. A plain ?tab= deep link would 404 for an owner
                        (no BrandMembership) — this is the working route. */}
                    <button
                      type="button"
                      onClick={() => void startStudentView(program.id)}
                      disabled={startingId === program.id}
                      className={cn(
                        SUB_ITEM_CLASS,
                        "flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-60",
                      )}
                    >
                      <GraduationCap
                        className="h-3.5 w-3.5 shrink-0 text-themed-dim"
                        aria-hidden="true"
                      />
                      {startingId === program.id ? "Opening…" : "Student view"}
                    </button>
                  </>
                ) : (
                  visibleTabsFor(program).map((t) => (
                    <Link
                      key={t.tab}
                      href={`${basePath}?tab=${t.tab}`}
                      onClick={onNavigate}
                      className={SUB_ITEM_CLASS}
                    >
                      {t.label}
                    </Link>
                  ))
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
