"use client";

/**
 * CreatorsViewToggle — the Roster | Tracker segmented control on BOTH creators
 * pages. The two pages rendered byte-identical copies of this markup (same
 * `role="tablist"`, same aria-label, same classes); one component means the
 * option set and the a11y contract cannot drift.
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
      className="inline-flex shrink-0 rounded-lg surface-secondary p-0.5 text-xs font-medium"
    >
      {CREATORS_VIEWS.map((v) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={view === v}
          onClick={() => onChange(v)}
          className={`rounded-md px-3 py-1.5 capitalize transition-colors ${
            view === v
              ? "bg-[var(--surface-card)] text-themed shadow-sm"
              : "text-themed-muted hover:text-themed"
          }`}
        >
          {v}
        </button>
      ))}
    </div>
  );
}
