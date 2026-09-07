"use client";

/**
 * THE org-side team surface. One page per org kind, three tabs.
 *
 * There used to be three pages doing one job — /{org}/team plus
 * /{org}/team/editors and /{org}/team/va — and the Team page ALREADY carried
 * EditorManager and VaManager, so the two "overview" pages sat beside their own
 * assignment UI on a different route. Owner, verbatim: "there is a separate page
 * for editors and VAs right now. Just merge it into the team page There
 * shouldn't be three separate pages on the org side".
 *
 * WHY TABS, NOT SECTIONS OR AN ACCORDION.
 * Stacked, the full content is the staff roster card + invite-link panel, two
 * period-scoped metric tile rows, two person grids, and two sets of per-person
 * assignment cards. That is the "wall" a merge is supposed to avoid, and it is
 * unusable at 390px where every one of those collapses to a single column. An
 * accordion fixes the length but hides the metrics behind a click and gives the
 * redirects below no target to deep-link at. Tabs keep each job one click away,
 * fit a three-item strip on one 390px row, and give `?tab=` — which is exactly
 * what /{org}/team/editors and /{org}/team/va now redirect to.
 *
 * WHAT WAS MERGED vs DROPPED. Per subject the two components are complementary,
 * not duplicates: the overview view is READ-ONLY (period tiles + a person grid
 * linking to the per-person detail pages, which stay), the manager is the only
 * place assignments can be EDITED. Both bodies are kept. What was dropped is the
 * duplicated CHROME — each overview's "Team / Editor overview" breadcrumb (it
 * pointed back at the page it now lives on) and its <h1>, plus each manager's
 * own <h1>. Two h1s and a self-referential breadcrumb per tab is precisely what
 * made this read as three pages. One tab-level heading replaces all of it.
 *
 * VISIBILITY. `editors` and `vas` are NOT dead keys after the merge — they still
 * gate ten API routes (the overview, assignment and per-person detail endpoints)
 * via lib/org/nav-feature-guard.ts, and the per-person detail pages. Their scope
 * narrows from "a nav row" to "a TAB here". So a leader who switched Editors off
 * must not be shown an Editors tab that 404s on open: the tab is omitted, using
 * the same `staffNavHiddenForRole` seam the sidebar and the layout guard use, so
 * nav, routes and this page can never disagree.
 *
 * Fails OPEN on a settings-read error, like every other consumer of that seam —
 * a failed read must never invent a hide the owner never configured.
 */
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { Film, Flame, UserCog } from "lucide-react";
import { OrgTeamCard } from "@/components/org/OrgTeamCard";
import { EditorManager } from "@/components/editor/EditorManager";
import { VaManager } from "@/components/va/VaManager";
import { LeaderEditorOverviewView } from "@/components/team/LeaderEditorOverviewView";
import { LeaderVaOverviewView } from "@/components/team/LeaderVaOverviewView";
import {
  staffNavHiddenForRole,
  viewerStaffRoleFromMemberships,
} from "@/lib/org/staff-role-visibility";
import { cn } from "@/lib/utils";

/** Tab ids double as the `?tab=` deep-link values the redirect stubs use. */
export const TEAM_TABS = ["roster", "editors", "vas"] as const;
export type TeamTab = (typeof TEAM_TABS)[number];

export function isTeamTab(value: string | null | undefined): value is TeamTab {
  return !!value && (TEAM_TABS as readonly string[]).includes(value);
}

type OrgKind = "brand" | "community";

const COPY: Record<
  OrgKind,
  { title: string; accent: string; blurb: string; settings: string }
> = {
  brand: {
    title: "Your",
    accent: "team",
    blurb:
      "Manage who has access to your brand account, and assign editors and VAs to your creators. To invite creators, head to the Creators tab.",
    settings: "/api/brand/settings",
  },
  community: {
    title: "Community",
    accent: "team",
    blurb:
      "Manage the leadership team that runs your community, and assign editors and VAs to your creators. To invite creators, head to the Creators tab.",
    settings: "/api/community/settings",
  },
};

const ENDPOINTS: Record<
  OrgKind,
  {
    invite: string;
    editorOverview: string;
    vaOverview: string;
    editorBase: "/brand/team/editors" | "/community/team/editors";
    vaBase: "/brand/team/va" | "/community/team/va";
    teamHref: "/brand/team" | "/community/team";
    /**
     * The org's VA↔creator and editor↔creator assignment APIs. These MUST be
     * passed per lens: the brand routes resolve their org with
     * `requireBrandSession()`, which is brand-PREFERRED, so on
     * /community/team a leader who also holds a brand seat was shown the
     * BRAND's roster under the COMMUNITY's overview — and "Assign" wrote
     * against the brand roster.
     */
    vaAssign: string;
    editorAssign: string;
  }
