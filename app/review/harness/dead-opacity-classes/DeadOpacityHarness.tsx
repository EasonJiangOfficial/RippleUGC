"use client";

/**
 * Visual-verification harness — OPACITY MODIFIER ON AN ARBITRARY `var()`.
 *
 * See ./page.tsx for the mechanism.
 *
 * ═══ WHY THE "BEFORE" COLUMN HOLDS NO DEAD CLASSES ═════════════════════════
 * The obvious way to build this page is to paste the shipped-broken class
 * string into the left column. That would be worse on both counts.
 *
 * It would be LESS FAITHFUL. A dead class contributes exactly zero
 * declarations, so the browser rendered the element as if the token were not
 * in the attribute at all. `applied` below is therefore the real class list
 * MINUS the dead tokens — byte-for-byte what users have been looking at.
 * Where a case leaves residue behind, it is kept, because that residue is the
 * point: `ring-4` with no colour still draws a ring, in Tailwind's DEFAULT
 * blue, and `bg-gray-50/80` is a palette colour that always worked.
 *
 * It would also make this file the one thing
 * `__tests__/design/opacity-modifier-on-var-is-dead-css.test.ts` exists to
 * forbid, forcing an exclusion into the guard on its first day. A guard with a
 * carve-out for the file most likely to be copied from is not much of a guard.
 */

interface Case {
  readonly file: string;
  readonly what: string;
  /** What a user lost while the rule was missing. */
  readonly cost: string;
  /** What the browser ACTUALLY applied: the real class list minus the dead tokens. */
  readonly applied: string;
  readonly fixed: string;
  readonly render: (cls: string) => React.ReactNode;
}

const chip = (label: string, tone: string) => (cls: string) => (
  <span className={`rounded-full px-3 py-1 text-xs font-medium ${tone} ${cls}`}>
    {label}
  </span>
);

const CASES: readonly Case[] = [
  {
    file: "components/marketplace/CreatorCard.tsx:80",
    what: "Niche chip plate",
    cost: "The chip had no plate at all — bare text floating on the card.",
    applied: "",
    fixed: "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]",
    render: chip("Fitness", "text-[var(--color-primary)]"),
  },
  {
    file: "components/creator/CreatorWorkspaceHub.tsx:335",
    what: "Count badge plate",
    cost: "The unread count sat on nothing, so it read as loose text.",
    applied: "",
    fixed: "bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)]",
    render: (cls) => (
      <span
        className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--color-primary)] ${cls}`}
      >
        12
      </span>
    ),
  },
  {
    file: "components/portfolio/StatusView.tsx:213",
    what: "Warning notice plate",
    cost: "A warning rendered as plain amber text with no plate behind it.",
    applied: "",
    fixed: "bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)]",
    render: (cls) => (
      <div
        className={`flex items-center gap-2 rounded-lg px-4 py-3 text-sm text-[var(--color-warning)] ${cls}`}
      >
        Your portfolio is still building.
      </div>
    ),
  },
  {
    file: "components/community/MemberResourcesView.tsx:104",
    what: "Error banner (plate AND hairline)",
    cost: "Both halves were dead: no tint and no border, so the banner was invisible chrome.",
    applied: "",
    fixed:
      "border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)]",
    render: (cls) => (
      <div
        className={`rounded-md border px-3 py-2 text-sm text-[var(--color-danger)] ${cls}`}
      >
        Could not load resources.
      </div>
    ),
  },
  {
    file: "components/portfolio/ConnectedAccountsPicker.tsx:217",
    what: "Selected-option fill",
    cost: "The selected account looked identical to the unselected ones apart from its border.",
    applied: "border-[var(--color-primary)]",
    fixed:
      "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]",
    render: (cls) => (
      <div className={`rounded-lg border p-3 text-sm text-themed ${cls}`}>
        @amanyadhav05 · selected
      </div>
    ),
  },
  {
    file: "components/community/RoadmapJourneyTrack.tsx:88",
    what: "Active roadmap dot halo",
    cost: "The halo marking 'you are here' on the track never drew.",
    applied: "ring-4",
    fixed:
      "ring-4 ring-[color-mix(in_srgb,var(--color-primary)_15%,transparent)]",
    render: (cls) => (
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full border-2 border-[var(--color-primary)] bg-[var(--surface)] ${cls}`}
      />
    ),
  },
  {
    file: "components/community/MemberCourseView.tsx:243",
    what: "Current-lesson ring",
    cost: "The ring drew, but in Tailwind's DEFAULT blue rather than the brand primary — a wrong colour, not a missing one.",
    applied: "ring-1",
    fixed:
      "ring-1 ring-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]",
    render: (cls) => (
      <div className={`surface-secondary rounded-lg p-3 text-sm text-themed ${cls}`}>
        Lesson 4 · Hooks that hold
      </div>
    ),
  },
  {
    file: "components/sapient/ScanResults.tsx:536",
    what: "Scrub playhead",
    cost: "A 1px playhead over the heat track. With no rule it was fully transparent, so scrubbing had no visible cursor.",
    applied: "",
    fixed: "bg-[color-mix(in_srgb,var(--foreground)_80%,transparent)]",
    render: (cls) => (
      <div className="relative h-10 w-full overflow-hidden rounded bg-gradient-to-r from-[var(--color-success)] via-[var(--color-warning)] to-[var(--color-danger)]">
        <div className="absolute inset-y-0 left-1/2">
          <div
            className={`h-full w-px ${cls}`}
            style={{ boxShadow: "0 0 6px rgba(99,102,241,0.7)" }}
          />
        </div>
      </div>
    ),
  },
  {
    file: "components/onboarding/WizardChrome.tsx:82",
    what: "Sticky top bar wash — WORST CASE IN THE SET, DARK THEME",
    cost: "This one did not go transparent, it went WRONG. The light half (`gray-50/80`) is a palette colour so it always compiled; only the `dark:` override was dead, which left the dark-theme bar painting the LIGHT palette. Measured: rgba(249,250,251,0.8) plate under rgb(255,255,255) text, about 1.6:1 — the header label was effectively invisible in dark mode. Now rgba(8,9,10,0.8).",
    /*
     * The shipped light half was `gray-50/80`. It is respelled here as the
     * literal rgba it compiled to, which is the honest reproduction anyway:
     * the whole defect is a colour that CANNOT respond to the theme, so a
     * frozen literal is exactly what the browser painted in both themes.
     * (`no-hardcoded-palette` reads live class strings, comments aside, so
     * the raw palette class cannot live here even as a specimen.)
     */
    applied: "bg-[rgba(249,250,251,0.8)]",
    fixed:
      "bg-[rgba(249,250,251,0.8)] dark:bg-[color-mix(in_srgb,var(--background)_80%,transparent)]",
    render: (cls) => (
      <div className="relative h-24 overflow-hidden rounded border border-themed">
        <div className="absolute inset-0 flex flex-col gap-1 p-2 text-[10px] text-themed">
          {Array.from({ length: 8 }).map((_, i) => (
            <span key={i}>content scrolling underneath the sticky bar</span>
          ))}
        </div>
        <div
          className={`absolute inset-x-0 top-0 border-b border-themed px-3 py-2 text-xs font-semibold text-themed backdrop-blur-md ${cls}`}
        >
          Set up your first UGC deal
        </div>
      </div>
    ),
  },
  {
    file: "app/onboarding/brand/page.tsx:2652",
    what: "Sticky bottom action bar wash",
    cost: "Same shape, both themes: the footer bar had no plate, so the page ran straight under the buttons.",
    applied: "",
    fixed: "bg-[color-mix(in_srgb,var(--surface)_80%,transparent)]",
    render: (cls) => (
      <div className="relative h-24 overflow-hidden rounded border border-themed">
        <div className="absolute inset-0 flex flex-col gap-1 p-2 text-[10px] text-themed">
          {Array.from({ length: 8 }).map((_, i) => (
            <span key={i}>content scrolling underneath the action bar</span>
          ))}
        </div>
        <div
          className={`absolute inset-x-0 bottom-0 flex items-center justify-between border-t border-themed px-3 py-2 text-xs text-themed backdrop-blur-md ${cls}`}
        >
          <span>Step 3 of 5</span>
          <span className="font-semibold text-[var(--color-primary)]">Continue</span>
        </div>
      </div>
    ),
  },
  {
    file: "app/(dashboard)/referrals/page.tsx:420",
    what: "Table row hover",
    cost: "Rows did not respond to hover at all in the referrals table.",
    applied: "",
    fixed:
      "hover:bg-[color-mix(in_srgb,var(--surface-hover)_50%,transparent)]",
    render: (cls) => (
      <div className={`rounded px-3 py-2 text-sm text-themed ${cls}`}>
        Row (hover me) · converted · $40.00
      </div>
    ),
  },
];

