"use client";

/**
 * CreatorsViewToggle — the Roster | Tracker segmented control on BOTH creators
 * pages. The two pages rendered byte-identical copies of this markup (same
 * `role="tablist"`, same aria-label, same classes); one component means the
 * option set and the a11y contract cannot drift.
 *
 * The VALUES are the labels: they render through `uppercase`, so the DOM text
 * stays the lower-case ids the roster-parity suite reads
 * (`__tests__/components/CreatorsRosterParity.component.test.tsx` asserts the
 * tab text is exactly ["roster", "tracker"]). The old `capitalize` did the
 * same job in the old language; micro-caps mono is the V2.1 one.
 */
export type CreatorsView = "roster" | "tracker";

/** The option set, in render order. Exported so tests can pin it. */
export const CREATORS_VIEWS: readonly CreatorsView[] = ["roster", "tracker"];

export function CreatorsViewToggle({
  view,
  onChange,
}: {
  view: CreatorsView;
  onChange: (view: CreatorsView) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Creators view"
      // V2.1 segmented control (the same grammar `components/ui/Tabs`
      // `variant="segmented"` renders): a load-bearing `--border-strong`
      // frame, hairline dividers, radius 0, micro mono caps, no raised plate
      // and no shadow. It is deliberately NOT built on ui/Tabs — the
      // roster-parity suite pins this control's exact tab TEXT ("roster" /
      // "tracker", lower case, from CREATORS_VIEWS) and its aria-label, and
      // ui/Tabs takes a separate human `label` per item.
      className="inline-flex shrink-0 divide-x divide-[var(--border-strong)] border border-[var(--border-strong)]"
    >
      {CREATORS_VIEWS.map((v) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={view === v}
          onClick={() => onChange(v)}
          className={`px-3.5 py-1.5 font-mono text-micro uppercase transition-colors duration-state ease-state ${
            view === v
              ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)]"
              : "text-themed-muted hover:text-themed"
          }`}
        >
          {v}
        </button>
      ))}
    </div>
  );
}
