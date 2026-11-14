"use client";

/**
 * My-planner visibility card (2026-07-17) — the REVERSIBLE creator
 * self-service control for the two CreatorWorkspaceHub blocks the org toggles
 * also govern (Roadmap, and the combined To-dos + Weekly goals).
 *
 * ⚠️ WHERE THOSE BLOCKS ACTUALLY RENDER: the Planner tab of Auto Poster
 * (`app/posts/create/page.tsx`), NOT `/dashboard`. The hub moved there (owner
 * directive: Analytics is pure analytics — see the note at
 * `app/dashboard/page.tsx`), and this card's copy did not follow, so every
 * string here named a page that no longer held anything it toggles. The copy
 * says "planner" now.
 *
 * ⚠️ THE STORED KEYS STAY `hideDashboardRoadmap` / `hideDashboardTodos`, and
 * so do the `data-testid`s. They are persisted preference names, not copy:
 * renaming a key would read as unset and silently UN-hide the block for every
 * creator who had hidden it.
 *
 * WHY THIS EXISTS: the initial build shipped creator self-hide as a ONE-WAY
 * "Hide from my planner" affordance on CreatorWorkspaceHub with no way back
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
 *
 * ⛳ "Require approval by default" (owner 2026-10-23) rides here too, with the
 * OPPOSITE polarity: checked = `User.requireApprovalByDefault` true. It decides
 * whether a NEW post starts with Require approval on; every "Require approval
 * before publishing" switch links here (`/settings#require-approval-default`),
 * so this card scrolls to and focuses it on that hash. Read-only under View-as.
 *
 * ⛳ "Auto-add rows from my daily target" (owner 2026-11-14): checked =
 * `User.autoDailyRowsEnabled`, default ON. Off stops `ensureDailyRows` from
 * creating the empty daily-target rows. Read-only under View-as.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Toggle } from "@/components/ui/Toggle";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { setRequireApprovalDefault } from "@/components/posts/use-require-approval-default";
import { REQUIRE_APPROVAL_DEFAULT_SETTINGS_ID } from "@/lib/posts/new-post-defaults";
import { useToast } from "@/lib/toast-context";
import { ListVideo } from "lucide-react";
import { SettingsCardHeader } from "@/components/settings/SettingsCardHeader";

type HideField =
  | "hideDashboardRoadmap"
  | "hideDashboardTodos"
  | "requireApprovalByDefault"
  | "autoDailyRowsEnabled";

interface MyDashboardVisibilityCardProps {
  /** Current persisted "hidden" state for the Roadmap block. */
  hideRoadmap: boolean;
  /** Current persisted "hidden" state for the To-dos + Weekly-goals block. */
  hideTodos: boolean;
  /** Current persisted `User.requireApprovalByDefault`. Defaults false. */
  requireApprovalByDefault?: boolean;
  /** Current persisted `User.autoDailyRowsEnabled`. `undefined` reads as ON. */
  autoDailyRowsEnabled?: boolean;
}

export function MyDashboardVisibilityCard({
  hideRoadmap,
  hideTodos,
  requireApprovalByDefault = false,
  autoDailyRowsEnabled = true,
}: MyDashboardVisibilityCardProps) {
  const toast = useToast();
  // View-as is read-only (middleware 403s every write).
  const { readOnly } = useImpersonation();
  const [hidden, setHidden] = useState({
    hideDashboardRoadmap: hideRoadmap,
    hideDashboardTodos: hideTodos,
    requireApprovalByDefault,
    autoDailyRowsEnabled,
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
      requireApprovalByDefault,
      autoDailyRowsEnabled,
    });
  }, [hideRoadmap, hideTodos, requireApprovalByDefault, autoDailyRowsEnabled]);

  // Deep link from every "Require approval before publishing" switch: bring
  // the row into view and focus its switch.
  useEffect(() => {
    if (window.location.hash !== `#${REQUIRE_APPROVAL_DEFAULT_SETTINGS_ID}`) return;
    const el = document.getElementById(REQUIRE_APPROVAL_DEFAULT_SETTINGS_ID);
    el?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    el?.focus({ preventScroll: true });
  }, []);

  // `nextHide` is the value to PERSIST. The two "Show …" toggles pass `!show`;
  // the approval default and auto rows pass their checked state as is.
  const handleToggle = async (field: HideField, nextHide: boolean) => {
    // Ignore a same-field toggle while THAT field's PATCH is still pending —
    // exactly one request per field is in flight at a time. The other field
    // stays independently usable.
    if (savingFields.has(field)) return;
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
            : "Couldn't update your planner preference. Please try again.",
        );
        setHidden((h) => ({ ...h, [field]: prevHide }));
      } else if (field === "requireApprovalByDefault") {
        // A composer opened later in this session starts on the new value.
        setRequireApprovalDefault(nextHide);
      }
    } catch {
      toast.error("Couldn't update your planner preference. Please try again.");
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
      <SettingsCardHeader icon={ListVideo} title="My planner" />

      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        <Toggle
          checked={!hidden.hideDashboardRoadmap}
          onChange={(show) => handleToggle("hideDashboardRoadmap", !show)}
          tone="blue"
          size="sm"
          className="min-h-11 rounded-lg border border-themed px-2.5 py-2 !mx-0"
          disabled={savingFields.has("hideDashboardRoadmap")}
          testId="show-my-dashboard-roadmap-toggle"
          label="Show the roadmap on my planner"
          description="The Roadmap tab and its community/brand next-up card, on the Planner tab in Auto Poster. Turning this off only hides the block from your own planner. Nothing is deleted. If your community/brand has hidden it, it stays hidden regardless of this setting."
        />
        <Toggle
          checked={!hidden.hideDashboardTodos}
          onChange={(show) => handleToggle("hideDashboardTodos", !show)}
          tone="blue"
          size="sm"
          className="min-h-11 rounded-lg border border-themed px-2.5 py-2 !mx-0"
          disabled={savingFields.has("hideDashboardTodos")}
          testId="show-my-dashboard-todos-toggle"
          label="Show to-dos & weekly goals on my planner"
          description="The To-dos and Weekly goals tabs on the Planner tab in Auto Poster. Turning this off only hides the tabs from your planner. You can still manage them from the community page, and your community/brand's setting still applies."
        />
        <Toggle
          checked={hidden.requireApprovalByDefault}
          onChange={(on) => handleToggle("requireApprovalByDefault", on)}
          tone="blue"
          size="sm"
          className="min-h-11 rounded-lg border border-themed px-2.5 py-2 !mx-0"
          disabled={readOnly || savingFields.has("requireApprovalByDefault")}
          id={REQUIRE_APPROVAL_DEFAULT_SETTINGS_ID}
          testId="require-approval-default-toggle"
          label="Require approval by default"
        />
        <Toggle
          checked={hidden.autoDailyRowsEnabled}
          onChange={(on) => handleToggle("autoDailyRowsEnabled", on)}
          tone="blue"
          size="sm"
          className="min-h-11 rounded-lg border border-themed px-2.5 py-2 !mx-0"
          disabled={readOnly || savingFields.has("autoDailyRowsEnabled")}
          testId="auto-daily-rows-toggle"
          label="Auto-add rows from my daily target"
          description="Each day, adds empty rows to your planner for every deal's daily video target. Turn off to add rows yourself."
        />
      </div>
    </Card>
  );
}
