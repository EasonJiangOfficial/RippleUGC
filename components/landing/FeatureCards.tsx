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
 * ⛔ WHAT WAS NOT COPIED: their warm grey card ground — ours is neutral, and
 * a couple of percent darker than the page rather than a colour.
 *
 * ═══ GLASS ON WHITE, WHICH IS WHERE THIS SECTION LANDED ════════════════════
 * The owner asked for glassmorphism, and the first build read that as "the
 * plate needs a coloured ground to refract" and put three soft Klein-blue
 * radial fields under the grid. He rejected it on sight: *"on this section
 * there shouldn't be this weird gradient in the background"*.
 *
 * ⚠️ AND THE PREMISE WAS WRONG, WHICH IS THE PART WORTH KEEPING. A card reads
 * as a frosted plate from its OWN fill, border, inner highlight and shadow —
 * the `backdrop-filter` is the least of it. Ramp's cards prove it: they sit on
 * a flat ground and still read as physical objects. The ground is now the same
 * pure white the checkerboard hands over, so there is no seam at the top of
 * the section, and nothing competes with six product screenshots for colour.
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

import {
  motion,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  type MotionValue,
} from "framer-motion";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  BENTO_COLUMNS,
  FEATURE_CARDS,
  HEADING_LEAD_S,
  WAVE_RISE_PX,
  WAVE_SCALE_FROM,
  WAVE_SPRING,
  WAVE_TRAVEL_S,
  bentoDelay,
  bentoPhase,
  bentoWaveDuration,
  cardPhase,
  entranceDelay,
  cropAspect,
  waveDuration,
  type FeatureCard,
  type VignetteKind,
} from "./feature-cards-data";
import {
  SECTION_OVERLAP as CHECKER_SECTION_OVERLAP,
  TRACK_HEIGHT as CHECKER_TRACK_HEIGHT,
} from "./CheckerFlip";
import { FLIP_SHARE } from "./checker-flip-grid";
import AgentVignette from "./feature-vignettes/AgentVignette";
import DriveVignette from "./feature-vignettes/DriveVignette";
import EarningsVignette from "./feature-vignettes/EarningsVignette";
import PlannerVignette from "./feature-vignettes/PlannerVignette";
import PortfolioVignette from "./feature-vignettes/PortfolioVignette";

