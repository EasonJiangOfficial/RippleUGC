"use client";

/**
 * Features settings card (Roadmap / Alerts master toggles).
 *
 * Follows the exact shape of VisibilitySettingsCard (same file, same
 * endpoint prop, same GET-on-mount / PATCH-on-save contract) so the two
 * cards behave identically in Settings. Unlike Visibility (which only hides
 * a UI element), these two toggles are MASTER feature switches: turning one
 * off removes the nav item AND puts the feature out of effect — no
 * generation, no sending, no pages. See prisma/schema.prisma
 * User.roadmapEnabled/alertsEnabled.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { OwnerOnlyBadge, OWNER_ONLY_TITLE } from "@/components/settings/OwnerOnlyBadge";
import { Sparkles, Save } from "lucide-react";

interface FeaturesShape {
  roadmapEnabled?: boolean;
  alertsEnabled?: boolean;
  opportunitiesEnabled?: boolean;
  todosAndWeeklyGoalsEnabled?: boolean;
}

/**
 * @param endpoint  The org settings endpoint (/api/brand/settings for a brand,
 *                  /api/community/settings for a community).
 * @param showOpportunities  Whether to expose the COMMUNITY-only Opportunities
 *                  toggle. The card is SHARED with the brand settings surface,
 *                  which must never render OR send `opportunitiesEnabled`
 *                  (codex round-2 finding 17) — so the brand mount passes
 *                  false (the default) and the community mount passes true.
 * @param disabled  Render read-only-in-effect (owner-only affordance). Every
 *                  field this card sends (roadmapEnabled/alertsEnabled/
 *                  opportunitiesEnabled) is OWNER-only server-side on BOTH
 *                  surfaces — the whole brand route (requireBrandOwner) and
 *                  the community route's explicit owner-only field allowlist
 *                  — so both mounts pass `disabled={!isOwner}`.
 */
