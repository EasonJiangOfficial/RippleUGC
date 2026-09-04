"use client";

/**
 * FEATURE CARDS — the section that lands on the white the checkerboard leaves.
 *
 * Owner, 2026-09-03, verbatim and in this order:
 *   · *"then after the white settles I want cards like this to load in and
 *     settle like waves — in the cards it should be the other features of
 *     ripple not mentioned, the minor features like ripple agent, google drive
 *     uploader, a post planner, finance and metric tracking, it's on ramp
 *     https://ramp.com/ — I like the visual style of the animations and imagery
 *     going on in these cards copy it, take screenshots of ripple or generate
 *     these and match the style, the cards for mine though should have glass
 *     morphism"*
 *   · *"above the cards on the left should say 'Optimize Everything UGC'"*
 *
 * ═══ WHAT WAS COPIED FROM RAMP, AND WHAT WAS NOT ═══════════════════════════
 * Captured at 1440 from ramp.com on 2026-09-03. Four things carry:
 *
 *   1. THE HEADLINE BREAKS IN TWO TONES. "Cards & Expenses" in near-black,
 *      "that handle themselves" in mid-grey, on two lines, top-left of the
 *      card. It is the whole reason their cards read as editorial rather than
 *      as a feature grid, and it costs one extra span.
 *   2. THE MINIATURE IS CROPPED. Every vignette is drawn larger than the well
 *      that holds it and clipped at the bottom and the right. A contained
 *      diagram reads as an icon; a cropped one reads as a window onto a real
 *      screen. This is the single highest-leverage detail on the whole card.
 *   3. THE AFFORDANCE IS A CORNER CHIP. A small square arrow chip top-right,
 *      not a text link at the bottom — so the eye's path is headline → picture
 *      and the chip is only found when it is wanted.
 *   4. THE PALETTE IS ALMOST ABSENT. Their card grounds are a warm off-white
 *      with near-black and one grey; the only colour in the whole section
 *      comes from the product UI inside the miniature. Ours does the same,
 *      with the app's own hues doing the colouring.
 *
 * ⛔ WHAT WAS NOT COPIED: their warm grey card ground. The owner asked for
 * GLASS, and glass is not a texture you can paint on — it is a relationship
 * between a plate and what is behind it. Ramp's cards sit on white and are
 * therefore opaque by necessity; ours needed something to refract, which is
 * what the blue wash below is for. Copying their flat ground and calling it
 * glassmorphism would have produced the commonest failure of the style: a
 * `backdrop-filter` over a flat white ground, which is indistinguishable from
 * no filter at all.
 *
 * ═══ SO THE WASH IS LOAD-BEARING, NOT DECORATION ═══════════════════════════
 * Three very soft radial fields in International Klein Blue (`--landing-blue`,
 * the section-3 ground, so the section is still visibly part of this page)
 * sit UNDER the grid at single-digit alpha. The section still reads white —
 * the checkerboard hands over a flat white frame and the eye must not see a
 * seam — but there is now a gradient for the plate to bend. Remove the wash
 * and the glass disappears; that is the test of whether it is doing anything.
 *
 * ⚠️ `backdrop-filter` IS NOT UNIVERSALLY SUPPORTED AND THE FALLBACK IS NOT
 * "NOTHING". Where it is missing the plate would be a 46–72% white gradient
 * over a pale wash, i.e. a washed-out card with grey text on it. `@supports`
 * raises the plate to near-opaque in that case, so the card is always a
 * legible surface first and a glass one second.
 *
 * ⚠️ THE CORNER IS `rounded-card` (12px) AND RAMP'S IS ABOUT 24px. That gap is
 * the one place the repo's own rules cap the resemblance, and it is a
 * deliberate loss, not an oversight: `__tests__/radius-vocabulary-guard.test.ts`
 * allows exactly four radii, the owner asked for that vocabulary himself
 * (*"the corner radiuses across the UI are kind of inconsistent. Is that on
 * purpose?"*), and the guard's own instruction for a value that genuinely
 * needs to exist is to add a TOKEN — which this unit may not do, because
 * `app/globals.css` belongs to another unit this round. A softer corner is a
 * one-line token addition (`--radius-hero: 1.5rem`) plus a `tailwind.config.ts`
 * name; it is NOT an arbitrary value in this file.
 *
 * ═══ TYPE: ONE SANS, TWO ACCENT FACES ═════════════════════════════════════
 * Owner ruling, 2026-09-03, mid-build: *"ONE sans only — Inter (the site
 * font), for headings and body; no Helvetica, no Anton, no other sans.
 * Contrast comes from two accent faces: PP Editorial New (`font-display`, the
 * serif — italic accent words inside a heading, like the hero's '10x'; never
 * body) and PP Mondwest (`font-pixel`, the pixel serif — small
 * eyebrows/labels/tags, e.g. a card's category label above its title,
 * sparingly). Mono (`font-mono`) is for technical readouts only, never
 * marketing copy."*
 *
 * As applied here, exhaustively, so a reviewer can check it in one pass:
 *   · section heading   Inter 800, ONE italic Editorial New word ("Everything")
 *   · card eyebrow      PP Mondwest, uppercase, tracked
 *   · card title/tail   Inter 600
 *   · card blurb        Inter 400
 *   · vignettes         Inter throughout — they are pictures of PRODUCT
 *                       screens, and the product is set in Inter. Setting a
 *                       simulated stat label in the pixel serif would make the
 *                       miniature stop depicting the real app, which is the
 *                       one job it has.
 * ⛔ NO `font-mono` ANYWHERE IN THE SECTION. The harness HUD uses it, and that
 * is correct — a slider readout IS a technical readout. Nothing a visitor
 * sees does.
 *
 * ═══ THE ENTRANCE ═══════════════════════════════════════════════════════════
 * *"load in and settle like waves"*. Delay is a function of (row + column), so
 * the arrival travels on a diagonal rather than sweeping row by row; the
 * choreography is `feature-cards-data.ts` and is tested there, because a
 * `whileInView` spring is unobservable from jsdom. `once: true` — a section
 * that re-animates every time it re-enters the viewport turns a nice arrival
 * into a tic on the second scroll past.
 *
 * ⚠️ THE COLUMN COUNT IS MEASURED, NOT ASSUMED. The wave needs to know the
 * grid's width to compute a diagonal, and CSS knows it while JS does not, so
 * `matchMedia` mirrors the two Tailwind breakpoints the grid uses. Get this
 * wrong and the delays describe a diagonal of a grid that is not on screen —
 * which looks exactly like a random stagger.
 *
 * ⚠️ REDUCED MOTION IS THE SETTLED FRAME, NOT A FADE. Every card renders at
 * its final transform with no transition, and each vignette is handed
 * `reduced` so it holds its own last frame too. A reduced-motion visitor sees
 * the finished picture, which is the point of the setting.
 *
 * ⚠️ SSR: `useReducedMotion` is `null` on the server and the real answer on
 * the client's first render, so reading it directly would hydrate a different
 * tree than it rendered. Gated behind a mounted flag, exactly as
 * `HeroRivers.tsx` does and for the same measured reason.
 *
 * ⛔ THE COPY IS NOT IN THE CATALOGUE YET, AND THAT IS RECORDED, NOT HIDDEN.
 * `lib/i18n/en/landing.ts` is owned by another unit this round, so every
 * string here is annotated `i18n-exempt` with the key it is destined for, and
 * the full key/value list went to the owner with this build. When the
 * catalogue gains `featureCards.*` this file swaps the literals for `t(...)`
 * and the annotations come out together. Nothing else about the component
 * changes.
 */

