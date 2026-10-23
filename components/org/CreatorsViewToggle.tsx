"use client";

/**
 * CreatorsViewToggle — the Roster | Tracker segmented control on BOTH creators
 * pages. The two pages rendered byte-identical copies of this markup (same
 * `role="tablist"`, same aria-label, same classes); one component means the
 * option set and the a11y contract cannot drift.
 *
 * The VALUES are the labels: they render through a CSS text-transform, so the
 * DOM text stays the lower-case ids the roster-parity suite reads
 * (`__tests__/components/CreatorsRosterParity.component.test.tsx` asserts the
 * tab text is exactly ["roster", "tracker"]).
 *
 * ⚠️ THE 2026-08-26 CATCH-UP MERGE REGRESSED THIS, AND THIS RESTORES IT.
 * `origin/main` renders the tray — `rounded-lg surface-secondary p-0.5`, cells
 * `rounded-md px-3 py-1.5 capitalize`, active a raised plate with `shadow-sm`.
 * The merge brought the V2.1 draft instead: a `--border-strong` frame, hairline
 * `divide-x`, radius 0, `font-mono text-micro uppercase`, and the active cell
 * filled with saturated Klein. Same drift the owner reported on
 * /campaigns/[id]; production has settled it the same way in three other
 * places (`SegmentedTabs` #1460, `AdminSegmented` #1437, `chart-kit`'s
 * `WindowToggle`).
 *
 * ONE deliberate deviation from production's bytes: the active plate is
 * `bg-[var(--surface)]`, not main's `bg-[var(--surface-card)]`. There is no
 * `--surface-card` VARIABLE in app/globals.css — only a `.surface-card` CLASS
 * — so on production that declaration is invalid and the selected tab has no
 * fill at all. `--surface` is what the other three references name.
 *
 * Caps are gone with the V2.1 look, so this file comes OFF
 * `CONTROL_CAPS_ALLOWLIST` in __tests__/design/typography-hierarchy.test.ts;
 * that list's stale-entry ratchet requires the removal.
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
      // The tray, restored from origin/main. Deliberately NOT built on ui/Tabs
      // — the roster-parity suite pins this control's exact tab TEXT ("roster"
      // / "tracker", lower case, from CREATORS_VIEWS) and its aria-label, and
      // ui/Tabs takes a separate human `label` per item.
      className="inline-flex shrink-0 items-center gap-1 rounded-lg surface-secondary p-0.5"
    >
      {CREATORS_VIEWS.map((v) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={view === v}
          onClick={() => onChange(v)}
          className={`rounded-md px-3 py-1.5 text-control font-medium capitalize transition-colors duration-state ease-state ${
            view === v
              ? "bg-[var(--surface)] text-themed shadow-sm"
              : "text-themed-muted hover:text-themed"
          }`}
        >
          {v}
        </button>
      ))}
    </div>
  );
}
