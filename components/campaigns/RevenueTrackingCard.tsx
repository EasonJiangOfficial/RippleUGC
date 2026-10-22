"use client";

/**
 * RevenueTrackingSection — the UGC deal page's Revenue Tracking panel.
 *
 * Lifted out of app/campaigns/[id]/page.tsx unchanged in behaviour so the
 * no-database harness (/review/harness/deal-revenue-gap) can render the REAL
 * section and e2e/visual/tools/dealgap.mjs can MEASURE its dead space rather
 * than anyone eyeballing it. The page and the harness render this same file,
 * so a measured number is a number about the shipped layout.
 *
 * It carries no card chrome of its own: since 2026-10-21 it is the top
 * section of DealSettingsCard (with the hashtags and posting target). The
 * `revenue-tracking-card` test id stays on it because the e2e specs and the
 * dealgap tool address the Revenue Tracking block by that name.
 *
 * Layout note (the thing being measured): heights are never equalised here —
 * the standing rule from components/settings/SettingsLayout.tsx — so instead
 * of stretching a short card to match a tall one, the card stops PAIRING
 * blocks that are not the same size. See the comment above the grid.
 */
import type { ComponentProps, ReactNode } from "react";
import { DollarSign, Pencil } from "lucide-react";
import { PayStructureForm } from "@/components/campaigns/PayStructureForm";
import { CampaignIncomeOutlook } from "@/components/creator/CampaignIncomeOutlook";
import { formatCompactCount } from "@/lib/format-views";

function fmt(n: number) {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtViews(n: number) {
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

/**
 * The ONE header every section of DealSettingsCard uses — Revenue Tracking,
 * Default Hashtags & @mentions and Posting Target — so the combined card
 * reads as one designed card, not three components side by side: the same
 * icon plate geometry (tone varies: money keeps its semantic green), the same
 * 15px title, the same bordered Edit control.
 */
export function DealSectionHeader({
  icon,
  money = false,
  title,
  action,
}: {
  icon: ReactNode;
  /** Money keeps the semantic --color-success plate; the rest are neutral. */
  money?: boolean;
  title: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        {/* Semantic success green, taken from --color-success (the token the
            finances page already uses for money gained) — the accent cast
            deliberately has no green, and money is the one identity where
            the SEMANTIC green is the correct colour rather than a decorative
            one. A 12%-tint plate with the token as ink, the same geometry as
            the platform tiles above; blue stays the only ACTION accent, so a
            tinted surface cannot read as pressable. Non-money sections take
            the platform tiles' neutral plate. */}
        <div
          className={`shrink-0 p-2 rounded-md border ${
            money
              ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] border-[color-mix(in_srgb,var(--color-success)_24%,transparent)] text-[var(--color-success)]"
              : "bg-[var(--surface-secondary)] border-themed text-themed-muted"
          }`}
        >
          {icon}
        </div>
        <h2 className="min-w-0 text-[15px] font-medium tracking-[-0.011em] text-themed">{title}</h2>
      </div>
      {action}
    </div>
  );
}

export function DealSectionEditButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="shrink-0 flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed transition-colors border border-themed hover:border-[var(--border-strong)] rounded-lg px-3 py-1.5"
    >
      <Pencil className="w-3.5 h-3.5" />
      Edit
    </button>
  );
}

export interface RevenueTierSummary {
  base: { count: number; subtotal: number };
  tiers: Array<{ tier: { views: number; bonus: number }; count: number; subtotal: number }>;
  cpmTotal: number;
}

export interface RevenueTrackingSectionProps {
  campaignId: string;
  /** Brand-sponsored deals cannot edit the pay structure here. */
  brandControlled: boolean;
  brandLabel: string;
  editingRevenue: boolean;
  onStartEditing: () => void;
  onCancelEditing: () => void;
  savingRevenue: boolean;
  onSubmit: (body: Record<string, unknown>) => void;
  payFormKey: string;
  payFormInitial: ComponentProps<typeof PayStructureForm>["initial"];
  /** How many posted videos the breakdown has to summarise. */
  videoCount: number;
  tierSummary: RevenueTierSummary;
  payPerVideo: number;
  cpmRateVal: number | null;
  cpmViewUnitVal: number;
  retainerPerCycle: number;
}

