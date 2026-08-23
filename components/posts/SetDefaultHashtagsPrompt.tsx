"use client";

/**
 * SetDefaultHashtagsPrompt — inline planner touchpoint for campaigns that
 * have NO default hashtags yet.
 *
 * Rendered under the post composer's Hashtags field (PlannerSlideout) for
 * the creator's OWN campaigns only (brand campaigns own defaultHashtags —
 * the campaign PATCH strips it server-side). Expands into a small input and
 * saves via the existing PATCH /api/campaigns/[id] `defaultHashtags` field;
 * new drafts then pick the default up exactly as they already do.
 */

import { useState } from "react";
import { Hash } from "lucide-react";
import { useToast } from "@/lib/toast-context";

// Mirrors the composer's hashtag cap (PlannerSlideout MAX_HASHTAGS) and the
// campaign PATCH schema's "Maximum 5 hashtags allowed" refine.
const MAX_HASHTAGS = 5;

function countHashtags(value: string): number {
  return (value.match(/#\S+/g) ?? []).length;
}

interface Props {
  campaignId: string;
  campaignName: string;
  /** Pre-fill from what the user already typed in the post's hashtags box. */
  suggestedValue?: string;
  /** Fired with the saved value so the parent can use it immediately. */
  onSaved: (value: string) => void;
}

export function SetDefaultHashtagsPrompt({
  campaignId,
  campaignName,
  suggestedValue,
  onSaved,
}: Props) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultHashtags: trimmed }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(
          typeof d.error === "string"
            ? d.error
            : "Failed to save default hashtags",
        );
      }
      toast.success(`Default hashtags saved for ${campaignName}`);
      onSaved(trimmed);
      setOpen(false);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to save default hashtags",
      );
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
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
        Set default hashtags for this UGC deal
      </button>
    );
  }

  return (
    <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] p-3 space-y-2">
      <p className="text-xs text-themed-muted">
        These hashtags pre-fill every new post you plan for{" "}
        <span className="font-medium text-themed">{campaignName}</span>.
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
        placeholder="#brand #marketing #ugc"
        aria-label="Default hashtags for this UGC deal"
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
          {countHashtags(value)} / {MAX_HASHTAGS}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-themed-muted hover:text-themed surface-secondary border border-themed transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || !value.trim()}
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
