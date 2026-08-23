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
 * an AND, and this card is the second half of it.
 *
 * ⚠️ WITH NO ASSIGNED EDITOR THE CARD DOES NOT RENDER (2026-08-21). It used to
 * render with a note reading "You have no editor assigned yet, so there is
 * nothing to hand off either way", on the reasoning that a toggle with no
 * visible effect reads as broken. Owner: *"make sure if theres no editors
 * assigned to creators htey dont see a place to submit clips for videos to be
 * edited across all surfaces"*. A settings row for a feature with no surface
 * left is that surface's last hiding place, so the whole Card goes.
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

  // ⚠️ NO ASSIGNED EDITOR HIDES THE WHOLE CARD. Owner, 2026-08-21: *"make sure
  // if theres no editors assigned to creators htey dont see a place to submit
  // clips for videos to be edited across all surfaces"*. This card used to
  // render with a note reading "You have no editor assigned yet, so there is
  // nothing to hand off either way" — a settings row for a feature the creator
  // cannot reach, which is the hollow shell "dont see" rules out. The whole
  // Card goes rather than the toggle alone, because a heading with an
  // explanation and no control under it is exactly that shell.
  //
  // The stored `User.autoEditingEnabled` is UNTOUCHED, so a creator who
  // switched it off, lost their editor and is later reassigned gets the card
  // back in the state they left it.
  //
  // `status !== "ready"` also renders nothing: showing the card and pulling it
  // away one tick later is the flash this area was complained about for.
  if (access.status !== "ready" || !access.hasAssignedEditor) return null;

  return (
    <Card className="p-4" data-testid="auto-editing-card">
      <div className="flex items-center gap-3 mb-4">
        <div className="p-2.5 rounded-md border border-themed bg-[var(--surface-secondary)] text-themed-muted">
          <Scissors className="h-5 w-5" />
        </div>
        <h2 className="text-body-sm font-medium text-themed">Auto editing</h2>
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

    </Card>
  );
}
