"use client";

/**
 * My-dashboard visibility card (2026-07-17) — the REVERSIBLE creator
 * self-service control for the two /dashboard blocks the org toggles also
 * govern (Roadmap, and the combined To-dos + Weekly goals).
 *
 * WHY THIS EXISTS: the initial build shipped creator self-hide as a ONE-WAY
 * "Hide from my dashboard" affordance on CreatorWorkspaceHub with no way back
 * — once hidden, a creator could not un-hide without a DB edit. These two
 * toggles make it reversible from the creator's OWN settings surface (the same
 * place every other /api/user/profile field is edited), reflecting and writing
 * the `hideDashboardRoadmap` / `hideDashboardTodos` preferences through the
 * existing PATCH /api/user/profile.
 *
 * Idiom mirrors the creator EmailNotificationsCard's toggles: instant,
 * optimistic, roll back + toast on failure — NOT a staged Save button. A
 * toggle labelled "Show …" is CHECKED when the block is NOT hidden, so turning
 * it OFF persists `hide = true`.
 *
 * The ORG setting always wins the other direction: even with a block shown
 * here, an org that disabled it keeps it hidden (resolved server-side in
 * lib/creator/dashboard-block-visibility.ts). The description says so.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import { LayoutDashboard } from "lucide-react";

type HideField = "hideDashboardRoadmap" | "hideDashboardTodos";

interface MyDashboardVisibilityCardProps {
  /** Current persisted "hidden" state for the Roadmap block. */
  hideRoadmap: boolean;
  /** Current persisted "hidden" state for the To-dos + Weekly-goals block. */
  hideTodos: boolean;
}

export function MyDashboardVisibilityCard({
  hideRoadmap,
  hideTodos,
}: MyDashboardVisibilityCardProps) {
  const toast = useToast();
  const [hidden, setHidden] = useState({
    hideDashboardRoadmap: hideRoadmap,
    hideDashboardTodos: hideTodos,
  });
  // Per-field in-flight markers. A scalar would let toggling the SECOND row
  // while the FIRST is still saving overwrite the marker (re-enabling the
  // first control mid-flight) and let either request's `finally` clear the
  // other's marker — so two PATCHes for the SAME field could race and the
  // older one finish last, persisting the OPPOSITE of what the UI shows.
  const [savingFields, setSavingFields] = useState<ReadonlySet<HideField>>(
    () => new Set(),
  );

  // Keep in sync if the parent re-fetches the profile (e.g. on tab refocus).
  useEffect(() => {
    setHidden({
      hideDashboardRoadmap: hideRoadmap,
      hideDashboardTodos: hideTodos,
    });
  }, [hideRoadmap, hideTodos]);

  // `show` is the NEXT state of the "Show …" toggle → persisted hide = !show.
  const handleToggle = async (field: HideField, show: boolean) => {
    // Ignore a same-field toggle while THAT field's PATCH is still pending —
    // exactly one request per field is in flight at a time. The other field
    // stays independently usable.
    if (savingFields.has(field)) return;
    const nextHide = !show;
    const prevHide = hidden[field];
    // Optimistic flip.
    setHidden((h) => ({ ...h, [field]: nextHide }));
    setSavingFields((s) => new Set(s).add(field));
    try {
      const res = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: nextHide }),
      });
      if (!res.ok) {
        const data: unknown = await res.json().catch(() => ({}));
        toast.error(
          typeof (data as { error?: unknown })?.error === "string"
            ? (data as { error: string }).error
            : "Couldn't update your dashboard preference. Please try again.",
        );
        setHidden((h) => ({ ...h, [field]: prevHide }));
      }
    } catch {
      toast.error("Couldn't update your dashboard preference. Please try again.");
      setHidden((h) => ({ ...h, [field]: prevHide }));
    } finally {
      // Remove only THIS field's marker — never clear the other field's.
      setSavingFields((s) => {
        const next = new Set(s);
        next.delete(field);
        return next;
      });
    }
  };

  return (
    <Card className="p-4">
      <div className="flex items-center gap-3 mb-4">
        <div className="rounded-xl border border-themed bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] p-2.5 text-[var(--color-primary)]">
          <LayoutDashboard className="h-5 w-5" />
        </div>
        <h2 className="text-lg font-semibold text-themed">My dashboard</h2>
      </div>

      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        <Toggle
          checked={!hidden.hideDashboardRoadmap}
          onChange={(show) => handleToggle("hideDashboardRoadmap", show)}
          tone="blue"
          size="sm"
          className="min-h-11 rounded-lg border border-themed px-2.5 py-2 !mx-0"
          disabled={savingFields.has("hideDashboardRoadmap")}
          testId="show-my-dashboard-roadmap-toggle"
          label="Show the roadmap on my dashboard"
          description="The Roadmap tab and its community/brand next-up card. Turning this off only hides the block from your own dashboard. Nothing is deleted. If your community/brand has hidden it, it stays hidden regardless of this setting."
        />
        <Toggle
          checked={!hidden.hideDashboardTodos}
          onChange={(show) => handleToggle("hideDashboardTodos", show)}
          tone="blue"
          size="sm"
          className="min-h-11 rounded-lg border border-themed px-2.5 py-2 !mx-0"
          disabled={savingFields.has("hideDashboardTodos")}
          testId="show-my-dashboard-todos-toggle"
          label="Show to-dos & weekly goals on my dashboard"
          description="The To-dos and Weekly goals tabs on your own dashboard. Turning this off only hides the tabs from your dashboard. You can still manage them from the community page, and your community/brand's setting still applies."
        />
      </div>
    </Card>
  );
}
