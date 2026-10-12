"use client";

/**
 * SetDefaultHashtagsPrompt — the ONE editor for `Campaign.defaultHashtags`,
 * rendered behind TWO doors.
 *
 * DOOR 1 (planner, `alwaysOpen` false — the original): a collapsed "Set
 * default hashtags for this campaign" link under the post composer's Hashtags
 * field (PlannerSlideout), shown only when the campaign has none yet.
 *
 * DOOR 2 (Drive auto-post settings, `alwaysOpen` true): an already-expanded
 * editor seeded with the saved value, sitting directly under the campaign
 * picker in DriveAutoPostSettings. A creator who auto-posts from Drive never
 * opens the planner composer, so door 1 was invisible to exactly the people
 * whose every video inherits this value (paying-creator report, 2026-08-15).
 *
 * ONE SOURCE OF TRUTH, TWO DOORS: both write the same
 * PATCH /api/campaigns/[id] `defaultHashtags` field, so a value set at either
 * door shows at the other. Creator's OWN campaigns only — brand-sponsored
 * replicas own defaultHashtags and the PATCH strips it server-side
 * (`isBrandSponsoredReplica`, app/api/campaigns/[id]/route.ts), so callers
 * must not render an editor for those or the save silently no-ops.
 */

import { useState } from "react";
import { countHashtags, MAX_HASHTAGS } from "@/lib/hashtags";
import { Hash } from "lucide-react";
import { useToast } from "@/lib/toast-context";

// The composer's hashtag cap and the campaign PATCH refine share one rule:
// lib/hashtags.ts (5 #hashtags; @mentions never count).

interface Props {
  campaignId: string;
  campaignName: string;
  /** Pre-fill from what the user already typed in the post's hashtags box. */
  suggestedValue?: string;
  /** Fired with the saved value so the parent can use it immediately. */
  onSaved: (value: string) => void;
  /** Door 2: skip the collapsed link and render the editor expanded. */
  alwaysOpen?: boolean;
  /** Door 2: the value already saved on the campaign, used to seed the input. */
  initialValue?: string;
  /** Door 2: replaces the "pre-fill every new post you plan" explainer. */
  description?: string;
}

export function SetDefaultHashtagsPrompt({
  campaignId,
  campaignName,
  suggestedValue,
  onSaved,
  alwaysOpen = false,
  initialValue,
  description,
}: Props) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(initialValue ?? "");
  const [saving, setSaving] = useState(false);

  /**
   * Nothing to save when the box still matches what is stored. On door 2 this
   * is what keeps the button honest: it is mounted permanently against a
   * campaign that usually HAS no hashtags yet, and an always-enabled Save on an
   * empty box invites a click that PATCHes null over null and reports
   * "cleared". Door 1 keeps its original rule (it only ever adds a first
   * value, so empty is simply not submittable).
   */
  const saved = (initialValue ?? "").trim();
  const nothingToSave = alwaysOpen
    ? value.trim() === saved
    : !value.trim();

  const save = async () => {
    const trimmed = value.trim();
    // Door 2 is the campaign's standing setting, so emptying the box is a real
    // intent — send null to clear it (the PATCH schema is `.nullable()`).
    if (nothingToSave) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultHashtags: trimmed || null }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(
          typeof d.error === "string"
            ? d.error
            : "Failed to save default hashtags & @mentions",
        );
      }
      toast.success(
        trimmed
          ? `Default hashtags & @mentions saved for ${campaignName}`
          : `Default hashtags & @mentions cleared for ${campaignName}`,
      );
      onSaved(trimmed);
      setOpen(false);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to save default hashtags & @mentions",
      );
    } finally {
      setSaving(false);
    }
  };

  if (!open && !alwaysOpen) {
    return (
      <button
        type="button"
        onClick={() => {
          setValue(suggestedValue?.trim() ?? "");
          setOpen(true);
        }}
        className="inline-flex items-center gap-1.5 text-xs text-[var(--link)] hover:underline transition-colors"
        data-testid="set-default-hashtags-prompt"
      >
        <Hash className="w-3 h-3" />
        Set default hashtags &amp; @mentions for this UGC deal
      </button>
    );
  }

  return (
    <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] p-3 space-y-2">
      <p className="text-xs text-themed-muted">
        {description ?? (
          <>
            These hashtags pre-fill every new post you plan for{" "}
            <span className="font-medium text-themed">{campaignName}</span>.
          </>
        )}
      </p>
      <input
        type="text"
        value={value}
        onChange={(e) => {
          if (countHashtags(e.target.value) <= MAX_HASHTAGS) {
            setValue(e.target.value);
          }
        }}
        maxLength={2200}
        placeholder="#brand #marketing #ugc @yourbrand"
        aria-label="Default hashtags & @mentions for this UGC deal"
        className="w-full glass-input p-2.5 text-sm"
        data-testid="set-default-hashtags-input"
      />
      <div className="flex items-center justify-between">
        <span
          className={`text-xs ${
            countHashtags(value) >= MAX_HASHTAGS
              ? "text-[var(--color-warning)]"
              : "text-themed-dim"
          }`}
        >
          {countHashtags(value)} / {MAX_HASHTAGS} · @mentions don&apos;t count
        </span>
        <div className="flex items-center gap-2">
          {/* Door 2 has nothing to collapse back to — it IS the section. */}
          {!alwaysOpen && (
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-themed-muted hover:text-themed surface-secondary border border-themed transition-colors"
            >
              Cancel
            </button>
          )}
          <button
            type="button"
            onClick={save}
            disabled={saving || nothingToSave}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--color-primary)] text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)] transition-colors disabled:opacity-50"
            data-testid="set-default-hashtags-save"
          >
            {saving ? "Saving…" : "Save default"}
          </button>
        </div>
      </div>
    </div>
  );
}
