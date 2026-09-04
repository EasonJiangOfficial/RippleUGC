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
 * Owner, 2026-09-04: *"Make the image size literally the entire left-hand
 * side of the screen"* — so at `md` and up the field IS the start half of
 * the viewport: a 50vw column as tall as the section (at least one screen),
 * with the portrait fitted inside it at the cards' 941×1672 aspect, centred,
 * using the full height; the copy takes the end half. Below `md` the field is
 * full width and about 70svh tall, and the copy follows. Nothing sits under
 * the canvas (owner, 2026-09-04: *"there shouldn't be an empty pixel grid on
 * the section"*): without WebGL2 the start side is plain white and the copy
 * stands alone.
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
      className="relative w-full text-[var(--landing-ink)] md:grid md:min-h-[100svh] md:grid-cols-2"
      style={{ background: PAPER }}
    >
      {/* ── The field: the whole start half ──────────────────────────── */}
      <div className="relative h-[70svh] w-full md:h-auto md:min-h-[100svh]">
        <div className="absolute inset-0">
          <HallOfFameField label={t("hallOfFame.fieldLabel")} />
        </div>
      </div>

      {/* ── The note: the end half, centred on the field ─────────────── */}
      <div className="flex items-center px-[var(--landing-gutter)] py-16 md:py-24 md:ps-[max(3rem,var(--landing-gutter))] md:pe-[var(--landing-edge)]">
        <div className="max-w-[34rem]">
          <h2
            id="hall-of-fame-heading"
            className="text-[clamp(2.25rem,4.4vw,4rem)] font-extrabold leading-[1.02] tracking-[-0.03em]"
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