/** The card's contents. Split out only so `WaveCard` can own the hooks. */
function CardBody({
  card,
  Vignette,
  reduced,
}: {
  card: FeatureCard;
  Vignette: (props: { reduced: boolean }) => React.ReactElement;
  reduced: boolean;
}) {
  const wide = card.span.colSpan >= 12;
  return (
                <article
                  data-testid={`feature-card-${card.id}`}
                  /* ⚠️ THE WATER'S HOOK, AND IT IS THE PLATE, NOT THE `<li>`.
                     `UnderwaterGrid` writes a `translate3d` + `rotate` +
                     `scale` here every frame from its height field, so the
                     card swims with the ruling under it. It cannot go on the
                     cell: Framer Motion owns the cell's `transform` for the
                     whole wave entrance, and two authors on one property is
                     one of them winning at random.

                     ⛔ AND NOT ON THE STAGE OR THE SECTION. A transform, like
                     the filter it replaced, creates a containing block for
                     fixed descendants and a stacking context; on the sticky
                     stage that is the pinned-entrance bug this file already
                     documents twice. On the plate it is a leaf with nothing
                     sticky, nothing fixed and nothing below it that matters.
                     The transform is REMOVED, not set to none, the moment the
                     water settles, so a page nobody has touched carries no
                     promoted layer. */
                  data-underwater-card=""
                  /* ⚠️ THE PADDING IS RAMP'S, NOT A DESIGNER'S PREFERENCE.
                     Owner, 2026-09-03: *"now these blocks are way too big,
                     just match the ramp sizing of the blocks and also sizing
                     of the assets inside"*. Ramp's bento cards run 24–32px of
                     padding; this was 28/32/36 and, on a 1680 grid, every one
                     of those numbers was doing the opposite of what the owner
                     wanted. 24/28/32 is the measured match. */
                  className={`fc-glass group relative flex h-full flex-col overflow-hidden rounded-card p-6 sm:p-7 lg:p-8${wide ? " lg:flex-row lg:items-stretch lg:gap-10" : ""}`}
                  style={{
                    // ═══ THE PLATE, ON PURE WHITE ═══════════════════════
                    // Four layers, and dropping any one of them makes the
                    // card stop reading as a physical surface:
                    //
                    //  1. a FILL a couple of percent darker than the page, so
                    //     the plate has a body of its own. On white this is
                    //     the whole difference between "a card" and "some text
                    //     with a line round it".
                    //  2. a 1px light BORDER, its own edge.
                    //  3. an inner HIGHLIGHT on the top edge — the one detail
                    //     that reads as a bevel catching the light, and the
                    //     reason this still looks frosted with no colour
                    //     behind it.
                    //  4. a wide, soft SHADOW for the lift.
                    //
                    // `backdrop-filter` stays: it costs nothing here and keeps
                    // the plate honest if anything is ever scrolled under it.
                    // 2026-09-04, owner: "make the feature cards more
                    // translucent glass, they're too see-through right now"
                    // — frosted, not clear: a milky white fill and a deeper
                    // blur so the water grid reads THROUGH the plate rather
                    // than the plate vanishing into it.
                    backdropFilter: "blur(28px) saturate(140%)",
                    WebkitBackdropFilter: "blur(28px) saturate(140%)",
                    background:
                      "linear-gradient(160deg, rgba(255, 255, 255, 0.78), rgba(255, 255, 255, 0.6))",
                    border: "1px solid rgba(255, 255, 255, 0.9)",
                    boxShadow: [
                      "inset 0 1px 0 rgba(255, 255, 255, 0.95)",
                      "0 0 0 1px rgba(9, 9, 11, 0.055)",
                      "0 20px 44px -28px rgba(9, 9, 11, 0.22)",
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
                  <div className={wide ? "lg:w-[40%] lg:shrink-0" : undefined}>
                  <span
                    className="mb-2.5 block font-sans text-[11px] font-semibold uppercase leading-none tracking-[0.14em]"
                    style={{ color: "#6a6866" }}
                  >
                    {/* i18n-exempt: pending catalogue key landing.{card.i18nKey}.eyebrow */}
                    {card.eyebrow}
                  </span>

                  {/* ── Headline, two tones, top-left ──────────────── */}
                  {/* ⚠️ THE CAP IS 1.5rem (24px), DOWN FROM 1.85rem (29.6px).
                      Owner, 2026-09-03: *"just match the ramp sizing of the
                      blocks and also sizing of the assets inside"*. Ramp's
                      card headings sit at 22–26px semibold with tight
                      tracking; the old clamp only reached its cap on a wide
                      screen, which is exactly the screen the owner was
                      looking at when he called the blocks too big. */}
                  <h3 className="max-w-[22ch] pe-10 text-[clamp(1.15rem,1.62vw,1.5rem)] font-semibold leading-[1.16] tracking-[-0.02em]">
                    {/* i18n-exempt: pending catalogue key landing.{card.i18nKey}.title */}
                    <span style={{ color: "#08090a" }}>{card.title}</span>{" "}
                    {/* i18n-exempt: pending catalogue key landing.{card.i18nKey}.titleTail */}
                    <span style={{ color: "#8b8985" }}>{card.titleTail}</span>
                  </h3>

                  <p
                    /* 14–15px, capped at 36ch — Ramp's blurb metrics. */
                    className="mt-2 max-w-[36ch] text-[clamp(0.85rem,1vw,0.9375rem)] leading-relaxed"
                    style={{ color: "#6a6866" }}
                  >
                    {/* i18n-exempt: pending catalogue key landing.{card.i18nKey}.blurb */}
                    {card.blurb}
                  </p>
                  </div>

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
                    <svg viewBox="0 0 14 14" className="h-3 w-3">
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
                  {/* ═══ THE WELL SHOWS THE WHOLE PICTURE ═══════════════════
                      Owner, 2026-09-03: *"these ones are literally cut off. It
                      just looks unprofessional. The screenshots need to be on
                      parts of the screen that actually mean something and
                      actually show off the product well and then not cut
                      off."* So the well is the crop's own aspect (`--fc-ar`),
                      width-fitted, framed by `ScreenVignette`'s hairline, and
                      it never bleeds past the card. Rows stay level because
                      the two cards of a row share an aspect — see
                      `cropAspect`. */}
                  <div className={`mt-5 flex flex-col${wide ? " lg:mt-9 lg:w-[60%]" : ""}`}>
                    <div className="fc-well relative overflow-hidden">
                      <div className="absolute inset-0">
                        <Vignette reduced={reduced} />
                      </div>
                      {/* The fade that turns a hard crop into a horizon. */}
                      <div
                        aria-hidden="true"
                        /* h-12, not h-14: the wells are ~25% shorter on the
                           1280 grid, and a fixed 56px fade was eating a
                           bigger share of every picture than it used to. */
                        className="pointer-events-none absolute inset-x-0 bottom-0 h-12"
                        style={{
                          background:
                            "linear-gradient(to bottom, rgba(255,255,255,0), rgba(255,255,255,0.72))",
                        }}
                      />
                    </div>
                  </div>
                </article>
  );
}

/**
 * ═══ THE ENTRANCE HAPPENS ON THE CHECKERBOARD'S FROZEN FRAME ══════════════
 *
 * Owner, 2026-09-03: *"the effect should finish and the screen should turn to
 * white and the screen should be kinda frozen and the section should load in"*
 * and *"this section should fade in like a wave like staggered dropping down,
 * right now as you scroll it's just like scrolling onto the next section which
 * isn't the effect I want"*.
 *
 * Those two sentences are one requirement: while the heading and the first row
 * arrive, NOTHING MAY TRANSLATE. A section that animates its contents while the
 * section itself slides up the viewport is "scrolling onto the next section" no
 * matter how good the stagger is.
 *
 * ⛔ THE FIRST ATTEMPT AT THIS WAS REVERTED, AND THE REASON WAS NOT THE MOTION.
 * A sticky stage was added inside this `<section>` while the section still
 * carried `isolate overflow-hidden`, and the captures came back blank white
 * even though the DOM read `head=1.00 cards=2`. Both classes had to go:
 *
 *   · `overflow: hidden` makes the element a SCROLL CONTAINER. A `position:
 *     sticky` descendant then sticks inside THAT box — which never scrolls —
 *     so it renders wherever the box puts it, off the visible frame, and no
 *     amount of tuning the offsets reaches it. (`overflow-x: clip` is the
 *     replacement: it clips without creating a scrollport, so sticky still
 *     resolves against the page.)
 *   · `isolate` creates a stacking context, which traps this section's sticky
 *     stage BELOW the checkerboard's own sticky frame — an opaque white plate.
 *     Painted under it, a perfect entrance is invisible.
 *
 * So the section is now an ordinary positioned box with no stacking context of
 * its own, and it comes later in the DOM than `CheckerFlip`, so its stage paints
 * ON TOP of that frozen white frame. That is the whole trick.
 *
 * ⚠️ AND THE OVERLAP IS BOUNDED BY THE CHECKER'S TAIL, NOT CHOSEN. This section
 * is pulled up over the checkerboard; pull it up past the point where the flip
 * is still running and this section's own white ground paints over the end of
 * the animation — the exact regression `app/LandingClient.tsx` used to warn
 * about. {@link CHECKER_TAIL_SVH} is that ceiling, derived from the checker's
 * two exported numbers rather than retyped, so the two can never drift apart.
 */

/** Scroll (in svh) the checkerboard spends holding a frozen all-white frame. */
export const CHECKER_TAIL_SVH =
  (1 - FLIP_SHARE) * (Number.parseFloat(CHECKER_TRACK_HEIGHT) - 100);

/**
 * How far this section is pulled up onto that frozen frame.
 *
 * ⚠️ 190, NOT 160, AND THAT REVERSES AN EARLIER RULING ON THIS SAME LINE.
 * Owner, 2026-09-03: *"the scroll after the checkered animation finishes to
 * get to the next section takes too long."*
 *
 * This used to be 160 and the comment here defended the gap it left as
 * *"~1.5 viewports of still white ... the pause the owner asked for"*. That
 * pause is what he is now calling too long. The tail is {@link
 * CHECKER_TAIL_SVH} = 207svh of frozen white; at 160 the reader wheeled
 * through 47svh of nothing before the stage even pinned. At 190 that dead
 * travel is 17svh — one or two still frames, which is a beat rather than a
 * wait.
 *
 * ⛔ THE 17svh MARGIN IS NOT SLACK TO SPEND. Raise this past {@link
 * CHECKER_TAIL_SVH} and the section's white ground paints over the END of the
 * flip, so the drop-in starts on top of cells that are still turning. The
 * margin is what guarantees the last cell has settled first.
 *
 * ⚠️ EXPORTED, because the underwater grid needs the SAME number. Its canvas
 * fades in the instant the checker's calming ends, which is
 * `CHECKER_TAIL_SVH - SECTION_OVERLAP_SVH` svh before this section's top even
 * reaches the fold. Retyping 190 over there is how the two would drift and
 * how the owner's *"huge white gap"* would come back.
 */
export const SECTION_OVERLAP_SVH = 190;

/**
 * Scroll the stage stays pinned for once it pins — the "frozen" window.
 *
 * ⚠️ 85, DOWN FROM 120, FOR THE SAME NOTE. The first row is fully settled at
 * the END of this window (see `holdRatio`), so this number IS "how much wheel
 * the reader spends watching the cards arrive". 17svh of dead white plus 85
 * puts the whole hand-off inside ~1 viewport of travel after the last cell
 * turns, which is what *"takes too long"* asked for. Below ~70 the wave stops
 * reading as a wave and the cards simply appear.
 */
const STAGE_HOLD_SVH = 85;

const SECTION_OVERLAP = `calc(var(--nav-height) - ${SECTION_OVERLAP_SVH}svh)`;

/** One spring for every driver in the section, so nothing drifts out of step. */
const WAVE_SPRING_CONFIG = { stiffness: 140, damping: 26, mass: 0.5 };

/**
 * The slice of the WHOLE wave timeline a group of cards occupies.
 *
 * ⚠️ THE TWO GROUPS CANNOT SHARE ONE 0..1 PROGRESS, and that is not obvious.
 * The first row and the rows below it OVERLAP on the timeline — `planner`
 * (row 2, col 1) is due before `earnings` (row 1, col 9) — so handing rows 2-3
 * "the timeline from where row 1 stopped" would show `planner` already settled
 * the moment it was handed over. Each group instead gets the exact window its
 * own delays occupy, and its driver is remapped into that window. Inside the
 * window the shared `bentoPhase`/`cardPhase` do the work unchanged, so there is
 * one easing, one rise and one scale in the section, not two copies.
 */
function groupWindow(
  cards: { delay: number }[],
  duration: number,
): { from: number; to: number } {
  if (cards.length === 0 || duration <= 0) return { from: 0, to: 1 };
  const min = Math.min(...cards.map((c) => c.delay));
  const max = Math.max(...cards.map((c) => c.delay));
  return { from: min / duration, to: (max + WAVE_TRAVEL_S) / duration };
}

/**
 * One card's OWN slice of the timeline, for the rows that trigger on
 * themselves. Its driver runs 0..1 across its own arrival, so the window is
 * just its delay to its delay plus one travel — the shared easing, rise and
 * scale then apply unchanged.
 */
function cardWindow(
  card: FeatureCard,
  index: number,
  columns: number,
): { from: number; to: number } {
  const bento = columns === BENTO_COLUMNS;
  const duration = bento
    ? bentoWaveDuration(FEATURE_CARDS)
    : waveDuration(FEATURE_CARDS.length, columns);
  const delay = bento ? bentoDelay(card.span) : entranceDelay(index, columns);
  return duration > 0
    ? { from: delay / duration, to: (delay + WAVE_TRAVEL_S) / duration }
    : { from: 0, to: 1 };
}

/** Is this card in the grid's FIRST row, at the layout actually on screen? */
function isFirstRow(card: FeatureCard, index: number, columns: number): boolean {
  return columns === BENTO_COLUMNS
    ? card.span.row === 1
    : Math.floor(index / Math.max(1, columns)) === 0;
}

/**
 * ONE CARD, DRIVEN BY THE SECTION'S OWN SCROLL PROGRESS.
 *
 * ⚠️ THIS EXISTS BECAUSE HOOKS CANNOT LIVE IN A `.map()`. Each card needs its
 * own `useTransform` chain off the shared progress value, so each card has to
 * be a component.
 *
 * ═══ WHY NOT `whileInView` ═════════════════════════════════════════════════
 * Owner, 2026-09-03: *"this section should fade in like a wave like staggered
 * dropping down, right now as you scroll it's just like scrolling onto the
 * next section which isn't the effect I want"*. `whileInView` fires ONCE, on a
 * threshold, at whatever speed the spring runs — so a visitor scrolling
 * quickly sees the section already settled, and a visitor scrolling slowly
 * sees it animate independently of their input. Either way the motion is not
 * connected to the scroll, and the section reads as "the next block arrived".
 *
 * Driving every card from `scrollYProgress` instead makes the wave a function
 * of where the page is: the cards drop as the reader scrolls, at the reader's
 * speed, and it is REVERSIBLE — scroll back up and they lift out again, which
 * is the tell that the effect is real rather than triggered.
 */
function WaveCard({
  card,
  index,
  progress,
  columns,
  reduced,
  pinned,
  pinnedPhase,
  staged,
  window: win,
}: {
  card: FeatureCard;
  index: number;
  progress: MotionValue<number>;
  columns: number;
  reduced: boolean;
  pinned: boolean;
  pinnedPhase: { opacity: number; y: number; scale: number } | null;
  /** True for the cards that arrive on the pinned stage — the first row. */
  staged: boolean;
  /** The slice of the whole timeline this card's GROUP owns — see `groupWindow`. */
  window: { from: number; to: number };
}) {
  const Vignette = VIGNETTES[card.vignette];
  const bento = columns === BENTO_COLUMNS;

  /**
   * ⚠️ THE ROWS BELOW THE STAGE TRIGGER ON THEMSELVES, AND THE FIRST BUILD OF
   * THIS DID NOT. They were driven off the stage TRACK's end, and the track's
   * end is below the whole section — measured on the real page, `planner`
   * crossed the entire viewport at opacity 0 and only began to arrive once it
   * was 865px ABOVE the top of the screen. A card two viewports below the
   * pinned stage has no useful relationship to that stage's scroll; the only
   * thing that knows when it is about to be seen is the card itself.
   *
   * The hook runs for every card because hooks must; only the cards outside
   * the stage read it. The column term staggers the two cards of a row so the
   * wave still crosses on a diagonal instead of a row landing as a pair.
   */
  const selfRef = useRef<HTMLLIElement | null>(null);
  const lead = bento ? (card.span.col - 1) / 4 : index % Math.max(1, columns);
  const { scrollYProgress: selfScroll } = useScroll({
    target: selfRef,
    offset: [`start ${0.98 - Math.min(0.18, lead * 0.06)}`, "start 0.5"],
  });
  /**
   * ⚠️ AND THEY WAIT FOR THE STAGE. Owner, 2026-09-03, on a 2000×1160 screen:
   * *"The order in which these blocks come in is kinda weird. It should go top
   * down. The title should come and then the first block, then the blocks in
   * the row after. Right now the two blocks in the row after the first block
   * come in before the first block does."* On a tall viewport the second row
   * is already on screen while the stage is still holding, so its own scroll
   * trigger had fired before the hero card had arrived. The gate holds every
   * later card at 0 until the stage's own progress has finished, and the
   * spring after the gate is what makes the release an arrival rather than a
   * pop — by the time it opens, `selfScroll` may already read 1.
   */
  // 2026-09-04, owner: "there's a breakpoint at the first feature card that
  // hits, then the rest of the cards appear — that shouldn't be happening,
  // the first card yes appears first but the others should come in soon
  // after." The gate used to open only when the stage had fully finished and
  // then wait for each card's own scroll trigger, which read as a stop. Now
  // the later cards ride the stage's own last 40% (the hero card is mostly in
  // by 0.6), cascading straight behind it on their bento delays, and a card
  // still below the fold on a short viewport keeps its own scroll trigger.
  const gatedRaw = useTransform([selfScroll, progress], ([s, st]) => {
    const stage = st as number;
    if (stage < 0.6) return 0;
    return Math.max(s as number, (stage - 0.6) / 0.4);
  });
  const selfProgress = useSpring(gatedRaw, WAVE_SPRING_CONFIG);

  const driver = staged ? progress : selfProgress;
  const phaseAt = (v: number) => {
    // The group's driver runs 0..1; the shared phase functions read the whole
    // timeline, so the driver is remapped into the group's own window first.
    const t = win.from + Math.min(1, Math.max(0, v)) * (win.to - win.from);
    return bento
      ? bentoPhase(t, card.span, FEATURE_CARDS)
      : cardPhase(t, index, columns, FEATURE_CARDS.length);
  };

  const opacity = useTransform(driver, (v) => phaseAt(v).opacity);
  const y = useTransform(driver, (v) => phaseAt(v).y);
  const scale = useTransform(driver, (v) => phaseAt(v).scale);

  // Reduced motion and the harness's pinned mode both want a plain value, not
  // a live one; the settled frame is the correct reduced-motion picture.
  const live = !reduced && !pinned;

  return (
    <motion.li
      ref={selfRef}
      className="fc-cell min-w-0"
      style={
        {
          "--fc-col": card.span.col,
          "--fc-cs": card.span.colSpan,
          "--fc-row": card.span.row,
          "--fc-rs": card.span.rowSpan,
          "--fc-ar": cropAspect(card.vignette),
          willChange: "transform, opacity",
          ...(live
            ? { opacity, y, scale }
            : pinnedPhase && pinned
              ? pinnedPhase
              : { opacity: 1, y: 0, scale: 1 }),
        } as unknown as React.CSSProperties
      }
    >
      <CardBody card={card} Vignette={Vignette} reduced={reduced} />
    </motion.li>
  );
}

const VIGNETTES: Record<
  VignetteKind,
  (props: { reduced: boolean }) => React.ReactElement
> = {
  agent: AgentVignette,
  drive: DriveVignette,
  planner: PlannerVignette,
  earnings: EarningsVignette,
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

  /**
   * ═══ THE ENTRANCE IS THE PAGE'S SCROLL, NOT A TRIGGER ══════════════════
   * Owner: *"this section should fade in like a wave like staggered dropping
   * down, right now as you scroll it's just like scrolling onto the next
   * section which isn't the effect I want"*.
   *
   * ⚠️ THE OFFSET IS THE WHOLE TUNING, and it is set against the checker
   * flip's frozen white tail rather than against this section's own box. The
   * checker (`42b39b095`) ends its flip at 55% of a 560svh track and then
   * HOLDS an all-white frame; measured on the real page, an entrance keyed to
   * `start end` left the reader looking at ~1.4 viewports of blank white at
   * 1440 (~1.9 at 375) before the heading moved. `start 0.85` starts the wave
   * about half a viewport after the last cell turns white — one or two still
   * white frames, which is the pause the owner asked for, not a blank screen.
   *
   * ⛔ AND IT IS A SPRING ON THE PROGRESS, NOT ON EACH CARD. Smoothing the
   * shared value keeps the wave reversible and keeps a trackpad flick from
   * stepping the cards; springing each card separately would let them drift
   * out of their diagonal.
   */
  const trackRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  /**
   * The stage's natural height, measured.
   *
   * ⚠️ THE TRACK CANNOT BE A CONSTANT. A sticky child stops being sticky the
   * moment its own bottom reaches its containing block's bottom, so the pin
   * lasts exactly `track - stage` — and the stage is the section's real
   * content, whose height nobody knows until it is laid out (six cards, six
   * captures, three breakpoints, a `clamp()` heading). A guessed track that
   * comes out shorter than the content gives a stage that never pins at all,
   * which is indistinguishable from the sticky bug this file just fixed.
   *
   * Zero until measured, and a zero track height falls back to `auto`: the
   * server and the first client frame render the section in plain flow, which
   * is the correct no-JS picture.
   */
  const [stageHeight, setStageHeight] = useState(0);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const ro = new ResizeObserver(() => {
      const h = stage.getBoundingClientRect().height;
      if (h > 0) setStageHeight((prev) => (Math.abs(prev - h) < 1 ? prev : h));
    });
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  /**
   * ═══ TWO DRIVERS, BECAUSE THERE ARE TWO DIFFERENT MOTIONS ════════════════
   * The heading and the first row arrive on a FROZEN frame — the stage is
   * pinned, so their driver has to be the stage's pin, not the section's box.
   * Rows 2 and 3 arrive the ordinary way, as the reader scrolls them into
   * view after the stage lets go, which is the behaviour they already had.
   */
  const { scrollYProgress: trackScroll } = useScroll({
    target: trackRef,
    offset: ["start start", "end end"],
  });

  /**
   * `trackScroll` spans `track - viewport`; the PIN is only the first
   * `STAGE_HOLD` of that. Remapping by the measured ratio is what makes the
   * first row finish exactly as the stage releases, at any content height.
   */
  const [viewport, setViewport] = useState(0);
  useEffect(() => {
    const sync = () => setViewport(window.innerHeight);
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);
  const holdRatio = useMemo(() => {
    const hold = (STAGE_HOLD_SVH / 100) * viewport;
    const span = stageHeight + hold - viewport;
    return span > 0 ? Math.min(1, hold / span) : 1;
  }, [stageHeight, viewport]);

  const stageRaw = useTransform(trackScroll, [0, holdRatio], [0, 1], {
    clamp: true,
  });
  const stageProgress = useSpring(stageRaw, WAVE_SPRING_CONFIG);

  // 0 -> 0.16, not 0 -> 0.22: the stage window is shorter now (see
  // STAGE_HOLD_SVH), so the heading has to clear the floor sooner or it
  // spends a third of the whole hand-off arriving on its own.
  const headingOpacity = useTransform(stageProgress, [0, 0.16], [0, 1]);
  const headingY = useTransform(
    stageProgress,
    [0, 0.16],
    [WAVE_RISE_PX * 0.6, 0],
  );
  const total = FEATURE_CARDS.length;

  /** Each group's slice of the shared timeline. See `groupWindow`. */
  const windows = useMemo(() => {
    const bento = columns === BENTO_COLUMNS;
    const duration = bento
      ? bentoWaveDuration(FEATURE_CARDS)
      : waveDuration(FEATURE_CARDS.length, columns);
    const delayOf = (card: FeatureCard, i: number) =>
      bento ? bentoDelay(card.span) : entranceDelay(i, columns);
    const first: { delay: number }[] = [];
    const rest: { delay: number }[] = [];
    FEATURE_CARDS.forEach((card, i) => {
      (isFirstRow(card, i, columns) ? first : rest).push({
        delay: delayOf(card, i),
      });
    });
    return {
      first: groupWindow(first, duration),
      rest: groupWindow(rest, duration),
    };
  }, [columns]);

  return (
    <section
      /* ⛔ NO `isolate`, NO `overflow-hidden`. Both were here and both broke
         the pinned entrance outright — see the note above `CHECKER_TAIL_SVH`.
         `overflowX: clip` keeps the horizontal safety without turning this
         element into a scroll container, which is what `hidden` would do. */
      className="relative w-full"
      data-feature-cards=""
      data-pinned={pinned ? "" : undefined}
      style={{
        /* ⚠️ TRANSPARENT, NOT `#FFFFFF`, AND NOTHING CHANGES VISUALLY.
           `UnderwaterGrid` owns the white ground for both white sections, and
           it already forced this to `transparent !important` from outside; the
           declaration is gone from here so the file says what it actually
           renders. What is beneath is the checkerboard's frozen white tail
           with the water grid drawn on it — which is the whole point of the
           second pass: the cards sit UNDER the water, not on top of it. */
        background: "transparent",
        overflowX: "clip",
        /* Pulled up onto the checkerboard's frozen white frame. This used to
           be a wrapper `<div>` in `app/LandingClient.tsx`, left there only
           because this file belonged to another agent; it lives on the section
           now and the wrapper is deleted. */
        marginTop: pinned ? undefined : SECTION_OVERLAP,
      }}
      aria-labelledby="feature-cards-heading"
    >
      {/* ⚠️ THIS BLOCK WAS ACCIDENTALLY DELETED ONCE, TOGETHER WITH THE WASH
          IT SAT NEXT TO, AND THE SECTION SILENTLY LOST ITS WHOLE LAYOUT —
          every card auto-placed into one of the twelve columns and rendered as
          a narrow vertical strip. Nothing errored and every test stayed green,
          because the bento lives in CSS that no test can see. It was caught
          from a screenshot. If these rules go, the bento goes. */}
      <style>{`
        /* ⚠️ THE WELL IS THE PICTURE'S SHAPE, FULL STOP — and this is the
           third and last version of this rule. A px \`min-height\` (the second
           version) was a guess at the cell's width, it overshot, and every
           well came out ~15% taller than its capture; \`object-cover\` then
           scaled by HEIGHT and shaved the sides, which is how a card printed
           "HE AGENT" instead of "ASK THE AGENT".

           \`aspect-ratio\` cannot be wrong: the well is whatever the cell is
           wide, divided by its own picture's ratio, so the cover-scale is
           always width-driven and nothing is ever cropped.

           ⛔ AND IT ONLY LEAVES NO GAPS BECAUSE THE ROW PAIRS ARE MATCHED —
           see \`cropAspect\`. Both cards in a row work out the same height, so
           \`items-stretch\` has nothing to stretch. Break that pairing and the
           gaps come back. */
        .fc-well { aspect-ratio: var(--fc-ar); }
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
        }
      `}</style>

      {/* ⛔ THE BLUE WASH THAT USED TO BE HERE IS DELETED, NOT DIMMED.
          Owner, 2026-09-03: *"on this section there shouldn't be this weird
          gradient in the background"*. It was three soft International Klein
          Blue radial fields, and the argument for them was that glass needs
          something behind it to refract — true of a `backdrop-filter`, and
          beside the point: a card can read as a frosted PLATE from its own
          fill, border and highlight, with nothing coloured behind it at all.
          That is in fact how Ramp's cards work, on a flat ground, which is
          what this section was copying in the first place.

          The ground is now pure white — the same white the checkerboard hands
          over — so there is no seam at the top of the section and nothing
          competing with the six screenshots for colour. */}


      {/* ⚠️ FULL BLEED ON THE PAGE AXIS, NOT A CENTRED CAP. Owner, 2026-09-03:
          *"increase the size of the cards make the container on the section
          larger"*. This used to be `mx-auto max-w-[1400px]`, which at 1920
          left ~260px of dead margin on each side and made six product
          screenshots smaller than they needed to be.

          ⛔ AND THE TOKEN IS `--landing-edge`, NOT `--landing-gutter`. The
          note in `app/globals.css` spells out why and it applies exactly
          here: `.landing-container` is centred and capped, so past the cap its
          content edge is set by the CAP, not the gutter — a full-bleed section
          reading the gutter directly starts 35px off the axis every other
          section uses. `--landing-edge` is that container's own arithmetic,
          so this section's left edge lines up with the nav and the word stack
          at every width. */}
      {/* ═══ THE TRACK AND THE STAGE ══════════════════════════════════════
          The track reserves the scroll; the stage is what pins inside it. The
          stage is TALLER than the frame it pins in — rows 2 and 3 hang below
          the fold for the whole pin, which is exactly right: the reader sees a
          still frame with the heading and the first row landing on it, and the
          rest of the section arrives after the stage lets go.

          ⚠️ THE STAGE CARRIES NO BACKGROUND. It has to be transparent, because
          what it is pinned OVER is the checkerboard's own white frame; give it
          a ground of its own and the two whites are two elements that can
          disagree at a seam. It paints on top because it comes later in the
          DOM and neither box makes a stacking context — nothing here needs a
          `z-index`, and adding one is how this breaks next time. */}
      <div
        ref={trackRef}
        data-feature-cards-track=""
        data-measured={!pinned && stageHeight !== 0 ? "" : undefined}
        style={{
          "--feature-stage-height": stageHeight + "px",
          height:
            pinned || stageHeight === 0
              ? undefined
              : `calc(${stageHeight}px + ${STAGE_HOLD_SVH}svh)`,
        } as React.CSSProperties}
      >
        <div
          ref={stageRef}
          className={pinned ? undefined : "sticky top-[var(--nav-height)]"}
        >
        <div
          className="w-full py-20 md:py-28"
          style={{
            // ⚠️ THE CAP IS 1280, AND THAT NUMBER IS A CORRECTION.
            //
            // Owner, 2026-09-03, on a ~2000px screen: *"now these blocks are
            // way too big, just match the ramp sizing of the blocks and also
            // sizing of the assets inside"*.
            //
            // ⛔ THE PREVIOUS CAP WAS 1680 AND IT OVERSHOT. It came from an
            // earlier ruling the same day — *"increase the size of the cards
            // make the container on the section larger"* — which was right
            // about 1440 and wrong about everything above it: the formula has
            // no ceiling before its cap, so a 2000px screen got 1680px of
            // grid and the six cards read as a wall of posters.
            //
            // Ramp's own bento is the reference the section has been copying
            // from the start, and it caps its content at ~1200–1280 and lets
            // the gutters grow: past the cap the grid STOPS, it does not keep
            // filling the glass. 1280 is that cap. Below ~1410px it collapses
            // to `--landing-gutter`, so the left edge still tracks the page
            // the way it did; above it, the section holds its size and the
            // margins take the extra width.
            // 2026-09-03, owner, after the 1280 round still read too big
            // to him and Ramp was measured at 2000px (1312px container,
            // three ~420×526 cards per row): *"Use ramp Sizing"*. That is the
            // page's own `--landing-edge` (1240 cap plus the gutter) — the
            // same left edge as the nav and the word stack, and no wider.
            paddingInline: "var(--landing-edge)",
          }}
        >
        {/* ═══ THE HEADING, TOP LEFT ════════════════════════════════════ */}
        {/* The heading leads the wave, on the same progress value — see the
            note on `progress` above. It arrives on its own short slice of the
            track (0 -> 0.22) so it is fully in before the first card starts,
            which is what "heading first" means when the driver is scroll
            rather than a timeline. */}
        <motion.header
          className="mb-10 md:mb-14"
          style={
            reduced || pinned
              ? { opacity: 1, y: 0 }
              : {
                  opacity: headingOpacity,
                  y: headingY,
                }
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
                // 2026-09-03, owner: "This should be blue and it should be
                // sloop bd" — the accent word matches the statement's
                // "filming": Klein blue, Sloop script, not the serif italic.
                <span
                  key={i}
                  className="font-script font-normal not-italic text-[var(--landing-blue)]"
                >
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
{/* ⚠️ `items-stretch` (the default) IS LOAD-BEARING, AND IT REPLACED AN
            `items-start` THAT SHIPPED FOR ONE ROUND. Start-aligning let every
            card be its natural height, which kept the captures uncropped — and
            produced exactly what the owner then rejected: *"remove these weird
            gaps"*, a Drive card ending 200px above its neighbour's bottom and
            a dead band between rows.

            Stretching is the Ramp answer and it costs nothing here: the card
            is a flex column, the well is `flex-1` so it fills to the card's
            bottom edge, and the picture is anchored `object-top` so the extra
            height is taken off the BOTTOM of the crop. That is the crop Ramp
            uses on every card — a screen you are seeing the top of — so the
            stretch is not damage, it is the composition.

            `grid-auto-flow: dense` backstops the explicit placement: if a cell
            is ever mis-specified, the hole gets filled instead of leaving the
            band the owner is looking at. */}
        {/* gap 20/24 — Ramp's bento gap, down from 24/28. */}
        {/* ⛔ `data-underwater-refract` USED TO LIVE HERE AND IT IS GONE.
            It hung an SVG `feDisplacementMap` on this whole grid, and that
            filter is what the owner was feeling on 2026-09-04: *"why is the
            water drag effect on this section so laggy"*. A filtered subtree
            cannot stay a cheap composited layer, so Chrome re-produced
            1240×1614 css px, 8M device px at dpr 2, every frame.

            The ruling it served is unchanged: *"the cards look like they're
            above the water when they should be below the water, me moving the
            cursor over them should distort how they look"*. It is now served
            per card, by `data-underwater-card` on the plate itself, which
            `UnderwaterGrid` moves with a transform off the same height field.
            A transform is compositor work; the filter was not. */}
        <ul
          className="grid list-none grid-cols-1 grid-flow-row-dense gap-5 p-0 md:grid-cols-2 lg:grid-cols-12 lg:gap-6"
        >
          {FEATURE_CARDS.map((card, i) => (
            <WaveCard
              key={card.id}
              card={card}
              index={i}
              progress={stageProgress}
              staged={isFirstRow(card, i, columns)}
              window={
                isFirstRow(card, i, columns)
                  ? windows.first
                  : cardWindow(card, i, columns)
              }
              columns={columns}
              reduced={reduced}
              pinned={pinned}
              pinnedPhase={
                pinned
                  ? columns === BENTO_COLUMNS
                    ? bentoPhase(progressOverride, card.span, FEATURE_CARDS)
                    : cardPhase(progressOverride, i, columns, FEATURE_CARDS.length)
                  : null
              }
            />
          ))}
        </ul>
      </div>
        </div>
      </div>
    </section>
  );
}