import { motion, useReducedMotion } from "framer-motion";
import { useEffect, useState } from "react";

import {
  BENTO_COLUMNS,
  FEATURE_CARDS,
  HEADING_LEAD_S,
  WAVE_RISE_PX,
  WAVE_SCALE_FROM,
  WAVE_SPRING,
  bentoDelay,
  bentoPhase,
  cardPhase,
  entranceDelay,
  vignetteScale,
  wellHeight,
  type VignetteKind,
} from "./feature-cards-data";
import AgentVignette from "./feature-vignettes/AgentVignette";
import DriveVignette from "./feature-vignettes/DriveVignette";
import EarningsVignette from "./feature-vignettes/EarningsVignette";
import InspirationVignette from "./feature-vignettes/InspirationVignette";
import PlannerVignette from "./feature-vignettes/PlannerVignette";
import PortfolioVignette from "./feature-vignettes/PortfolioVignette";

const VIGNETTES: Record<
  VignetteKind,
  (props: { reduced: boolean }) => React.ReactElement
> = {
  agent: AgentVignette,
  drive: DriveVignette,
  planner: PlannerVignette,
  earnings: EarningsVignette,
  inspiration: InspirationVignette,
  portfolio: PortfolioVignette,
};

/**
 * The grid's live column count.
 *
 * Mirrors the `md:` (768px) and `lg:` (1024px) breakpoints on the grid below.
 * Returns 12 at `lg` — the BENTO, where a "column" is 1/12 of the width and
 * cards name their own cells — and 2 or 1 on the flowed grids below it.
 * ⚠️ IF THE GRID'S BREAKPOINTS CHANGE, THIS CHANGES WITH THEM — they are the
 * same fact written twice, once for CSS and once for the wave, and there is no
 * way to have CSS tell JS its own column count without measuring the DOM every
 * frame.
 */