export function FeaturesSettingsCard({
  endpoint,
  showOpportunities = false,
  disabled = false,
}: {
  endpoint: string;
  showOpportunities?: boolean;
  disabled?: boolean;
}) {
  const toast = useToast();
  const [roadmapEnabled, setRoadmapEnabled] = useState(true);
  const [alertsEnabled, setAlertsEnabled] = useState(true);
  const [opportunitiesEnabled, setOpportunitiesEnabled] = useState(true);
  // Defaults TRUE — the owner's directive is "by default it should be on".
  const [todosAndWeeklyGoalsEnabled, setTodosAndWeeklyGoalsEnabled] =
    useState(true);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(endpoint)
      .then((r) => (r.ok ? safeJson<FeaturesShape>(r) : null))
      .then((raw) => {
        if (cancelled || !raw) return;
        setRoadmapEnabled(raw.roadmapEnabled ?? true);
        setAlertsEnabled(raw.alertsEnabled ?? true);
        setOpportunitiesEnabled(raw.opportunitiesEnabled ?? true);
        setTodosAndWeeklyGoalsEnabled(raw.todosAndWeeklyGoalsEnabled ?? true);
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
      // opportunitiesEnabled is sent ONLY on the community surface — the brand
      // endpoint neither accepts nor persists it (codex round-2 finding 17). A
      // brand mount (showOpportunities=false) must never put it on the wire.
      // todosAndWeeklyGoalsEnabled goes on the wire for BOTH lenses — unlike
      // opportunitiesEnabled, both settings routes accept and persist it (the
      // owner asked for the toggle on the brand side too).
      const body: FeaturesShape = {
        roadmapEnabled,
        alertsEnabled,
        todosAndWeeklyGoalsEnabled,
      };
      if (showOpportunities) {
        body.opportunitiesEnabled = opportunitiesEnabled;
      }
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      const raw = (await res.json()) as FeaturesShape;
      setRoadmapEnabled(raw.roadmapEnabled ?? roadmapEnabled);
      setAlertsEnabled(raw.alertsEnabled ?? alertsEnabled);
      setTodosAndWeeklyGoalsEnabled(
        raw.todosAndWeeklyGoalsEnabled ?? todosAndWeeklyGoalsEnabled,
      );
      if (showOpportunities) {
        setOpportunitiesEnabled(raw.opportunitiesEnabled ?? opportunitiesEnabled);
      }
      toast.success("Feature settings saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save feature settings";
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center gap-2.5 border-b border-themed pb-3">
        <Sparkles className="h-5 w-5 text-blue-500 dark:text-blue-400" />
        <h2 className="text-base font-semibold text-themed">Features</h2>
        {disabled && <OwnerOnlyBadge className="ml-auto" />}
      </div>
      <p
        data-testid="features-org-kill-note"
        className="mb-3 text-xs text-themed-dim"
      >
        Org-wide kill for the whole org — not the Creators / Team members
        tabs. Off removes the product for everyone: nav, pages, emails, and
        jobs. Use What people see to hide a thing that is still on.
      </p>

      <div className="space-y-3">
        <div
          data-testid="settings-toggle-grid"
          className="grid grid-cols-1 gap-2"
        >
        <Toggle
          checked={roadmapEnabled}
          onChange={setRoadmapEnabled}
          disabled={disabled}
          tone="blue"
          size="sm"
          className="min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0"
          testId="roadmap-enabled-toggle"
          label="Roadmap"
          description="Org-wide kill, not the Creators / Team members tabs. Off removes Roadmap from every nav and takes it out of effect — no new step completions notify your team, and the roadmap pages become unavailable. Re-enabling instantly restores everything; nothing is deleted."
        />
        <Toggle
          checked={alertsEnabled}
          onChange={setAlertsEnabled}
          disabled={disabled}
          tone="blue"
          size="sm"
          className="min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0"
          testId="alerts-enabled-toggle"
          label="Alerts"
          description="Org-wide kill for the whole org. Off removes Alerts from the nav and takes it out of effect — the nightly trend evaluation stops generating alerts, digest emails and Discord pings stop, and the Alerts page shows as disabled. Existing alerts are preserved; re-enabling restores the feed."
        />
        {/* ORG-WIDE To-Dos + Weekly Goals master toggle (owner, 2026-08-09:
            "by default it should be on, you should be able to disable it for
            everyone in settings"). Rendered on BOTH lenses — the brand and
            community creator-detail pages mount the same member-ops card, so
            the toggle has to exist on both. ONE toggle for the two features on
            purpose: see lib/org/todos-weekly-goals.ts. */}
        <Toggle
          checked={todosAndWeeklyGoalsEnabled}
          onChange={setTodosAndWeeklyGoalsEnabled}
          disabled={disabled}
          tone="blue"
          size="sm"
          className="min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0"
          testId="todos-weekly-goals-enabled-toggle"
          label="To-dos & Weekly goals"
          description="Org-wide kill for the whole org — not the Creators / Team members tabs. Off removes To-dos and Weekly goals for everyone: your creator-detail pages, member community view, and sidebar. Assigned to-dos and goals stop reaching members, daily reminder emails stop, and every to-do/weekly-goal route for this org stops answering. Members keep their own personal to-dos and goals. Nothing is deleted; re-enabling instantly restores everything."
        />
        {/* COMMUNITY-only — the brand mount passes showOpportunities=false so
            this toggle (and its opportunitiesEnabled field) never appear on the
            brand settings surface (codex round-2 finding 17). */}
        {showOpportunities && (
          <Toggle
            checked={opportunitiesEnabled}
            onChange={setOpportunitiesEnabled}
            disabled={disabled}
            tone="blue"
            size="sm"
            className="min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0"
            testId="opportunities-enabled-toggle"
            label="Opportunities"
            description="Org-wide kill, not the Creators / Team members tabs. Off removes Opportunities from every nav and takes it out of effect — creators can no longer browse or apply, member referrals stop, and the board pages become unavailable. Existing posts and applications are preserved; re-enabling instantly restores everything."
          />
        )}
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
            Save Features
          </Button>
        </div>
      </div>
    </Card>
  );
}
