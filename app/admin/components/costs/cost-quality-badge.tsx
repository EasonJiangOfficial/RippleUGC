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
  // Revenue-side qualities on the SAME trust ladder: a known amount reads
  // neutral, a guessed one reads warning. "Legacy" is a cohort default but a
  // KNOWN figure, so it stays neutral — only "List est." is a guess.
  "billed-exact": "bg-[var(--surface-hover)] text-themed",
  "list-price": "bg-[var(--surface-hover)] text-themed",
  "legacy-price": "bg-[var(--surface-hover)] text-themed",
  "list-price-estimate": "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]",
  unavailable: "bg-[var(--surface-hover)] text-themed-dim",
};

const QUALITY_TITLE: Record<CostDataQuality, string> = {
  metered: "Real provider-reported usage, recorded launch-forward.",
  "metered-estimate":
    "Metered launch-forward, but the QUANTITY is an estimate: the provider didn't report an exact count.",
  "derived-retained-data": "Derived from currently-surviving rows. Hard deletes remove history.",
  "snapshot-estimate": "Current point-in-time snapshot, not a month-average.",
  "allocated-estimate": "This user's share of a flat monthly fee, allocated proportionally.",
  "billed-exact": "The real amount Stripe bills this subscription, recorded from its price.",
  "list-price": "On a CURRENT list price, so the tier price is the billed amount.",
  "legacy-price":
    "LEGACY PLAN: this subscription predates the V2 pricing that is not live yet, so it is priced at the owner-set legacy plan price, not at the V2 list price. A known figure, not a guess; the exact per-row amount arrives when the Stripe backfill records it.",
  "list-price-estimate":
    "ESTIMATE: this subscription is NOT on a current list price (grandfathered or not yet synced). Shown at the tier's CURRENT list price, which is a guess; the real amount is only in Stripe. Margin is off by the same difference.",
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
