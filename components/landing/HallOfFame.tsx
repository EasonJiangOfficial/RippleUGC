"use client";

/**
 * THE HALL OF FAME — white ground, the particle field of Ripple's creators
 * on the start side, the maker's note on the end side.
 *
 * Owner, 2026-09-03: *"After the feature section I want a section that's
 * completely white and on the right there is a heading that says, 'Made for
 * UGC creators by a UGC creator,' with a paragraph. Just put whatever lorem
 * ipsum in the paragraph right now. I'll fill it in later. On the left side
 * there should be a particle field..."*
 *
 * Normal flow, not pinned: the feature cards end in flow and this follows.
 *
 * ── EXACT HALVES, FULL BLEED (owner, 2026-09-04) ─────────────────────────
 * *"For the pixel field section I need half of the viewport to be the pixel
 * field, half to be the container for text, and there should be no padding or
 * margin when it comes to the pixel field, it should cover the entire width
 * and height of that left half of the screen."*
 *
 * So at `md` and up this section is the two-column grid ITSELF — there is no
 * `.landing-container` on it, and there must never be one: a container would
 * cap the section at `--landing-max` and inset it by the gutter, which is
 * exactly the "padding" the owner is pointing at. Column 1 is the field: one
 * `1fr` of a `grid-cols-2` on a full-bleed section, i.e. 50vw, stretched to
 * the section's own `min-h-[100svh]`, with NO padding, margin, max-width or
 * rounded inset of its own, and the canvas absolutely filling it edge to edge
 * and top to bottom. Column 2 is the copy, inset by the page's normal inline
 * padding so its type sits on the same rhythm as the rest of the page's end
 * column, and vertically centred on the field.
 *
 * Below `md` there is no grid: the field is full width and about 70svh tall,
 * and the copy follows it.
 *
 * ⚠️ THE PORTRAIT IS FITTED TO THE COLUMN'S HEIGHT, NOT TO BOTH AXES. The
 * cards are 941×1672 (aspect 0.5628) and a half-viewport column is wider than
 * that in proportion, so filling the column's WIDTH too would crop 379px of a
 * 900px column at 1440 — the top of the creator's head. The canvas covers the
 * half; the ink inside it fills the height and centres. `HallOfFameField`'s
 * `resize()` owns that fit.
 *
 * Nothing sits under the canvas (owner, 2026-09-04: *"there shouldn't be an
 * empty pixel grid on the section"*): without WebGL2 the start side is plain
 * white and the copy stands alone.
 */

import dynamic from "next/dynamic";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

const HallOfFameField = dynamic(() => import("./HallOfFameField"), { ssr: false });

/** The ground. A constant, not `bg-white`: the palette guard bans raw Tailwind colour classes. */
const PAPER = "#FFFFFF";

export default function HallOfFame() {
  const t = useEditorT("landing");
  return (
    <section
      data-hall-of-fame=""
      aria-labelledby="hall-of-fame-heading"
      className="relative w-full text-[var(--landing-ink)] md:grid md:min-h-[100vh] md:supports-[height:1svh]:min-h-[100svh] md:grid-cols-2"
      style={{ background: PAPER }}
    >
      {/* ── The field: the whole start half, edge to edge ─────────────
          ⛔ NO padding, margin, max-width or rounding here, ever. This box is
          the grid's first `1fr` and nothing may inset it. */}
      <div
        data-hall-of-fame-field-col=""
        className="relative h-[70vh] supports-[height:1svh]:h-[70svh] w-full md:h-auto md:supports-[height:1svh]:h-auto md:min-h-[100vh] md:supports-[height:1svh]:min-h-[100svh]"
      >
        <div
          data-hall-of-fame-tag=""
          className="pointer-events-none absolute top-[var(--landing-gutter)] start-[var(--landing-gutter)] z-10 max-w-[calc(100%_-_var(--landing-gutter)_*_2)] rounded-full border border-[color-mix(in_srgb,var(--landing-blue)_22%,transparent)] px-3 py-2 text-center text-[11px] font-semibold uppercase leading-tight tracking-[0.14em] text-[var(--landing-blue)] shadow-sm backdrop-blur-md"
          style={{
            background:
              "color-mix(in srgb, #FFFFFF 90%, transparent)",
          }}
        >
          {t("hallOfFame.fieldTag")}
        </div>
        <div className="absolute inset-0">
          <HallOfFameField label={t("hallOfFame.fieldLabel")} />
        </div>
      </div>

      {/* ── The note: the end half, centred on the field ─────────────── */}
      <div
        data-hall-of-fame-copy=""
        className="flex items-center px-[var(--landing-gutter)] py-16 md:py-24 md:ps-[max(3rem,var(--landing-gutter))] md:pe-[var(--landing-edge)]"
      >
        <div className="max-w-[34rem]">
          <h2
            id="hall-of-fame-heading"
            /* Owner, 2026-09-04: *"it should be Built for ugc creators by a ugc
               creator"*. The longer first line is sized so the heading is still
               TWO lines in the ~534px copy column at 1440 — "Built for UGC
               creators" over "by a UGC creator" — measured, not eyeballed: at the
               old 63px it wrapped to three with the script word alone on the last. */
            className="text-[clamp(2rem,3.4vw,3.1rem)] font-extrabold leading-[1.02] tracking-[-0.03em]"
          >
            {t("hallOfFame.h1")}{" "}
            <span className="whitespace-nowrap">
              {t("hallOfFame.h2")}{" "}
              <span className="font-script font-normal tracking-normal text-[var(--landing-blue)]">
                {t("hallOfFame.accent")}
              </span>
            </span>
          </h2>
          {/* Two paragraphs, the owner's own words (2026-09-04: "Replace the
              lorem ipsum with this"). The catalogue value carries a blank
              line between them; one <p> per paragraph. */}
          {t("hallOfFame.body")
            .split("\n\n")
            .map((para, i) => (
              <p
                key={i}
                className="mt-6 max-w-[30rem] text-[1.0625rem] leading-relaxed text-[var(--landing-ink-muted)]"
              >
                {para}
              </p>
            ))}
        </div>
      </div>
    </section>
  );
}
