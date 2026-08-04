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

// V2.1 has ONE accent plus three status hues, so the six qualities can no
// longer each own a colour (the old scale spent green/teal/blue/amber/purple on
// what is really a two-axis fact). The axes are now separated:
//
//   HUE  = how trustworthy the number is — success / accent / warning.
//   FORM = exact vs estimate — a FILLED tint is a real measurement, a
//          1px current-colour OUTLINE (the spec's tag variant) is an estimate.
//
// So "Metered" and "Metered est." stay unmistakably different without a second
// green, and the distinction survives in both themes because it is structural.
// Every text colour here is an opaque status token, AA-measured on --surface.
const TAG_OUTLINE = "border border-current";
const QUALITY_CLASSES: Record<CostDataQuality, string> = {
  metered: "bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)]",
  "metered-estimate": `${TAG_OUTLINE} text-[var(--color-success)]`,
  "derived-retained-data": "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]",
  "snapshot-estimate": `${TAG_OUTLINE} text-[var(--color-warning)]`,
  "allocated-estimate": `${TAG_OUTLINE} text-[var(--color-primary)]`,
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
      className={`inline-flex items-center rounded-sm px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase leading-none ${QUALITY_CLASSES[quality]}`}
      title={QUALITY_TITLE[quality]}
    >
      {QUALITY_LABEL[quality]}
    </span>
  );
}