export function RevenueTrackingSection({
  campaignId,
  brandControlled,
  brandLabel,
  editingRevenue,
  onStartEditing,
  onCancelEditing,
  savingRevenue,
  onSubmit,
  payFormKey,
  payFormInitial,
  videoCount,
  tierSummary,
  payPerVideo,
  cpmRateVal,
  cpmViewUnitVal,
  retainerPerCycle,
}: RevenueTrackingSectionProps) {
  return (
    <section data-testid="revenue-tracking-card">
      <div className="mb-5">
        <DealSectionHeader
          money
          icon={<DollarSign className="w-4 h-4" />}
          title="Revenue Tracking"
          action={
            brandControlled ? (
              <span className="shrink-0 text-[10px] uppercase tracking-wider px-2 py-1 rounded-md border border-themed text-themed-dim">
                Set by {brandLabel}
              </span>
            ) : !editingRevenue ? (
              <DealSectionEditButton onClick={onStartEditing} />
            ) : null
          }
        />
      </div>

      {/* One grid, two shapes. READ-ONLY the pay lane is a short summary, so
          it sits beside the earnings summary and the two columns end within a
          few dozen pixels of each other. EDITING, the same lane becomes a
          775px form; pairing that with a ~230px summary is what left two
          thirds of the right column empty. So while editing the form takes the
          full width and flows its lanes into TWO columns, and the money
          summary drops below it beside the income outlook — two blocks of
          similar height. Heights are never equalised (the standing rule from
          components/settings/SettingsLayout.tsx); the row simply stops pairing
          things that are not the same size. */}
      <div
        className="grid items-start grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-4"
        data-testid="revenue-grid"
      >
        {/* Settings */}
        <div
          className={`space-y-4 ${editingRevenue && !brandControlled ? "md:col-span-2" : ""}`}
          data-testid="revenue-col-form"
        >
          <PayStructureForm
            key={payFormKey}
            initial={payFormInitial}
            saving={savingRevenue}
            readOnly={brandControlled || !editingRevenue}
            onSubmit={onSubmit}
            onCancel={onCancelEditing}
            laneColumns={editingRevenue && !brandControlled}
          />
        </div>

        {/* Money summary */}
        <div className="space-y-4" data-testid="revenue-col-summary">
          {/* Earnings breakdown — grouped by tier */}
          <div
            className="bg-[var(--surface-secondary)] border border-themed rounded-xl p-4 space-y-3"
            data-testid="earnings-breakdown"
          >
            <h3 className="text-xs text-themed-dim uppercase tracking-wider mb-3">Earnings breakdown</h3>

            {videoCount === 0 ? (
              <p className="text-sm text-themed-dim">No posted videos yet</p>
            ) : (
              <div className="space-y-2">
                {/* Base pay tier */}
                {tierSummary.base.count > 0 && (
                  <div className="flex justify-between items-center text-sm">
                    <div className="flex items-center gap-2 text-themed-muted">
                      <span className="text-xs px-2 py-0.5 rounded-md surface-secondary border border-themed font-medium">Base</span>
                      <span>{tierSummary.base.count} video{tierSummary.base.count !== 1 ? "s" : ""} × ${fmt(payPerVideo)}</span>
                    </div>
                    <span className="text-themed font-medium">${fmt(tierSummary.base.subtotal)}</span>
                  </div>
                )}
                {/* View bonus tiers */}
                {tierSummary.tiers.map((t) => (
                  t.count > 0 && (
                    <div key={t.tier.views} className="flex justify-between items-center text-sm">
                      <div className="flex items-center gap-2 text-themed-muted">
                        <span className="text-xs px-1.5 py-0.5 rounded-sm bg-[var(--surface-hover)] border border-themed text-themed-muted font-medium tabular-nums">{fmtViews(t.tier.views)}+</span>
                        <span>{t.count} video{t.count !== 1 ? "s" : ""} × ${fmt(t.tier.bonus)}</span>
                      </div>
                      <span className="text-themed font-medium tabular-nums">${fmt(t.subtotal)}</span>
                    </div>
                  )
                ))}
                {/* CPM earnings — its own line so rows still sum to the total */}
                {tierSummary.cpmTotal > 0 && (
                  <div className="flex justify-between items-center text-sm">
                    <div className="flex items-center gap-2 text-themed-muted">
                      <span className="text-xs px-1.5 py-0.5 rounded-sm bg-[var(--surface-hover)] border border-themed text-themed-muted font-medium">CPM</span>
                      <span>
                        {cpmRateVal !== null && cpmRateVal > 0
                          ? `$${fmt(cpmRateVal)} / ${fmtViews(cpmViewUnitVal)} views`
                          : "tiered rate"}
                      </span>
                    </div>
                    <span className="text-themed font-medium tabular-nums">${fmt(tierSummary.cpmTotal)}</span>
                  </div>
                )}
              </div>
            )}

            {/* ⛔ NO "Total Earned" ROW (review UI-8, 2026-10-22; owner
                2026-10-20: "dont have ui repeating same info multiple
                times"). It was the same `grandTotal` the Earnings tile shows
                on "All time", so the page printed one figure twice. The rows
                above still sum to that tile's lifetime figure. */}

            {/* Retainer — its OWN line, deliberately OUTSIDE the video pay above.
                The engine pays this every pay cycle, and this page cannot know
                how many cycles have run, so it is stated as a RATE ("per pay
                cycle") rather than an accrued amount. See retainerPerCycle. */}
            {retainerPerCycle > 0 && (
              <div className="flex justify-between items-start gap-2 text-sm">
                <div className="flex items-center gap-2 text-themed-muted min-w-0">
                  <span className="text-xs px-2 py-0.5 rounded-md bg-[var(--surface-hover)] border border-[var(--glass-border)] text-[var(--text-body)] font-medium shrink-0">
                    Retainer
                  </span>
                  <span className="text-xs text-themed-dim">
                    on top of the videos above
                  </span>
                </div>
                <span className="text-[var(--text-body)] font-medium whitespace-nowrap">
                  +${fmt(retainerPerCycle)}
                  <span className="text-themed-dim font-normal"> / cycle</span>
                </span>
              </div>
            )}
          </div>

        </div>

        {/* Display-only Current / Projected — same lib math as the finances
            page, scoped to this deal (never feeds payouts). While editing it
            is the earnings summary's row partner; in the read-only shape the
            summary is already the taller of the two columns, so giving it more
            content would just open the same hole under the FORM instead — it
            stays a full-width band below the grid. */}
        {editingRevenue && !brandControlled && (
          <CampaignIncomeOutlook campaignId={campaignId} className="mt-0" />
        )}
      </div>

      {(!editingRevenue || brandControlled) && (
        <CampaignIncomeOutlook campaignId={campaignId} />
      )}
    </section>
  );
}
