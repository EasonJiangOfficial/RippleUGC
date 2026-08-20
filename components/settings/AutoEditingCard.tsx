"use client";

/**
 * The creator's own auto-editing switch.
 *
 * Owner, 2026-08-18: *"have auto editing as a toggle thats on by defualt, if
 * they turn it off uploading clips disapears"*.
 *
 * Persists `User.autoEditingEnabled` through the same PATCH /api/user/profile
 * every other creator preference on this page uses, with the same optimistic
 * flip / roll-back-and-toast idiom as MyDashboardVisibilityCard — not a staged
 * Save button.
 *
 * ── How it composes with the assigned-editor gate ─────────────────────────
 * It does NOT replace it. `canSeeAutoEditingUi(hasAssignedEditor, enabled)` is
 * an AND. A creator with no assigned editor is offered nothing here either
 * way, which is why the card SAYS so when there is no editor: without that
 * line, switching it on and seeing no change reads as a broken toggle.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import { Scissors } from "lucide-react";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";

export function AutoEditingCard({
  autoEditingEnabled,
}: {
  /** Current persisted value. Defaults true for a row that never set it. */
  readonly autoEditingEnabled: boolean;
}) {
  const toast = useToast();
  const access = useSendClipsAccess();
  const [enabled, setEnabled] = useState(autoEditingEnabled);
  const [saving, setSaving] = useState(false);

  // Follow a parent re-fetch of the profile (tab refocus, save elsewhere).
  useEffect(() => setEnabled(autoEditingEnabled), [autoEditingEnabled]);

  const handleToggle = async (next: boolean) => {
    if (saving) return;
    const previous = enabled;
    setEnabled(next);
    setSaving(true);
    try {
      const res = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoEditingEnabled: next }),
      });
      if (!res.ok) {
        toast.error("Couldn't update auto editing. Please try again.");
        setEnabled(previous);
      }
    } catch {
      toast.error("Couldn't update auto editing. Please try again.");
      setEnabled(previous);
    } finally {
      setSaving(false);
    }
  };

  const editorName = access.editorName;
  const noEditor = access.status === "ready" && !access.hasAssignedEditor;

  return (
    <Card className="p-4" data-testid="auto-editing-card">
      <div className="flex items-center gap-3 mb-4">
        <div className="p-2.5 rounded-xl bg-blue-500/10 border border-themed text-blue-500 dark:text-blue-400">
          <Scissors className="h-5 w-5" />
        </div>
        <h2 className="text-lg font-semibold text-themed">Auto editing</h2>
      </div>

      <Toggle
        checked={enabled}
        onChange={(next) => void handleToggle(next)}
        tone="blue"
        size="sm"
        className="min-h-11 rounded-lg border border-themed px-2.5 py-2 !mx-0"
        disabled={saving}
        testId="auto-editing-toggle"
        label="Let an editor cut my videos"
        description={
          editorName
            ? `On: your posts offer a clips hand-off to ${editorName}, who sends the finished cut back. Off: the clips upload goes away and you post your own finished videos.`
            : "On: your posts offer a clips hand-off to your assigned editor, who sends the finished cut back. Off: the clips upload goes away and you post your own finished videos."
        }
      />

      {noEditor && (
        <p
          data-testid="auto-editing-no-editor-note"
          className="mt-2 text-xs text-themed-dim"
        >
          You have no editor assigned yet, so there is nothing to hand off
          either way. Ask your community admin to assign you one.
        </p>
      )}
    </Card>
  );
}
