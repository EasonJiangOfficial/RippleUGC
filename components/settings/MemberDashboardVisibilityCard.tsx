"use client";

/**
 * Member-dashboard visibility card (2026-07-17 owner directive).
 *
 * TWO independent org toggles controlling what shows on a MEMBER's own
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

interface MemberDashboardVisibilityShape {
  showMemberDashboardRoadmap?: boolean;
  showMemberDashboardTodos?: boolean;
  showMemberCommunityAnalytics?: boolean;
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
}: {
  endpoint: string;
  disabled?: boolean;
}) {
  const toast = useToast();
  const [showRoadmap, setShowRoadmap] = useState(true);
  const [showTodos, setShowTodos] = useState(true);
  const [showAnalytics, setShowAnalytics] = useState(true);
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
        body: JSON.stringify({
          showMemberDashboardRoadmap: showRoadmap,
          showMemberDashboardTodos: showTodos,
          showMemberCommunityAnalytics: showAnalytics,
        }),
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
      toast.success("Member dashboard settings saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save dashboard settings";
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center gap-2.5 border-b border-themed pb-3">
        <LayoutDashboard className="h-5 w-5 text-blue-500 dark:text-blue-400" />
        <h2 className="text-base font-semibold text-themed">Member dashboard</h2>
        {disabled && <OwnerOnlyBadge className="ml-auto" />}
      </div>

      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
          <Toggle
            checked={showRoadmap}
            onChange={setShowRoadmap}
            disabled={disabled}
            tone="blue"
            size="sm"
            className="min-h-11 rounded-lg border border-themed px-2.5 py-2 !mx-0"
            testId="show-member-dashboard-roadmap-toggle"
            label="Show onboarding roadmap"
            description="The Roadmap tab on each member's dashboard, showing their next-up steps in your community/brand roadmap. Turning this off only hides it from the dashboard — the roadmap itself, notifications, and progress tracking are unaffected."
          />
          <Toggle
            checked={showTodos}
            onChange={setShowTodos}
            disabled={disabled}
            tone="blue"
            size="sm"
            className="min-h-11 rounded-lg border border-themed px-2.5 py-2 !mx-0"
            testId="show-member-dashboard-todos-toggle"
            label="Show to-dos & weekly goals on member dashboards"
            description="The To-dos and Weekly goals tabs on each member's dashboard (both what you assign and what they set for themselves). Turning this off only hides the tabs — nothing is deleted and members can still manage them from the community page."
          />
          <Toggle
            checked={showAnalytics}
            onChange={setShowAnalytics}
            disabled={disabled}
            tone="blue"
            size="sm"
            className="min-h-11 rounded-lg border border-themed px-2.5 py-2 !mx-0"
            testId="show-member-community-analytics-toggle"
            label="Show community analytics to members"
            description="Members see community-wide totals, trend charts, and the ranked peer leaderboard on the community page. Turning this off hides all of that — a member's OWN rank ('You're #N of M') always still shows. Enforced server-side, not just hidden."
          />
        </div>

        <div className="flex justify-end border-t border-themed pt-3">
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            isLoading={isSaving}
            disabled={disabled}
            title={disabled ? OWNER_ONLY_TITLE : undefined}
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save
          </Button>
        </div>
      </div>
    </Card>
  );
}
