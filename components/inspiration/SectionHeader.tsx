"use client";

import type { LucideIcon } from "lucide-react";

/**
 * Accent identity for an Inspiration section — drives the icon chip.
 *
 * HISTORY. A "palette consolidation" round collapsed every decorative
 * identity onto the brand blue, and then onto `--surface-hover`, so all four
 * /inspiration sections rendered a byte-identical 5%-black square. That was
 * correct under the Linear-only spec, where blue was the ONLY chromatic
 * accent.
 *
 * docs/design/NOTION-LAYER.md conflict 2 reverses it: colour variety belongs
 * in SURFACES, and "section panels" are named as a permitted job. Blue stays
 * the only ACTION accent. A section label is not an action — it is the
 * textbook non-action job the amendment carves out — so the four declared
 * identities are now four members of the accent cast again.
 *
 * WHY FOUR HUES ON ONE VIEW. The amendment allows a rotating cast for "a
 * deliberate rotating grid of feature panels". /inspiration is four stacked
 * browse sections over ~7,600px of scroll; at most two chips are ever in the
 * viewport together, so the cast reads as wayfinding, not confetti. The four
 * are picked by MEASUREMENT, not by eye. Every 4-subset of the seven-hue
 * cast was scored on its worst pair in the a*b* plane, both themes, and the
 * red family (coral, vermillion) was excluded first — a red chip beside real
 * status colour reads as an error however firmly rule 4 says it must not.
 *
 * Of the no-red subsets only ONE clears 20, the separation floor this repo
 * already uses for "still reads as a distinct colour":
 *
 *     saffron + sky + midnight + mocha    21.2   <- chosen
 *     marigold + sky + midnight + mocha   19.0   fails: Night marigold/mocha
 *     anything pairing marigold+saffron    4.5   they are neighbours
 *
 * Marigold was the first pick for "Trending now" and lost it on the numbers:
 * dark marigold #8d5f00 and dark mocha #8c3e00 are 19.0 apart, which is two
 * near-identical amber squares on the near-black substrate. Saffron sits
 * 21.2 from mocha and takes the slot. 22.5 is the hard ceiling for ANY
 * 4-subset — Day sky/midnight — so 21.2 is close to the best available.
 *
 * `__tests__/design/inspiration-section-accents.test.ts` pins this.
 */
export type SectionAccent = "blue" | "amber" | "red" | "orange" | "violet";

/**
 * Declared identity -> accent-cast token. EXPORTED because
 * `__tests__/design/inspiration-section-accents.test.ts` guards it: it
 * checks that the four decorative identities stay DISTINCT and that every
 * token named here is really defined in both theme blocks of globals.css.
 * That is the guard the previous collapse had no equivalent of.
 *
 * `ink` is the measured companion token for the icon drawn on the solid
 * fill (NOTION-LAYER.md accent rule 3 — verify, do not eyeball). `red` has
 * none: it is SEMANTIC danger, not a cast member, so it keeps its tinted
 * form and draws the icon in the danger colour itself.
 */
export const SECTION_ACCENT: Record<
  SectionAccent,
  { fill: string; ink?: string }
> = {
  orange: { fill: "--accent-saffron", ink: "--accent-saffron-ink" },
  blue: { fill: "--accent-sky", ink: "--accent-sky-ink" },
  amber: { fill: "--accent-mocha", ink: "--accent-mocha-ink" },
  violet: { fill: "--accent-midnight", ink: "--accent-midnight-ink" },
  red: { fill: "--color-danger" },
};

interface SectionHeaderProps {
  /**
   * Short uppercase eyebrow label, e.g. "Managed".
   *
   * OPTIONAL, and omitted by every section on the /inspiration page itself
   * (owner, 2026-08: "make the inspiration section more simple, remove the
   * subtext and mini text above the title", repeated for Trending now,
   * Tracked competitors, Popular creators and Trending formats). The prop
   * survives because <AllCreatorsSection> still passes one — that hub is an
   * ADMIN surface rendered from AdminInspirationTab and deliberately kept off
   * /inspiration (see creators-hub-consolidation.test.ts), so the owner's
   * screenshots never covered it and its label was not his to lose.
   */
  eyebrow?: string;
  /** Section title. An <em> inside renders as plain text (see the h2). */
  title: React.ReactNode;
  /**
   * One-line supporting copy.
   *
   * OPTIONAL, and omitted by all four sections on the /inspiration page
   * (owner, 2026-08-31, one screenshot per section: *"remove this subtext"*,
   * *"same with this"* — Trending now, Tracked competitors, Popular creators
   * and Trending formats). The prop survives because <AllCreatorsSection>
   * still passes one: that hub is an ADMIN surface rendered from
   * AdminInspirationTab and deliberately kept off /inspiration, so the
   * owner's screenshots never covered it.
   *
   * ⛔ Nothing is orphaned by leaving it out: every one of those four
   * sections renders a grid, a skeleton, an <ErrorRetry> or an <EmptyState>
   * with its own title and copy directly under this header in every state,
   * so the heading never stands over blank space.
   */
  description?: string;
  icon: LucideIcon;
  accent: SectionAccent;
  /** Optional content rendered on the right (counts, refresh, etc.). */
  meta?: React.ReactNode;
}

/**
 * Unified section header for the Inspiration page. Gives every section a
 * distinct identity via an accent-filled icon chip while keeping the
 * title/description rhythm consistent. With no `eyebrow` the title is the
 * first line of the block.
 *
 * The chip is painted with inline `style`, not Tailwind arbitrary values:
 * Tailwind 3.4 silently compiles `bg-[var(--x)]/NN` to nothing, which is one
 * of the ways this chip went invisible before. A CSS variable applied
 * directly cannot fail that way.
 *
 * The eyebrow stays on the neutral text ladder. The cast is for SURFACES —
 * an 11px uppercase label painted marigold would not clear contrast on
 * paper, and rule 1 keeps accents off type.
 */
export function SectionHeader({
  eyebrow,
  title,
  description,
  icon: Icon,
  accent,
  meta,
}: SectionHeaderProps) {
  const a = SECTION_ACCENT[accent];
  // Solid fill + its measured ink companion for the cast; the semantic
  // `red` slot has no ink token, so it keeps the 14% tint it always had.
  const chipStyle = a.ink
    ? { backgroundColor: `var(${a.fill})`, color: `var(${a.ink})` }
    : {
        backgroundColor: `color-mix(in srgb, var(${a.fill}) 14%, transparent)`,
        color: `var(${a.fill})`,
      };
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex items-start gap-3 min-w-0">
        <span
          className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-themed"
          style={chipStyle}
        >
          <Icon className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0 space-y-1">
          {eyebrow && (
            <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: `var(${a.fill})` }}
                aria-hidden
              />
              {eyebrow}
            </p>
          )}
          <h2 className="text-lg font-medium leading-tight tracking-[-0.012em] text-themed [&_em]:not-italic [&_em]:font-normal">
            {title}
          </h2>
          {description && (
            <p className="text-sm leading-relaxed text-themed-muted max-w-xl">
              {description}
            </p>
          )}
        </div>
      </div>
      {meta && <div className="shrink-0">{meta}</div>}
    </div>
  );
}
