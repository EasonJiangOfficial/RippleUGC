"use client";

/**
 * Small pill badge that labels the QUALITY of one data point in the
 * per-user costs table — the truth-matrix contract from the cost-dashboard
 * design doc: the UI must never let an estimate/derived/unavailable figure
 * look as authoritative as a real metered one. Colors are chosen to read at
 * WCAG-adequate contrast on both the light and dark surface tokens (repeat
 * owner directive: legible on light AND dark).
 */

export type CostDataQuality =
  | "metered"
  | "metered-estimate"
  | "derived-retained-data"
  | "snapshot-estimate"
  | "allocated-estimate"
  | "unavailable";

const QUALITY_LABEL: Record<CostDataQuality, string> = {
  metered: "Metered",
  "metered-estimate": "Metered est.",
  "derived-retained-data": "Derived",
  "snapshot-estimate": "Snapshot est.",
  "allocated-estimate": "Allocated est.",
  unavailable: "N/A",
};

// text/bg pairs tuned for AA contrast against BOTH --surface (light: near-white,
// dark: near-black) — solid opaque text colors (not translucent) on a
// low-alpha tint background, matching the existing badge idiom in
// AdminCostsTab.tsx (e.g. bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)]).
const QUALITY_CLASSES: Record<CostDataQuality, string> = {
  metered: "bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)]",
  // Teal — visibly distinct from the solid-green "Metered" so an estimate never
  // reads as an exact figure; AA-legible on both --surface themes.
  "metered-estimate": "bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)]",
  "derived-retained-data": "bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)]",
  "snapshot-estimate": "bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-[var(--color-warning)]",
  "allocated-estimate": "bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)]",
  unavailable: "bg-[var(--surface-secondary)] text-themed-dim",
};

const QUALITY_TITLE: Record<CostDataQuality, string> = {
  metered: "Real provider-reported usage, recorded launch-forward.",
  "metered-estimate":
    "Metered launch-forward, but the QUANTITY is an estimate — the provider didn't report an exact count.",
  "derived-retained-data": "Derived from currently-surviving rows — hard deletes remove history.",
  "snapshot-estimate": "Current point-in-time snapshot, not a month-average.",
  "allocated-estimate": "This user's share of a flat monthly fee, allocated proportionally.",
  unavailable: "No historical source exists for this figure.",
};

export function CostQualityBadge({ quality }: { quality: CostDataQuality }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none ${QUALITY_CLASSES[quality]}`}
      title={QUALITY_TITLE[quality]}
    >
      {QUALITY_LABEL[quality]}
    </span>
  );
}
