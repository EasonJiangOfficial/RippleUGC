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
import { Sparkles, Save } from "lucide-react";

interface FeaturesShape {
  roadmapEnabled?: boolean;
  alertsEnabled?: boolean;
}

export function FeaturesSettingsCard({ endpoint }: { endpoint: string }) {
  const toast = useToast();
  const [roadmapEnabled, setRoadmapEnabled] = useState(true);
  const [alertsEnabled, setAlertsEnabled] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(endpoint)
      .then((r) => (r.ok ? safeJson<FeaturesShape>(r) : null))
      .then((raw) => {
        if (cancelled || !raw) return;
        setRoadmapEnabled(raw.roadmapEnabled ?? true);
        setAlertsEnabled(raw.alertsEnabled ?? true);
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
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roadmapEnabled, alertsEnabled }),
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
    <Card className="p-5">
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
    </Card>
  );
}
