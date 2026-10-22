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
import type { ReactNode } from "react";
import { Check, Hash, Pencil, Video as VideoIcon } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { countHashtags, MAX_HASHTAGS } from "@/lib/hashtags";
import {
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

const SAVE_BUTTON =
  "flex items-center gap-1 text-xs text-[var(--link)] hover:text-[var(--color-primary)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)] rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50";

function SectionHeader({
  icon,
  title,
  showEdit,
  onEdit,
}: {
  icon: ReactNode;
  title: string;
  showEdit: boolean;
  onEdit: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2">
        {icon}
        <h3 className="min-w-0 text-sm font-medium text-themed-muted">{title}</h3>
      </div>
      {showEdit && (
        <button
          onClick={onEdit}
          className="shrink-0 text-xs text-themed-dim hover:text-themed-muted transition-colors flex items-center gap-1"
        >
          <Pencil className="w-3 h-3" />
          Edit
        </button>
      )}
    </div>
  );
}

function SaveButton({ saving, onSave }: { saving: boolean; onSave: () => void }) {
  return (
    <button onClick={onSave} disabled={saving} className={SAVE_BUTTON}>
      {saving ? (
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
      ) : (
        <Check className="w-3 h-3" />
      )}
      Save
    </button>
  );
}

function CancelButton({ onCancel }: { onCancel: () => void }) {
  return (
    <button
      onClick={onCancel}
      className="text-xs text-themed-dim hover:text-themed-muted px-2 py-1 transition-colors"
    >
      Cancel
    </button>
  );
}

function DealHashtagsSection(p: DealHashtagsSectionProps) {
  const count = countHashtags(p.draft);
  return (
    <section className="h-full min-w-0" data-testid="hashtags-section">
      <SectionHeader
        icon={<Hash className="w-4 h-4 shrink-0 text-themed-dim" />}
        title="Default Hashtags & @mentions"
        showEdit={!p.editing && !p.readOnly}
        onEdit={p.onStartEditing}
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
              <CancelButton onCancel={p.onCancel} />
              <SaveButton saving={p.saving} onSave={p.onSave} />
            </div>
          </div>
        </div>
      ) : (
        <p className="mt-1 text-sm text-themed-dim break-words">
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
      <SectionHeader
        icon={<VideoIcon className="w-4 h-4 shrink-0 text-themed-dim" />}
        title="Posting Target"
        showEdit={!p.editing && !p.readOnly}
        onEdit={p.onStartEditing}
      />
      {p.editing ? (
        <div className="mt-3 space-y-3">
          <div>
            <label htmlFor="daily-target-input" className="text-xs text-themed-dim">
              Posting target
            </label>
            <div className="mt-1 flex items-center gap-3">
              <input
                id="daily-target-input"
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
          </div>
          <div className="flex gap-2 justify-end">
            <CancelButton onCancel={p.onCancel} />
            <SaveButton saving={p.saving} onSave={p.onSave} />
          </div>
        </div>
      ) : (
        <div className="mt-1 flex items-baseline justify-between gap-2">
          <span className="text-xs text-themed-dim">Posting target</span>
          <span className="text-sm text-themed font-medium">
            {perDay} video{perDay !== 1 ? "s" : ""} per day
          </span>
        </div>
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
