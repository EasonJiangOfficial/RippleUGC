"use client";

/**
 * DealSettingsCard — ONE card on the UGC deal page for the three things a
 * creator sets on a deal: Revenue Tracking (pay terms, earnings breakdown,
 * income outlook), Default Hashtags & @mentions, and the Posting Target.
 *
 * Owner 2026-10-21: "combine these and move the new combined component to
 * right below the account connection blocks on the ugc deal page". It sits
 * directly under the accounts section (data-tutorial="campaign-accounts") in
 * app/campaigns/[id]/page.tsx; Revenue Tracking no longer renders after the
 * Activity chart.
 *
 * Each section keeps its own heading, its own Edit control and its own
 * editor. There is no merged form: opening or saving one never touches the
 * other two. The page owns every draft and save handler; this file only lays
 * them out, so the no-database harness (/review/harness/deal-revenue-gap)
 * renders the SAME card the page ships.
 */
import { Check, Hash, Video as VideoIcon } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { countHashtags, MAX_HASHTAGS } from "@/lib/hashtags";
import {
  DealSectionEditButton,
  DealSectionHeader,
  RevenueTrackingSection,
  type RevenueTrackingSectionProps,
} from "@/components/campaigns/RevenueTrackingCard";

interface SectionEditProps {
  /** Brand-controlled deal: the value shows, the Edit control does not. */
  readOnly: boolean;
  editing: boolean;
  saving: boolean;
  onStartEditing: () => void;
  onCancel: () => void;
  onSave: () => void;
}

export interface DealHashtagsSectionProps extends SectionEditProps {
  value: string | null;
  draft: string;
  onDraftChange: (next: string) => void;
}

export interface DealPostingTargetSectionProps extends SectionEditProps {
  dailyVideos: number | null;
  draft: number | string;
  onDraftChange: (next: number | string) => void;
}

export interface DealSettingsCardProps {
  revenue: RevenueTrackingSectionProps;
  hashtags: DealHashtagsSectionProps;
  postingTarget: DealPostingTargetSectionProps;
}

/* Cancel / Save are the pay editor's own (components/campaigns/
   PayStructureForm.tsx), so all three editors in the card share one button
   language. */
function SaveButton({ saving, onSave }: { saving: boolean; onSave: () => void }) {
  return (
    <button
      type="button"
      onClick={onSave}
      disabled={saving}
      className="inline-flex items-center gap-1.5 text-xs text-[var(--color-success)] border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50"
    >
      {saving ? (
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
      ) : (
        <Check className="w-3.5 h-3.5" />
      )}
      {saving ? "Saving…" : "Save"}
    </button>
  );
}

function CancelButton({ saving, onCancel }: { saving: boolean; onCancel: () => void }) {
  return (
    <button
      type="button"
      onClick={onCancel}
      disabled={saving}
      className="text-xs text-themed-dim hover:text-themed-muted border border-themed rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50"
    >
      Cancel
    </button>
  );
}

function DealHashtagsSection(p: DealHashtagsSectionProps) {
  const count = countHashtags(p.draft);
  return (
    <section className="h-full min-w-0" data-testid="hashtags-section">
      <DealSectionHeader
        icon={<Hash className="w-4 h-4" />}
        title="Default Hashtags & @mentions"
        action={!p.editing && !p.readOnly && <DealSectionEditButton onClick={p.onStartEditing} />}
      />
      {p.editing ? (
        <div className="mt-3 space-y-2">
          <textarea
            value={p.draft}
            onChange={(e) => {
              const val = e.target.value;
              if (countHashtags(val) <= MAX_HASHTAGS) p.onDraftChange(val);
            }}
            placeholder="#brand #marketing #ugc @yourbrand"
            rows={2}
            className="w-full bg-[var(--surface-hover)] border border-themed focus:border-[var(--color-primary)] rounded-xl px-3 py-2 text-sm text-themed focus:outline-none transition-all resize-none"
          />
          <div className="flex items-center justify-between gap-2">
            <span className={`text-xs ${count >= MAX_HASHTAGS ? "text-[var(--color-warning)]" : "text-themed-dim"}`}>
              {`${count} / ${MAX_HASHTAGS} hashtags · @mentions don't count`}
            </span>
            <div className="flex gap-2">
              <CancelButton saving={p.saving} onCancel={p.onCancel} />
              <SaveButton saving={p.saving} onSave={p.onSave} />
            </div>
          </div>
        </div>
      ) : (
        <p className={`mt-3 text-sm break-words ${p.value ? "text-themed" : "text-themed-dim"}`}>
          {p.value || "No default hashtags or @mentions set"}
        </p>
      )}
    </section>
  );
}

/**
 * Posting Target — the per-day posting-target control. The budget-cap half
 * of the old "Budget & Target" card is gone from every creator-side surface
 * (owner 2026-07-23: "budget cap is for brands"); app/api/campaigns/[id]
 * omits `budgetCap` from every response, and this section never reads it.
 * Read-only on a brand-controlled deal, same as the hashtags.
 */
function DealPostingTargetSection(p: DealPostingTargetSectionProps) {
  const perDay = p.dailyVideos ?? 1;
  return (
    <section className="h-full min-w-0" data-testid="budget-target-card">
      <DealSectionHeader
        icon={<VideoIcon className="w-4 h-4" />}
        title="Posting Target"
        action={!p.editing && !p.readOnly && <DealSectionEditButton onClick={p.onStartEditing} />}
      />
      {p.editing ? (
        <div className="mt-3 space-y-3">
          {/* No visible "Posting target" label: the section heading already
              says it (one home per figure). The input keeps its accessible
              name. */}
          <div className="flex items-center gap-3">
            <input
              id="daily-target-input"
              aria-label="Posting target"
              type="number"
              min={1}
              max={30}
              value={p.draft}
              onChange={(e) => p.onDraftChange(e.target.value === "" ? "" : parseInt(e.target.value) || "")}
              onBlur={() => p.onDraftChange(Math.min(30, Math.max(1, Number(p.draft) || 1)))}
              className="w-20 bg-[var(--surface-hover)] border border-themed focus:border-[var(--color-primary)] rounded-xl px-3 py-2 text-sm text-themed focus:outline-none transition-all [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            />
            <span className="text-xs text-themed-dim">videos per day</span>
          </div>
          <div className="flex gap-2 justify-end">
            <CancelButton saving={p.saving} onCancel={p.onCancel} />
            <SaveButton saving={p.saving} onSave={p.onSave} />
          </div>
        </div>
      ) : (
        <p className="mt-3 text-sm text-themed font-medium">
          {perDay} video{perDay !== 1 ? "s" : ""} per day
        </p>
      )}
    </section>
  );
}

export function DealSettingsCard({ revenue, hashtags, postingTarget }: DealSettingsCardProps) {
  return (
    <Card className="p-5" data-testid="deal-settings-card">
      <RevenueTrackingSection {...revenue} />
      {/* Same two columns as the revenue grid above (gap-x-6), so hashtags
          line up under the pay terms and the posting target under the
          earnings breakdown. Stacked below md. */}
      <div
        className="mt-5 pt-5 border-t border-themed grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-5 items-stretch"
        data-testid="hashtags-daily-target-row"
      >
        <DealHashtagsSection {...hashtags} />
        <DealPostingTargetSection {...postingTarget} />
      </div>
    </Card>
  );
}
