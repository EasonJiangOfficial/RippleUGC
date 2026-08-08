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
  // ─── REVENUE-side qualities (MRR cell) ──────────────────────────────────
  // The three above describe COST inputs. These describe how well we know what
  // a subscriber PAYS, which is a different question with the same failure
  // mode: a figure we guessed must not look like one we measured.
  //   billed-exact        — recorded from what Stripe actually bills.
  //   list-price          — the sub is on a CURRENT list price id.
  //   legacy-price        — a PRE-V2 subscriber, at the owner-set legacy plan
  //                         price. KNOWN, not guessed: until V2 pricing goes
  //                         live, every paying Pro/Max account in production is
  //                         on the legacy plan. It is still a COHORT default
  //                         rather than a per-row measurement, which is why it
  //                         is its own label and not "Billed".
  //   list-price-estimate — UNKNOWN. No recorded amount, a missing/RETIRED
  //                         price id, and NOT in the legacy cohort, so the
  //                         tier's CURRENT list price is a guess.
  | "billed-exact"
  | "list-price"
  | "legacy-price"
  | "list-price-estimate"
  | "unavailable";

const QUALITY_LABEL: Record<CostDataQuality, string> = {
  metered: "Metered",
  "metered-estimate": "Metered est.",
  "derived-retained-data": "Derived",
  "snapshot-estimate": "Snapshot est.",
  "allocated-estimate": "Allocated est.",
  "billed-exact": "Billed",
  "list-price": "List price",
  "legacy-price": "Legacy",
  "list-price-estimate": "List est.",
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
  // Same two axes as above: FILLED = a KNOWN amount, OUTLINE = an estimate.
  // "List est." is the only revenue quality that is a guess, so it is the only
  // OUTLINED one. "Legacy" shares its warning HUE (both say "this is not a
  // per-row measurement") but is FILLED, because the legacy plan price is a
  // known figure — that difference in FORM is the whole point.
  "billed-exact": "bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)]",
  "list-price": "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]",
  // FILLED, because the legacy price is KNOWN — it must not read as an
  // estimate. WARNING hue, because it is a cohort default that a Stripe
  // backfill should eventually replace with a per-row billed amount.
  "legacy-price": "bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-[var(--color-warning)]",
  "list-price-estimate": `${TAG_OUTLINE} text-[var(--color-warning)]`,
  unavailable: "bg-[var(--surface-secondary)] text-themed-dim",
};

const QUALITY_TITLE: Record<CostDataQuality, string> = {
  metered: "Real provider-reported usage, recorded launch-forward.",
  "metered-estimate":
    "Metered launch-forward, but the QUANTITY is an estimate — the provider didn't report an exact count.",
  "derived-retained-data": "Derived from currently-surviving rows — hard deletes remove history.",
  "snapshot-estimate": "Current point-in-time snapshot, not a month-average.",
  "allocated-estimate": "This user's share of a flat monthly fee, allocated proportionally.",
  "billed-exact": "The real amount Stripe bills this subscription, recorded from its price.",
  "list-price": "On a CURRENT list price, so the tier price is the billed amount.",
  "legacy-price":
    "LEGACY PLAN — this subscription predates the V2 pricing that is not live yet, so it is priced at the owner-set legacy plan price, not at the V2 list price. A known figure, not a guess; the exact per-row amount arrives when the Stripe backfill records it.",
  "list-price-estimate":
    "ESTIMATE — this subscription is NOT on a current list price (grandfathered or not yet synced). Shown at the tier's CURRENT list price, which is a guess; the real amount is only in Stripe. Margin is off by the same difference.",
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
