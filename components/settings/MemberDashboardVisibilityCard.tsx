"use client";

/**
 * Member-dashboard visibility card (2026-07-17 owner directive).
 *
 * TWO independent org toggles controlling what shows on a team member's own
 * /dashboard: the Roadmap tab (community/brand next-up card) and the
 * combined To-dos + Weekly-goals tabs. Deliberately kept separate from
 * FeaturesSettingsCard: those toggles (roadmapEnabled/alertsEnabled/
 * opportunitiesEnabled) are MASTER feature switches that take a whole
 * feature out of effect; these two only hide a dashboard block — the
 * underlying roadmap/to-dos/weekly-goals stay fully functional everywhere
 * else (community-view member tabs, notifications, progress tracking).
 *
 * AuthZ mirrors the Features card exactly (owner-only PATCH — see
 * app/api/{brand,community}/settings/route.ts) even though the visual
 * language borrows from VisibilitySettingsCard — this is a per-org,
 * program-wide decision, not a personal preference.
 *
 * A creator can ALSO self-hide either block for just themselves regardless
 * of this org setting (see the "Hide" affordance on CreatorWorkspaceHub,
 * persisted via PATCH /api/user/profile) — the org setting always wins the
 * OTHER direction (org-off supersedes a creator's own "on").
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { OwnerOnlyBadge, OWNER_ONLY_TITLE } from "@/components/settings/OwnerOnlyBadge";
import { LayoutDashboard, Save } from "lucide-react";
import {
  STAFF_HIDEABLE_NAV_ITEMS,
} from "@/lib/org/hideable-nav-items";

interface MemberDashboardVisibilityShape {
  showMemberDashboardRoadmap?: boolean;
  showMemberDashboardTodos?: boolean;
  showMemberCommunityAnalytics?: boolean;
  hiddenNavItems?: unknown;
}

function normalizeHiddenNav(raw: unknown): Set<string> {
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((v): v is string => typeof v === "string"));
}

/**
 * @param endpoint  The org settings endpoint (/api/brand/settings for a brand,
 *                  /api/community/settings for a community).
 * @param disabled  Render read-only-in-effect (owner-only affordance). Every
 *                  field this card sends (showMemberDashboardRoadmap/
 *                  showMemberDashboardTodos/showMemberCommunityAnalytics) is
 *                  OWNER-only server-side on BOTH surfaces — the whole brand
 *                  route (requireBrandOwner) and the community route's
 *                  explicit owner-only field allowlist — so both mounts pass
 *                  `disabled={!isOwner}`.
 */
