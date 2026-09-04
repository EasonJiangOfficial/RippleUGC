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
 * The field is a fixed-aspect box (the cards' 941×1672 frame), capped so it
 * never towers over the copy; below `md` it stacks above the copy at full
 * width. Under the canvas sits a faint Klein-blue dot grid — that is the
 * whole picture when WebGL2 is missing, and the ground the points fade in on.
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
      className="relative w-full py-20 text-[var(--landing-ink)] md:py-28"
      style={{ background: PAPER }}
    >
      <div className="landing-container">
        <div className="grid min-h-[72svh] grid-cols-1 items-center gap-12 md:grid-cols-2 md:gap-16">
          {/* ── The field ────────────────────────────────────────────── */}
          <div className="flex justify-center md:justify-start">
            <div
              className="relative w-full max-w-[min(86vw,360px)] md:max-w-[min(44vw,520px)]"
              style={{
                aspectRatio: "941 / 1672",
                maxHeight: "min(78svh, 760px)",
                // Faint dot grid: the no-WebGL2 picture and the fade-in ground.
                backgroundImage:
                  "radial-gradient(circle, color-mix(in srgb, var(--landing-blue) 22%, transparent) 1px, transparent 1.2px)",
                backgroundSize: "14px 14px",
                backgroundPosition: "center",
              }}
            >
              <div className="absolute inset-0">
                <HallOfFameField label={t("hallOfFame.fieldLabel")} />
              </div>
            </div>
          </div>

          {/* ── The note ─────────────────────────────────────────────── */}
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
            <p className="mt-6 max-w-[30rem] text-[1.0625rem] leading-relaxed text-[var(--landing-ink-muted)]">
              {t("hallOfFame.body")}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