> = {
  brand: {
    invite: "/api/brand/team",
    editorOverview: "/api/brand/team/editors/overview",
    vaOverview: "/api/brand/team/vas/overview",
    editorBase: "/brand/team/editors",
    vaBase: "/brand/team/va",
    teamHref: "/brand/team",
    vaAssign: "/api/brand/team/va-assignments",
    editorAssign: "/api/brand/team/editor-assignments",
  },
  community: {
    invite: "/api/community/team",
    editorOverview: "/api/community/team/editors/overview",
    vaOverview: "/api/community/team/vas/overview",
    editorBase: "/community/team/editors",
    vaBase: "/community/team/va",
    teamHref: "/community/team",
    vaAssign: "/api/community/team/va-assignments",
    editorAssign: "/api/community/team/editor-assignments",
  },
};

interface SessionShape {
  role?: string;
  teamMemberships?: { brandId: string; role: string; orgType?: string }[];
}

export function OrgTeamPageView({ orgKind }: { orgKind: OrgKind }) {
  const copy = COPY[orgKind];
  const endpoints = ENDPOINTS[orgKind];
  const searchParams = useSearchParams();
  const { data: session } = useSession();

  const requested = searchParams.get("tab");
  const [tab, setTab] = useState<TeamTab>(
    isTeamTab(requested) ? requested : "roster",
  );

  // A redirect from the retired /{org}/team/editors and /{org}/team/va lands
  // here with ?tab=, and Next reuses this component across those navigations.
  useEffect(() => {
    if (isTeamTab(requested)) setTab(requested);
  }, [requested]);

  // null = not read yet; fail open until it resolves so a tab never
  // flash-hides then reappears.
  const [hiddenNavItems, setHiddenNavItems] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    void fetch(copy.settings)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!live || !d) return;
        setHiddenNavItems(Array.isArray(d.hiddenNavItems) ? d.hiddenNavItems : []);
      })
      .catch(() => {
        /* fail open — never hide a tab on a settings read error */
      });
    return () => {
      live = false;
    };
  }, [copy.settings]);

  const staffRole = useMemo(() => {
    const user = (session?.user ?? {}) as SessionShape;
    return viewerStaffRoleFromMemberships(
      user.role,
      user.teamMemberships ?? [],
      orgKind,
    );
  }, [session, orgKind]);

  const hiddenFor = (key: "editors" | "vas") =>
    hiddenNavItems !== null &&
    staffNavHiddenForRole(key, hiddenNavItems, staffRole);

  const tabs = useMemo(
    () =>
      [
        { id: "roster" as const, label: "Roster", icon: UserCog, show: true },
        {
          id: "editors" as const,
          label: "Editors",
          icon: Film,
          show: !hiddenFor("editors"),
        },
        { id: "vas" as const, label: "VAs", icon: Flame, show: !hiddenFor("vas") },
      ].filter((t) => t.show),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hiddenNavItems, staffRole],
  );

  // A leader who deep-linked to a tab their org has since hidden falls back to
  // the roster rather than staring at an empty page.
  const active = tabs.some((t) => t.id === tab) ? tab : "roster";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-heading-3 text-themed">
          {copy.title}{" "}
          <span className="text-themed-muted">
            {copy.accent}
          </span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">{copy.blurb}</p>
      </div>

      {/* Scrolls rather than wrapping at 390px, so the strip stays one row. */}
      <div
        className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1"
        role="tablist"
        aria-label="Team"
      >
        {tabs.map(({ id, label, icon: Icon }) => {
          const on = active === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`team-tab-${id}`}
              aria-selected={on}
              aria-controls={`team-panel-${id}`}
              onClick={() => setTab(id)}
              className={cn(
                /* A tab is a selection, not the view's action: the selected
                   one rises a rung and keeps a hairline. It used to be a
                   blue-tinted plate with a blue edge, on a view whose real
                   button is also blue (§6). 44px hit area on a thumb. */
                "text-control flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-md border px-3 transition-colors duration-state ease-state sm:min-h-[32px]",
                on
                  ? "border-themed bg-[var(--surface-secondary)] text-themed"
                  : "border-transparent text-themed-muted hover:text-themed",
              )}
            >
              <Icon className="h-4 w-4" aria-hidden />
              {label}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`team-panel-${active}`}
        aria-labelledby={`team-tab-${active}`}
      >
        {active === "roster" && <OrgTeamCard orgKind={orgKind} />}

        {active === "editors" && (
          <div className="space-y-8">
            <LeaderEditorOverviewView
              overviewEndpoint={endpoints.editorOverview}
              pageBase={endpoints.editorBase}
              teamHref={endpoints.teamHref}
              hideHeader
            />
            <div className="border-t border-themed pt-8">
              <EditorManager
                inviteEndpoint={endpoints.invite}
                assignEndpoint={endpoints.editorAssign}
                hideInvite
                hideHeader
              />
            </div>
          </div>
        )}

        {active === "vas" && (
          <div className="space-y-8">
            <LeaderVaOverviewView
              overviewEndpoint={endpoints.vaOverview}
              pageBase={endpoints.vaBase}
              teamHref={endpoints.teamHref}
              hideHeader
            />
            <div className="border-t border-themed pt-8">
              <VaManager
                inviteEndpoint={endpoints.invite}
                assignEndpoint={endpoints.vaAssign}
                hideInvite
                hideHeader
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