export function MemberDashboardVisibilityCard({
  endpoint,
  disabled = false,
  embedded = false,
  inert = false,
}: {
  endpoint: string;
  disabled?: boolean;
  embedded?: boolean;
  /** Brand has no member-facing view yet — note only, toggles still save. */
  inert?: boolean;
}) {
  const toast = useToast();
  const [showRoadmap, setShowRoadmap] = useState(true);
  const [showTodos, setShowTodos] = useState(true);
  const [showAnalytics, setShowAnalytics] = useState(true);
  const [hiddenNav, setHiddenNav] = useState<Set<string>>(new Set());
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(endpoint)
      .then((r) => (r.ok ? safeJson<MemberDashboardVisibilityShape>(r) : null))
      .then((raw) => {
        if (cancelled || !raw) return;
        setShowRoadmap(raw.showMemberDashboardRoadmap ?? true);
        setShowTodos(raw.showMemberDashboardTodos ?? true);
        setShowAnalytics(raw.showMemberCommunityAnalytics ?? true);
        setHiddenNav(normalizeHiddenNav(raw.hiddenNavItems));
      })
      .catch(() => {
        /* leave defaults; the parent surfaces load errors for its own fields */
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint]);

  const handleSave = async () => {
    if (disabled) return; // defense in depth — the Save button is also disabled below.
    setIsSaving(true);
    try {
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          embedded
            ? {
                showMemberDashboardRoadmap: showRoadmap,
                showMemberDashboardTodos: showTodos,
                showMemberCommunityAnalytics: showAnalytics,
                hiddenNavItems: Array.from(hiddenNav),
              }
            : {
                showMemberDashboardRoadmap: showRoadmap,
                showMemberDashboardTodos: showTodos,
                showMemberCommunityAnalytics: showAnalytics,
              },
        ),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      const raw = (await res.json()) as MemberDashboardVisibilityShape;
      setShowRoadmap(raw.showMemberDashboardRoadmap ?? showRoadmap);
      setShowTodos(raw.showMemberDashboardTodos ?? showTodos);
      setShowAnalytics(raw.showMemberCommunityAnalytics ?? showAnalytics);
      if (embedded) {
        setHiddenNav(normalizeHiddenNav(raw.hiddenNavItems));
      }
      toast.success("Member dashboard settings saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save dashboard settings";
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  const setStaffNavVisible = (key: string, visible: boolean) => {
    setHiddenNav((prev) => {
      const nextSet = new Set(prev);
      if (visible) nextSet.delete(key);
      else nextSet.add(key);
      return nextSet;
    });
  };

  const body = (
      <div className="space-y-3">
        {embedded && (
          <p className="text-xs text-themed-dim">
            Choose what team members see on their community page and sidebar.
            The dashboard page stays available even when every block below is
            off.
          </p>
        )}
        {embedded && inert && (
          <p
            data-testid="member-blocks-inert-note"
            className="rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-xs text-themed-muted"
          >
            Your creators reach you through a campaign, which has its own
            leaderboard — there is no member view into a brand yet. These
            settings save, but they take effect only on a community.
          </p>
        )}
        <div
          data-testid="settings-toggle-grid"
          className="grid grid-cols-1 gap-2"
        >
        <Toggle
          checked={showRoadmap}
          onChange={setShowRoadmap}
          disabled={disabled}
          tone="blue"
          size="sm"
          className="min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0"
          testId="show-member-dashboard-roadmap-toggle"
          label="Show onboarding roadmap"
          description="The Roadmap tab on each team member's community page and sidebar. Turning this off hides that tab for team members. The roadmap itself, notifications, and progress tracking stay available to you."
        />
        <Toggle
          checked={showTodos}
          onChange={setShowTodos}
          disabled={disabled}
          tone="blue"
          size="sm"
          className="min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0"
          testId="show-member-dashboard-todos-toggle"
          label="Show to-dos & weekly goals on team member dashboards"
          description="The To-dos and Weekly goals tabs on each team member's community page and sidebar. Turning this off hides both tabs for team members. Nothing is deleted."
        />
        <Toggle
          checked={showAnalytics}
          onChange={setShowAnalytics}
          disabled={disabled}
          tone="blue"
          size="sm"
          className="min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0"
          testId="show-member-community-analytics-toggle"
          label="Show community analytics to team members"
          description="Team members see community-wide totals, trend charts, and the ranked peer leaderboard on the community page. Turning this off hides all of that — a team member's OWN rank ('You're #N of M') always still shows. Enforced server-side, not just hidden."
        />

        {embedded &&
          STAFF_HIDEABLE_NAV_ITEMS.map((item) => (
            <Toggle
              key={item.key}
              checked={!hiddenNav.has(item.key)}
              onChange={(next) => setStaffNavVisible(item.key, next)}
              disabled={disabled}
              tone="blue"
              size="sm"
              className="min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0"
              testId={`sidebar-item-${item.key}-toggle`}
              label={item.label}
              description={`Who on the team can see ${item.label} in the org sidebar. Creators in the org never see this item.`}
            />
          ))}
        </div>

        <div className="flex justify-end border-t border-themed pt-3">
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            isLoading={isSaving}
            disabled={disabled}
            title={disabled ? OWNER_ONLY_TITLE : undefined}
            data-testid="audience-members-save"
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save
          </Button>
        </div>
      </div>
  );

  if (embedded) return body;

  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center gap-2.5 border-b border-themed pb-3">
        <LayoutDashboard className="h-5 w-5 text-blue-500 dark:text-blue-400" />
        <h2 className="text-base font-semibold text-themed">Member dashboard</h2>
        {disabled && <OwnerOnlyBadge className="ml-auto" />}
      </div>
      {body}
    </Card>
  );
}