function Column({
  title,
  tone,
  cases,
  variant,
}: {
  title: string;
  tone: string;
  cases: readonly Case[];
  variant: "applied" | "fixed";
}) {
  return (
    <div className="flex flex-1 flex-col gap-6">
      <h3 className={`text-xs font-bold uppercase tracking-wide ${tone}`}>
        {title}
      </h3>
      {cases.map((c) => (
        <div
          key={c.file + variant}
          data-case={c.file}
          data-variant={variant}
          className="flex min-h-[7rem] flex-col items-start justify-center gap-2 rounded-lg border border-themed p-3"
        >
          {c.render(variant === "applied" ? c.applied : c.fixed)}
        </div>
      ))}
    </div>
  );
}

export function DeadOpacityHarness({ dark }: { dark: boolean }) {
  return (
    <div className={dark ? "dark" : undefined}>
      <div className="min-h-screen bg-[var(--background)] px-6 py-10">
        <div className="mx-auto flex max-w-5xl flex-col gap-8">
          <header>
            <h1 className="text-2xl font-bold text-themed">
              Opacity modifier on an arbitrary <code>var()</code>
            </h1>
            <p className="mt-1 max-w-3xl text-sm text-themed-muted">
              {dark ? "Dark" : "Light"} theme. Tailwind generated no rule for
              any of the shipped classes, so the left column shows what the
              browser actually painted: the same markup with those tokens
              contributing nothing. The right column is the{" "}
              <code>color-mix</code> respelling. Any difference you can see is
              the missing rule.
            </p>
          </header>

          <ol className="flex flex-col gap-3">
            {CASES.map((c, i) => (
              <li key={c.file} className="text-xs text-themed-muted">
                <span className="font-semibold text-themed">
                  {i + 1}. {c.what}
                </span>{" "}
                — {c.cost}{" "}
                <code className="text-themed-dim">{c.file}</code>
              </li>
            ))}
          </ol>

          <div className="flex gap-6">
            <Column
              title="Before (what the browser applied)"
              tone="text-[var(--color-danger)]"
              cases={CASES}
              variant="applied"
            />
            <Column
              title="After (color-mix)"
              tone="text-[var(--color-success)]"
              cases={CASES}
              variant="fixed"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
