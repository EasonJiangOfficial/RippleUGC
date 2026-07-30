"use client";

/**
 * Visual harness for the REAL `components/org/OrgResourcePicker.tsx` (#1166) —
 * imported, not copied. Props-in / callback-out, so nothing needs stubbing:
 * each case below is a live, interactive instance holding its own selection.
 *
 * Wrapped in `surface-card` panels because that is how both call sites render
 * it (inside a lesson row / step row card), so the contrast being judged here
 * is the contrast it actually ships with.
 */
import { useState } from "react";
import { OrgResourcePicker } from "@/components/org/OrgResourcePicker";
import { PICKER_CATALOG, type CatalogItem } from "@/e2e/visual/fixtures/org-resources";

function Case({
  label,
  catalog,
  initial,
  disabled,
}: {
  label: string;
  catalog: CatalogItem[];
  initial: string[];
  disabled?: boolean;
}) {
  const [ids, setIds] = useState<string[]>(initial);
  return (
    <section className="space-y-2" data-testid={`picker-case-${label.replace(/\W+/g, "-").toLowerCase()}`}>
      <h2 className="text-xs uppercase tracking-wider text-themed-dim">{label}</h2>
      <div className="rounded-2xl surface-card p-4">
        <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-themed-dim">
          Library resources
        </p>
        <OrgResourcePicker
          resources={catalog as never}
          selectedIds={ids}
          onChange={setIds}
          disabled={disabled}
        />
      </div>
    </section>
  );
}

export function OrgResourcePickerStates() {
  return (
    <div className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-lg font-semibold text-themed">
        Harness: OrgResourcePicker — empty library, nothing selected, some
        selected, long title, disabled, all-selected
      </h1>
      <Case label="Empty library" catalog={[]} initial={[]} />
      <Case label="Nothing selected yet" catalog={PICKER_CATALOG} initial={[]} />
      <Case
        label="Three selected (incl. every kind)"
        catalog={PICKER_CATALOG}
        initial={["r-img", "r-vid", "r-link"]}
      />
      <Case label="Long title selected (214 chars)" catalog={PICKER_CATALOG} initial={["r-long"]} />
      <Case
        label="Every item selected (dropdown exhausted)"
        catalog={PICKER_CATALOG}
        initial={PICKER_CATALOG.map((r) => r.id)}
      />
      <Case
        label="Disabled (save in flight)"
        catalog={PICKER_CATALOG}
        initial={["r-pdf"]}
        disabled
      />
    </div>
  );
}
