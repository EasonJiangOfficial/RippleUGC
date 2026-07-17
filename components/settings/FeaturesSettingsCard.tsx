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
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { Sparkles, Save } from "lucide-react";

interface FeaturesShape {
  roadmapEnabled?: boolean;
  alertsEnabled?: boolean;
  opportunitiesEnabled?: boolean;
}

/**
 * @param endpoint  The org settings endpoint (/api/brand/settings for a brand,
 *                  /api/community/settings for a community).
 * @param showOpportunities  Whether to expose the COMMUNITY-only Opportunities
 *                  toggle. The card is SHARED with the brand settings surface,
 *                  which must never render OR send `opportunitiesEnabled`
 *                  (codex round-2 finding 17) — so the brand mount passes
 *                  false (the default) and the community mount passes true.
 */
export function FeaturesSettingsCard({
  endpoint,
  showOpportunities = false,
}: {
  endpoint: string;
  showOpportunities?: boolean;
}) {
  const toast = useToast();
  const [roadmapEnabled, setRoadmapEnabled] = useState(true);
  const [alertsEnabled, setAlertsEnabled] = useState(true);
  const [opportunitiesEnabled, setOpportunitiesEnabled] = useState(true);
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
      })
      .catch(() => {
        /* leave defaults; the parent surfaces load errors for its own fields */
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint]);

  const handleSave = async () => {
    setIsSaving(true);
    try {
      // opportunitiesEnabled is sent ONLY on the community surface — the brand
      // endpoint neither accepts nor persists it (codex round-2 finding 17). A
      // brand mount (showOpportunities=false) must never put it on the wire.
      const body: FeaturesShape = { roadmapEnabled, alertsEnabled };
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
    <GlassCard>
      <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
        <Sparkles className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
        <h2 className="text-base font-semibold text-themed">Features</h2>
      </div>

      <div className="space-y-5">
        <Toggle
          checked={roadmapEnabled}
          onChange={setRoadmapEnabled}
          tone="blue"
          testId="roadmap-enabled-toggle"
          label="Roadmap"
          description="Turning this off removes Roadmap from the nav bar and takes it out of effect for your creators — no new step completions notify your team, and the roadmap pages become unavailable. Re-enabling instantly restores everything; nothing is deleted."
        />
        <Toggle
          checked={alertsEnabled}
          onChange={setAlertsEnabled}
          tone="blue"
          testId="alerts-enabled-toggle"
          label="Alerts"
          description="Turning this off removes Alerts from the nav bar and takes it out of effect — the nightly trend evaluation stops generating alerts for your org, digest emails and Discord pings stop, and the Alerts page shows as disabled. Existing alerts are preserved; re-enabling restores the feed."
        />
        {/* COMMUNITY-only — the brand mount passes showOpportunities=false so
            this toggle (and its opportunitiesEnabled field) never appear on the
            brand settings surface (codex round-2 finding 17). */}
        {showOpportunities && (
          <Toggle
            checked={opportunitiesEnabled}
            onChange={setOpportunitiesEnabled}
            tone="blue"
            testId="opportunities-enabled-toggle"
            label="Opportunities"
            description="Turning this off removes Opportunities from your nav bar and takes it out of effect — your creators can no longer browse or apply to opportunities, member referrals stop, and the board pages become unavailable. Existing posts and applications are preserved; re-enabling instantly restores everything."
          />
        )}

        <div className="pt-1">
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            isLoading={isSaving}
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save Features
          </Button>
        </div>
      </div>
    </GlassCard>
  );
}
