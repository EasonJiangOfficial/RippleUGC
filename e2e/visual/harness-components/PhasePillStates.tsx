"use client";

/**
 * Every phase pill, on every surface it can land on, in both themes.
 *
 * Fidelity level 3 from `e2e/visual/README.md` — real import, no transport to
 * stub at all: `PHASE_PILL_STYLES` is the exact map `PostPlannerTable` renders
 * from, so this CANNOT drift from what ships. The wrapper classes are copied
 * verbatim from the pill's render site (`components/posts/PostPlannerTable.tsx`,
 * the `phasePill.className` span) so the 11px `text-micro` size — the thing
 * that decides which WCAG bar applies — is the real one.
 *
 * ═══ WHY THIS SURFACE EXISTS ═══════════════════════════════════════════════
 * These six pills are otherwise unseeable locally. They render in the
 * authenticated planner, and only for posts that are actually IN each phase,
 * so seeing all six at once would mean seeding six posts in six states in a
 * local database. Three of them had in fact never rendered in production at
 * all (the Tailwind purge bug) precisely because nobody could look at them.
 *
 * The plate mixes into `--surface` and is therefore OPAQUE — row state cannot
 * affect it. `--surface`, `--background`, and `--surface-hover` (a hovered
 * planner row's actual background, and in dark mode a translucent `rgba()`
 * overlay — exactly the kind of base that used to bleed through the old
 * `transparent`-mixed plate) are rendered side by side to make that visible:
 * the pills should look identical across all three.
 */
import { PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import { CREATIVE_PHASES } from "@/lib/planner/creative-phase";

/** Verbatim from the render site, minus the drag/selection state classes. */
const PILL_WRAPPER =
  "inline-flex items-center gap-0.5 px-2 py-0.5 rounded-sm text-micro ring-1 ring-inset ring-transparent";

function PillRow({ base, label }: { readonly base: string; readonly label: string }) {
  return (
    <div
      className="rounded-lg p-4"
      style={{ background: `var(${base})` }}
      data-testid={`phase-pills-on-${base.replace("--", "")}`}
    >
      <p className="mb-3 text-xs text-themed-dim">
        {label} <code>{base}</code>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {CREATIVE_PHASES.map((phase) => (
          <span key={phase} className={`${PILL_WRAPPER} ${PHASE_PILL_STYLES[phase].className}`}>
            {PHASE_PILL_STYLES[phase].label}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * The three surfaces the same pill lands on, stacked so one frame proves they
 * share a typeface and a case (owner, 2026-08-31: "keep the font the same on
 * the post planner statuses"). Wrappers copied verbatim from
 * `PostPlannerTable`'s `PhaseSection` header, `PostPlannerTable`'s row pill,
 * and `StatusPicker`'s menu-option pill.
 */
function ConsistencyRow() {
  const header = "inline-flex items-center px-2 py-0.5 rounded-sm text-micro";
  const row =
    "inline-flex items-center gap-0.5 px-2 py-0.5 rounded-sm text-micro ring-1 ring-inset ring-transparent";
  const menu = "inline-flex items-center px-2 py-0.5 rounded-sm text-micro";
  return (
    <div
      className="rounded-lg p-4"
      style={{ background: "var(--surface)" }}
      data-testid="phase-pills-consistency"
    >
      <p className="mb-3 text-xs text-themed-dim">
        Group header / table row / picker menu — one typeface, one case:
      </p>
      <div className="flex flex-wrap items-center gap-4">
        <span className="inline-flex items-center gap-2">
          <span className={`${header} ${PHASE_PILL_STYLES.EDITING.className}`}>
            {PHASE_PILL_STYLES.EDITING.label}
          </span>
          <span className="text-micro nums text-themed-dim">4 posts</span>
        </span>
        <span className={`${row} ${PHASE_PILL_STYLES.FEEDBACK.className}`}>
          {PHASE_PILL_STYLES.FEEDBACK.label}
        </span>
        <span className={`${menu} ${PHASE_PILL_STYLES.POSTED.className}`}>
          {PHASE_PILL_STYLES.POSTED.label}
        </span>
      </div>
    </div>
  );
}

export function PhasePillStates() {
  return (
    <div className="space-y-4">
      <ConsistencyRow />
      <PillRow base="--surface" label="On a card:" />
      <PillRow base="--background" label="On the page:" />
      <PillRow base="--surface-hover" label="On a hovered row:" />

      {/* Adjacent, to check the pair still reads as two steps of one hue —
          they share `--link` and differ only by tint strength, so a contrast
          fix that flattened them would cost meaning rather than legibility. */}
      <div className="rounded-lg p-4" style={{ background: "var(--surface)" }}>
        <p className="mb-3 text-xs text-themed-dim">
          Filming vs Editing, adjacent (same hue, different tint):
        </p>
        <div className="flex items-center gap-1">
          <span className={`${PILL_WRAPPER} ${PHASE_PILL_STYLES.FILMING.className}`}>
            {PHASE_PILL_STYLES.FILMING.label}
          </span>
          <span className={`${PILL_WRAPPER} ${PHASE_PILL_STYLES.EDITING.className}`}>
            {PHASE_PILL_STYLES.EDITING.label}
          </span>
        </div>
      </div>
    </div>
  );
}
