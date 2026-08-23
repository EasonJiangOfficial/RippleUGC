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

/**
 * RIPPLE x LINEAR redesign: this badge used five hues (green, teal, blue,
 * amber, purple) for five labels, which spent the semantic green on "this
 * number is exact" and the ACTION blue on "this number is derived". The
 * contract the cost-dashboard doc actually asks for is a TRUST ladder, not a
 * category legend, and there are three rungs on it:
 *
 *   exact      the provider metered it        neutral - this is the norm
 *   estimated  a quantity or a share is a guess   --color-warning
 *   none       no historical source exists       faint neutral
 *
 * The four estimate labels stay individually readable because the LABEL says
 * which kind it is ("Metered est.", "Derived", "Snapshot est.", "Allocated
 * est."); the colour only has to carry how much to trust the figure. Every
 * value is a token, so both themes flip together.
 */
const QUALITY_CLASSES: Record<CostDataQuality, string> = {
  metered: "bg-[var(--surface-hover)] text-themed",
  "metered-estimate": "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]",
  "derived-retained-data": "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]",
  "snapshot-estimate": "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]",
  "allocated-estimate": "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]",
  unavailable: "bg-[var(--surface-hover)] text-themed-dim",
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
      className={`text-micro inline-flex items-center rounded-sm px-1.5 py-0.5 leading-none ${QUALITY_CLASSES[quality]}`}
      title={QUALITY_TITLE[quality]}
    >
      {QUALITY_LABEL[quality]}
    </span>
  );
}
