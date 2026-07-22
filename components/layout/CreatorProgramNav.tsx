"use client";

/**
 * Communities nav section (leader-UX item 5, generalized from the "Creator
 * Catalyst" ask) — a "Communities" section header followed by one labeled
 * collapsible dropdown per community program a creator belongs to, mounted
 * inside the Sidebar's creator nav section (see `showsCreatorNav` in
 * components/layout/Sidebar.tsx). Fetches GET /api/creator/programs on
 * mount; each dropdown deep-links into that community's member view
 * (/community-view/[communityId]?tab=...), omitting any tab the org has
 * switched off via its roadmapEnabled/opportunitiesEnabled master toggle
 * (mirrors CommunityMemberTabs' own visible-tab logic).
 *
 * BRAND-orgType programs are fetched (the API is intentionally generic) but
 * NOT rendered — there is no member-facing surface for a brand program today
 * (investigated: unlike a COMMUNITY org, a brand org has no `/…-view/[id]`
 * equivalent a creator can browse). Community-only until one exists.
 *
 * Self-hides entirely (renders null, no "Communities" header) while loading,
 * on a fetch failure, or when the creator has zero community memberships —
 * matching CreatorTodoCard's fail-silent-empty convention.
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
import { ChevronDown, Building2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";

interface CreatorProgram {
  id: string;
  name: string;
  orgType: string | null;
  roadmapEnabled: boolean;
  opportunitiesEnabled: boolean;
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
    if (t.tab === "roadmap") return program.roadmapEnabled;
    if (t.tab === "opportunities") return program.opportunitiesEnabled;
    return true;
  });
}

export function CreatorProgramNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const [programs, setPrograms] = useState<CreatorProgram[] | null>(null);
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    const load = () => {
      fetch("/api/creator/programs")
        .then((res) => (res.ok ? res.json() : { programs: [] }))
        .then((data) => {
          if (!active) return;
          const rows = (Array.isArray(data?.programs) ? data.programs : []) as CreatorProgram[];
          // Community-only for now — see module docstring.
          const communityRows = rows.filter((p) => p.orgType === COMMUNITY_ORG_TYPE);
          setPrograms(communityRows);
          // Every program starts open — its tabs are visible without an extra
          // click (never flash a collapsed-then-expanding UI on first load).
          setOpenIds(new Set(communityRows.map((p) => p.id)));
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

  if (!programs || programs.length === 0) return null;

  return (
    <div className="space-y-1">
      <p className="mt-4 border-t border-themed px-2.5 pt-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
        Communities
      </p>
      {programs.map((program) => {
        const tabs = visibleTabsFor(program);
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
                "flex w-full items-center gap-x-2.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors",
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
              <span className="min-w-0 flex-1 truncate text-left">{program.name}</span>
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
                {tabs.map((t) => (
                  <Link
                    key={t.tab}
                    href={`${basePath}?tab=${t.tab}`}
                    onClick={onNavigate}
                    className="block truncate rounded-md px-2 py-1 text-xs font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
                  >
                    {t.label}
                  </Link>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