function useColumns(): number {
  const [columns, setColumns] = useState(BENTO_COLUMNS);

  useEffect(() => {
    const md = window.matchMedia("(min-width: 768px)");
    const lg = window.matchMedia("(min-width: 1024px)");
    const read = () =>
      setColumns(lg.matches ? BENTO_COLUMNS : md.matches ? 2 : 1);
    read();
    md.addEventListener("change", read);
    lg.addEventListener("change", read);
    return () => {
      md.removeEventListener("change", read);
      lg.removeEventListener("change", read);
    };
  }, []);

  return columns;
}

export default function FeatureCards({
  /**
   * Harness only. A number pins every card to that point of the wave so a
   * frame can be captured by URL; `undefined` is the real, scroll-triggered
   * section. See `app/review/harness/feature-cards`.
   */
  progressOverride,
}: {
  progressOverride?: number;
} = {}) {
  const prefersReduced = useReducedMotion() ?? false;
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const reduced = mounted && prefersReduced;

  const columns = useColumns();
  const pinned = typeof progressOverride === "number";
  const total = FEATURE_CARDS.length;

  return (
    <section
      className="relative isolate w-full overflow-hidden"
      style={{ background: "#FFFFFF" }}
      aria-labelledby="feature-cards-heading"
    >
      {/* ═══ THE WASH ══════════════════════════════════════════════════════
          What the glass refracts. Single-digit alpha: the section still reads
          as the white the checkerboard handed over, and the plates have
          something to bend. `blur` on the layer itself (not just on the cards)
          keeps the fields from showing an edge on a wide viewport. */}
      {/* ⚠️ THE ONE RULE THAT CANNOT BE AN INLINE STYLE. `@supports` has no
          inline form, and this section may NOT edit `app/globals.css` (owned
          by another unit this round), so the no-`backdrop-filter` fallback
          ships as a scoped rule next to the thing it rescues. Without it, a
          browser with no backdrop filter renders a 46–72% white plate over a
          tinted wash: body text at roughly 3:1, which is a contrast failure,
          not a degraded effect. */}
      <style>{`
        @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
          .fc-glass {
            background: linear-gradient(160deg, #ffffff, #fbfbfd) !important;
            border-color: rgba(9, 9, 11, 0.08) !important;
          }
        }
        /* Below lg every card is one flowed cell and one height. */
        .fc-well { min-height: 188px; }
        @media (min-width: 640px) { .fc-well { min-height: 212px; } }
        /* ⚠️ THE BENTO PLACEMENT CANNOT BE TAILWIND CLASSES. Tailwind emits
           only the class names it can SEE in the source, and these come from
           data — \`lg:col-start-9\` never appears as a literal anywhere, so it
           would never be generated and every card would silently auto-place.
           Custom properties set inline carry the numbers; this rule spends
           them, and only above the breakpoint, which an inline style could
           not do on its own. */
        @media (min-width: 1024px) {
          .fc-cell {
            grid-column: var(--fc-col) / span var(--fc-cs);
            grid-row: var(--fc-row) / span var(--fc-rs);
          }
          .fc-well { min-height: var(--fc-wh); }
          /* Magnify the miniature in the big cells — see \`vignetteScale\`.
             The box is laid out at 1/scale so that after the transform it
             still covers the well exactly; \`top left\` origin keeps the crop
             anchored where the eye enters the picture. */
          .fc-vig {
            transform: scale(var(--fc-vs));
            transform-origin: top left;
            width: calc(100% / var(--fc-vs));
            height: calc(100% / var(--fc-vs));
          }
        }
      `}</style>

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10"
        style={{
          background: [
            "radial-gradient(58% 46% at 14% 6%, rgba(0, 47, 167, 0.10), transparent 70%)",
            "radial-gradient(46% 40% at 88% 30%, rgba(10, 102, 237, 0.09), transparent 72%)",
            "radial-gradient(70% 50% at 50% 104%, rgba(0, 47, 167, 0.07), transparent 74%)",
          ].join(", "),
          filter: "blur(6px)",
        }}
      />

      <div className="mx-auto w-full max-w-[1400px] px-5 py-20 sm:px-8 md:py-28 lg:px-12">
        {/* ═══ THE HEADING, TOP LEFT ════════════════════════════════════ */}
        <motion.header
          className="mb-10 md:mb-14"
          initial={
            reduced || pinned ? false : { opacity: 0, y: WAVE_RISE_PX * 0.5 }
          }
          {...(reduced || pinned
            ? { animate: { opacity: 1, y: 0 } }
            : {
                whileInView: { opacity: 1, y: 0 },
                viewport: { once: true, amount: 0.4 },
              })}
          transition={
            reduced || pinned
              ? { duration: 0 }
              : { ...WAVE_SPRING, delay: HEADING_LEAD_S * 0.25 }
          }
        >
          {/* ⚠️ ONE LINE, AND THE SIZE IS WHAT ENFORCES IT. Owner, 2026-09-03:
              *"why did you put ugc on a separate line, also remove the
              subtext"*. It was not a deliberate break — the header was capped
              at `max-w-[42rem]` and 72px type simply did not fit, so "UGC"
              wrapped. Two changes, and BOTH are needed: the width cap is gone,
              and the type is a `clamp()` again rather than the fixed 72px
              `.text-display`, because a fixed size cannot be "as large as fits
              on one line" across every viewport.

              ⛔ SO THIS IS THE ONE PLACE THE DISPLAY ROLES DO NOT FIT, and the
              trade is recorded rather than hidden: `.text-display` carries the
              sanctioned 700 weight, and a `clamp()` cannot, because
              `tailwind.config.ts` caps the `font-` scale at 590. The weight is
              therefore set as an inline literal — the same 700 those classes
              use, at a size that is never below their 40px floor (the clamp
              minimum is 2rem = 32px only under ~470px, where the heading is
              allowed to wrap anyway).

              `text-wrap: balance` is deliberately NOT used: it would let the
              browser re-break the line, which is the thing being prevented. */}
          <h2
            id="feature-cards-heading"
            className="whitespace-nowrap text-[clamp(2rem,5.55vw,4.6rem)] leading-[1.04] tracking-[-0.032em] max-[900px]:whitespace-normal"
            style={{ color: "#08090a", fontWeight: 700 }}
          >
            {/* ⚠️ ONE ITALIC SERIF WORD, AND IT IS "EVERYTHING". Owner ruling:
                *"Optimize Everything UGC in Inter heavy with at most one
                italic Editorial New word if it earns it"*. It earns it here
                because "Everything" carries the claim — the section's job is
                "there is more of this product than the sections above showed
                you" — and the hero already sets the precedent with its italic
                "10x". "Optimize" and "UGC" stay Inter: a serif verb reads
                decorative, and an initialism in italic serif reads as a
                citation.

                Split on the accent word rather than into three keys, copied
                from `HeroRivers.tsx` and for its reason: three keys would force
                every translator to preserve an English word ORDER, and a locale
                that renders the claim differently would have nowhere to put the
                accent. Split this way, a locale with no such word renders flat
                and nothing breaks. */}
            {/* i18n-exempt: pending catalogue key landing.featureCards.heading */}
            {"Optimize Everything UGC".split(/(Everything)/).map((chunk, i) =>
              chunk === "Everything" ? (
                <span key={i} className="font-display font-normal italic">
                  {chunk}
                </span>
              ) : (
                <span key={i}>{chunk}</span>
              ),
            )}
          </h2>
          {/* ⛔ THE SUB-LINE IS GONE, NOT HIDDEN. Owner: *"also remove the
              subtext"*. It read "The rest of Ripple: the small tools that do
              the work you were doing by hand." The cards say that themselves,
              six times over, with a screenshot each. */}
        </motion.header>

        {/* ═══ THE BENTO ════════════════════════════════════════════════
            Owner, 2026-09-03: *"why are the feature cards the same size, if
            you look on ramp theyre not the same size"*. Twelve columns at
            `lg`, every card naming its own cell (`feature-cards-data.ts`);
            2-up at `md` and 1-up below, where the cards simply flow in source
            order and the array is ordered hero-first. */}
        <ul className="grid list-none grid-cols-1 gap-4 p-0 md:grid-cols-2 md:gap-5 lg:grid-cols-12">
          {FEATURE_CARDS.map((card, i) => {
            const Vignette = VIGNETTES[card.vignette];
            // At `lg` the wave reads the card's real cell; below it, the
            // flowed grid's index is the position, which is what
            // `cardPhase` was written for.
            const phase = pinned
              ? columns === BENTO_COLUMNS
                ? bentoPhase(progressOverride, card.span, FEATURE_CARDS)
                : cardPhase(progressOverride, i, columns, total)
              : null;
            const delay =
              columns === BENTO_COLUMNS
                ? bentoDelay(card.span)
                : entranceDelay(i, columns);

            return (
              <motion.li
                key={card.id}
                className="fc-cell min-w-0"
                style={
                  {
                    "--fc-col": card.span.col,
                    "--fc-cs": card.span.colSpan,
                    "--fc-row": card.span.row,
                    "--fc-rs": card.span.rowSpan,
                    "--fc-wh": `${wellHeight(card.span)}px`,
                    "--fc-vs": vignetteScale(card.span),
                    willChange: "transform, opacity",
                  } as React.CSSProperties
                }
                initial={
                  reduced || pinned
                    ? false
                    : {
                        opacity: 0,
                        y: WAVE_RISE_PX,
                        scale: WAVE_SCALE_FROM,
                      }
                }
                {...(phase
                  ? { animate: phase }
                  : reduced
                    ? { animate: { opacity: 1, y: 0, scale: 1 } }
                    : {
                        whileInView: { opacity: 1, y: 0, scale: 1 },
                        viewport: { once: true, amount: 0.15 },
                      })}
                transition={
                  reduced || pinned
                    ? { duration: 0 }
                    : { ...WAVE_SPRING, delay }
                }
              >
                <article
                  data-testid={`feature-card-${card.id}`}
                  className="fc-glass group relative flex h-full flex-col overflow-hidden rounded-card p-6 sm:p-7"
                  style={{
                    // The glass plate. `saturate` is what stops a frosted
                    // white plate over a pale wash from going grey.
                    backdropFilter: "blur(22px) saturate(165%)",
                    WebkitBackdropFilter: "blur(22px) saturate(165%)",
                    background:
                      "linear-gradient(160deg, rgba(255,255,255,0.72), rgba(255,255,255,0.46))",
                    border: "1px solid rgba(255,255,255,0.75)",
                    boxShadow: [
                      // the inner highlight along the top edge
                      "inset 0 1px 0 rgba(255,255,255,0.95)",
                      // a hairline so the plate has an edge on a white ground
                      "0 0 0 1px rgba(0, 47, 167, 0.06)",
                      // the lift
                      "0 24px 48px -28px rgba(0, 47, 167, 0.28)",
                    ].join(", "),
                  }}
                >
                  {/* ── The eyebrow ───────────────────────────────
                      ⚠️ THIS WAS PP MONDWEST AND IS NOW INTER, and the reason
                      is a measurement, not a taste change. The pixel face DID
                      load (verified: the element computed to `pixelSerif`) —
                      but at 11px its pixel grid is smaller than a pixel, so
                      the thing that makes it a pixel font is invisible and it
                      reads as an arbitrary serif. Owner ruling, 2026-09-03:
                      the pixel face is used only at >=16px where the pixels
                      read as pixels; small eyebrows and kickers are Inter,
                      uppercase, 11px, tracked.

                      It still earns its place: six cards whose headlines all
                      open with a product noun are hard to scan, and a
                      one-word category above each gives the eye a rung before
                      the name. */}
                  <span
                    className="mb-3 block font-sans text-[11px] font-semibold uppercase leading-none tracking-[0.14em]"
                    style={{ color: "#6a6866" }}
                  >
                    {/* i18n-exempt: pending catalogue key landing.{card.i18nKey}.eyebrow */}
                    {card.eyebrow}
                  </span>

                  {/* ── Headline, two tones, top-left ──────────────── */}
                  <h3 className="max-w-[16ch] pe-12 text-[clamp(1.25rem,1.7vw,1.6rem)] font-semibold leading-[1.15] tracking-[-0.02em]">
                    {/* i18n-exempt: pending catalogue key landing.{card.i18nKey}.title */}
                    <span style={{ color: "#08090a" }}>{card.title}</span>{" "}
                    {/* i18n-exempt: pending catalogue key landing.{card.i18nKey}.titleTail */}
                    <span style={{ color: "#8b8985" }}>{card.titleTail}</span>
                  </h3>

                  <p
                    className="mt-3 max-w-[34ch] text-[0.875rem] leading-relaxed"
                    style={{ color: "#6a6866" }}
                  >
                    {/* i18n-exempt: pending catalogue key landing.{card.i18nKey}.blurb */}
                    {card.blurb}
                  </p>

                  {/* ── The corner chip ────────────────────────────── */}
                  <span
                    aria-hidden="true"
                    className="absolute end-5 top-5 flex h-8 w-8 items-center justify-center rounded-control transition-transform duration-200 ease-out group-hover:-translate-y-0.5"
                    style={{
                      background: "rgba(255,255,255,0.9)",
                      border: "1px solid rgba(9, 9, 11, 0.08)",
                      boxShadow: "0 2px 8px -4px rgba(9, 9, 11, 0.2)",
                    }}
                  >
                    <svg viewBox="0 0 14 14" className="h-3.5 w-3.5">
                      <path
                        d="M4 10 10 4M10 4H5M10 4v5"
                        fill="none"
                        stroke="#08090a"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>

                  {/* ── The miniature. Ramp's crop: the well is taller than
                        it shows and the vignette overflows its bottom. ─── */}
                  {/* ⛔ NO `flex-1` HERE, AND THAT IS A BUG THIS SHIPPED WITH
                      ONCE. `flex-1` is `flex: 1 1 0%`, and a `0%` basis inside
                      a column flex box whose own height is content-driven
                      resolves to ZERO — so the well collapsed, the vignette
                      was clipped to nothing, and every card rendered as
                      heading + blurb with a blank space under it. It looked
                      like the vignettes had failed to mount. `mt-auto` pushes
                      the well to the bottom without touching its basis. */}
                  {/* `mt-auto` pins the wells to the bottom of every card, so
                      a two-line headline and a three-line one still line their
                      miniatures up across the row. */}
                  <div className="mt-auto flex flex-1 flex-col pt-7">
                    {/* ⚠️ `flex-1` IS SAFE HERE AND WAS NOT BEFORE. It is
                        `flex: 1 1 0%`, and a 0% basis collapsed this box to
                        nothing the first time — the vignettes vanished. What
                        makes it correct now is `min-height` on `.fc-well`,
                        which clamps the used size regardless of the basis. It
                        has to grow: the tall `rowSpan: 2` card is stretched by
                        the grid to cover two rows, and a fixed-height well
                        inside it would leave a dead band under the miniature. */}
                    <div className="fc-well relative flex-1 overflow-hidden">
                      {/* Taller than the box that clips it — Ramp's crop.
                          A PERCENTAGE overhang, not a fixed height, so the
                          crop scales with the cell: owner, *"each card's
                          vignette is scaled to its well (the larger cards get
                          the more detailed crop)"*. */}
                      <div className="fc-vig absolute inset-x-0 -bottom-[32%] top-0">
                        <Vignette reduced={reduced} />
                      </div>
                      {/* The fade that turns a hard crop into a horizon. */}
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 bottom-0 h-14"
                        style={{
                          background:
                            "linear-gradient(to bottom, rgba(255,255,255,0), rgba(255,255,255,0.72))",
                        }}
                      />
                    </div>
                  </div>
                </article>
              </motion.li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
