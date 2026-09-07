"use client";

/**
 * THE SECOND SECTION, DIRECTLY UNDER THE HERO.
 *
 * Owner, 2026-09-03: *"the second section on ripple after the hero, I want you
 * to do this cool scrolling effect where, as you scroll, big words should come
 * down and kind of stack on top of each other, Also implement ease scrolling on
 * the site, the words should be editing, warmup, posting, inspo, and have cool
 * graphics with animations too"*, and *"Have the words on the right side of the
 * screen and then on the left should be like a Cool animated graphic of the
 * thing."*
 *
 * Then, watching it run on his own dev server (*"I like the second section"*),
 * three more rounds of direction. In order, and all of them load-bearing:
 *
 *   · *"i want the text to be like huge and bold and stack on top of eachother
 *     like blocks almost ... it should cover the full left half of the viewport
 *     while the right is the text, fill the screen"*
 *   · *"the words should be huge and all caps bold like this"*
 *   · *"for the second section there should be no margin and there should be a
 *     clear division from left and right section, make the right side all blue
 *     and left side white, and the words stack bottom left also remove the
 *     shadow and use the old font I dont like this new font, there can be
 *     margin in the left section with the animations and stuff"*
 *   · *"as you scroll and it moves onto the next word in the second section it
 *     should get crossed out"*
 *
 * ═══ WHAT THE LAST ROUND CHANGED, AND WHAT IT DELETED ══════════════════════
 * The panel is a hard 50/50 with a seam, not a centred column: WHITE left,
 * SOLID BLUE right, edge to edge, no gutter between them and no margin around
 * the section. The words sit in the BOTTOM-LEFT of the blue panel.
 *
 * ⛔ THREE THINGS FROM THE PREVIOUS ROUND ARE GONE, NOT DISABLED:
 *   · the 3D extrude (*"remove the shadow"*). It was nine offset copies in a
 *     pale blue-grey; on a solid blue panel it had nothing to sit on anyway.
 *   · the blue/black alternation, which the blue panel made impossible.
 *
 * ═══ HOW IT WORKS ══════════════════════════════════════════════════════════
 * The `<section>` is a 400svh SCROLL TRACK containing one PINNED stage
 * (`position: sticky`). The visitor scrolls the track; the stage does not
 * move; `useScroll` turns the track's progress into 0..1 and every word, every
 * strike and every scene is a pure function of that number
 * (`components/landing/word-stack-motion.ts`).
 *
 * ⛔ THIS IS NOT SCROLL-JACKING, AND THE DISTINCTION IS THE WHOLE DESIGN.
 * Nothing here calls `scrollTo`, captures a wheel event, or slows the page
 * down. A visitor who flicks past reaches the pricing section at exactly the
 * speed their own input asked for; what they skip is the animation, not the
 * page. `app/__tests__/landing-typeform.test.ts` owns the page-level version
 * of that rule, and this section adds no `scroll-snap-align`, so it never
 * competes with the typeform stage below it for a snap.
 *
 * ⚠️ THE NAV IS FIXED AND 56px TALL, AND THAT NUMBER IS NOT WRITTEN HERE. The
 * stage pins to `var(--nav-height)` and is `calc(100svh - var(--nav-height))`
 * tall, so "fill the screen" means the part of it the visitor can actually
 * see. The token is declared once in `app/globals.css` and mirrored by
 * `NAV_HEIGHT_PX` in `components/pricing/EarningsFlow.tsx` and by `h-14` on
 * the nav itself; `landing-typeform.test.ts` pins all three, and this file
 * spends the TOKEN rather than adding a fourth literal.
 *
 * ⚠️ `100svh`, NOT `100vh`. On mobile Safari `100vh` is the tallest the
 * viewport ever gets, so a pinned stage sized in `vh` hides its own bottom
 * behind the URL bar for the entire scroll. `svh` is the SMALL viewport — the
 * state the visitor is actually in while scrolling.
 */

import { useEffect, useRef, useState } from "react";
import type {
  FloodGeometry,
  FloodRendererProps,
} from "./flood-contract";
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
  type MotionValue,
} from "framer-motion";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  WORD_STACK_FLOOD,
  WORD_STACK_INTERLUDES,
  WORD_STACK_NAV_ANCHORS,
  WORD_STACK_SEAM,
  WORD_STACK_TRACK_VH,
  contentProgress,
  interludeAnchorVh,
  floodAdvance,
  // ⚠️ THE SIDE WAVE'S OWN GEOMETRY. `floodWavePath` builds one crest set as a
  // sampled path and `floodWaveEdge` returns the SAME curve open, for stroking
  // the highlight — see `FLOOD_WAVES` at the foot of this file. The levelling
  // body's helpers (`waterPaths`, `waterLevel`, `waterTilt`, `waterRipple`,
  // `waterPhase`, `FLOOD_TONES`) are NOT imported here any more; they still
  // exist, and `components/landing/LiquidFlood.tsx` still uses them.
  floodEdgePath,
  floodEdgeLine,
  floodEdgePhase,
  floodProgress,
  wordsClearOpacity,
  WORD_STACK_WORDS,
  wordOffsetPercent,
  wordOpacity,
  wordStrike,
} from "./word-stack-motion";

/* ════════════════════════════════════════════════════════════════════════════
   THE NAV'S THREE FEATURE ANCHORS

   Owner, 2026-09-04: *"For the nav bar why is pricing The only item on there
   should be all the different main features on there too. Like auto-posting,
   auto-warm-up, editing"*. The paragraphs that explain those three are the
   interludes on this section's phone, so the nav's hash links have to land
   INSIDE this 1100svh track rather than at the top of it.

   ⛔ ZERO SIZE, ABSOLUTE, NO `z-index`, NO `transform`, NO `filter`. The
   pinned-section contract (DESIGN.md) is that nothing inside a pinned track
   may create a stacking context: the flood is `z-10` and the word panel
   `z-20` inside this section's own `isolate`, and a positioned anchor with a
   z-index would join that competition and repaint over the hand-off to the
   ribbon below. `position: absolute` with `z-index: auto` creates NO stacking
   context, paints nothing, and measures 0x0, so it is invisible to layout,
   to hit-testing and to the compositor alike.

   ⚠️ THE `+ max(var(--nav-height), 68px)` IS THE `scroll-margin-top` PUT BACK.
   `[data-landing-anchor]` in app/globals.css parks a hash target 68px down the
   viewport so the floating pill never covers it. That clearance is subtracted
   from the resting scroll position, so the anchor has to sit that much LOWER
   in the track for the jump to leave the track at the progress
   `interludeAnchorVh` computed. Same expression as the CSS rule, so the two
   cannot drift.
   ════════════════════════════════════════════════════════════════════════════ */
function InterludeAnchors() {
  return (
    <>
      {WORD_STACK_NAV_ANCHORS.map((a) => (
        <span
          key={a.id}
          id={a.id}
          data-landing-anchor
          data-viewport-anchor
          aria-hidden="true"
          className="pointer-events-none absolute start-0 block h-0 w-0"
          style={{
            "--landing-anchor-vh":
              interludeAnchorVh(a.interlude, a.q).toFixed(3) + "vh",
            top: `calc(${interludeAnchorVh(a.interlude, a.q).toFixed(3)}svh + max(var(--nav-height), 68px))`,
          } as React.CSSProperties}
        />
      ))}
    </>
  );
}

/**
 * The two panels. Owner: *"make the right side all blue and left side white"*.
 *
 * ⛔ CONSTANTS, NOT `bg-white` / `bg-blue-600`.
 * `__tests__/design/no-hardcoded-palette.test.ts` bans both families, and not
 * out of tidiness: its `white`/`black` alternation was added after a
 * severity-1 sweep found a Bio textarea painted `border-white/10 bg-white/5`
 * on a #FFFFFF card, measuring 1.00:1 — a field that was literally not there.
 *
 */
const PAPER = "#FFFFFF";
/**
 * ⚠️ THE PANEL IS INTERNATIONAL KLEIN BLUE, AND IT IS A TOKEN BECAUSE THE
 * HAND-OFF DEPENDS ON IT. Owner: *"when you reach the bottom of the second
 * section the blue from the right section should flood and cover the screen
 * like water and thats the transition to the 3rd section"*. Section three is
 * a full page of this colour, so the two read as one surface — and two
 * hard-coded hexes in two files drift by a digit and put a visible band
 * between them. `--landing-blue` is declared once in `app/globals.css`.
 *
 * ⛔ NOT Ripple blue (`#2563eb`), which this panel was for one round. That is
 * the PRODUCT's blue — every button and link in the app — and a marketing
 * ground is not the same job.
 */
const PANEL = "var(--landing-blue)";

/**
 * ⛔ ALL FOUR WORDS ARE WHITE, AND THE ALTERNATION IS GONE BECAUSE THE BLUE
 * PANEL KILLED IT — this is a measurement, not a preference.
 *
 * The words used to alternate Ripple blue and near-black on white, which the
 * owner asked for when the panel was white (*"some words come down as blue and
 * some black"*). Then: *"all the text stacking on top should be white since
 * the background is blue"*. On Klein `#002FA7` (relative luminance 0.0645):
 *
 *   · white  #FFFFFF -> 9.19:1  ✓ passes AAA at any size
 *   · ink    #0B1220 -> 1.24:1  ✗ effectively invisible
 *   · tint   #BFDBFE -> 6.51:1  ✓ passes, but reads as a faded white
 *
 * So the alternation is not a preference that was dropped, it is a
 * measurement: on this ground the second colour is either unreadable or looks
 * like a mistake. The progression through the four is carried by the
 * STRIKE-THROUGH instead, which says more than a colour change did.
 */
const WORD_ON_BLUE = PAPER;

/**
 * ═══ THE TYPE ══════════════════════════════════════════════════════════════
 * Owner, 2026-09-03, pointing at eindhovendesigndistrict.com: *"use this font
 * on this website instead for section 2"*, and then *"dont make it all caps
 * anymore"*.
 *
 * ⚠️ THIS SETTING HAS BEEN THROUGH FOUR ROUNDS AND THE HISTORY IS THE POINT,
 * because the obvious next move is to reach for another display face and it
 * has already been tried twice:
 *
 *   1. Inter `font-extrabold`, lower case — the first build.
 *   2. ANTON, caps, on a Druk-style reference (*"huge and all caps bold like
 *      this"*).
 *   3. Inter `font-black`, caps (*"use the old font I dont like this new
 *      font"*) — then *"this is so ugly"*, so Anton came back.
 *   4. Here. That Eindhoven site sets Helvetica Now Display Bold, which is
 *      Monotype, paid, and not on this machine or licensed for it. INTER is
 *      the closest free face to it — a neo-grotesque with the same upright
 *      skeleton — and it is already the site font, so this costs ZERO extra
 *      font bytes. Anton's `next/font` import, its `--font-block` variable
 *      and its `tailwind.config.ts` family are removed rather than left
 *      dangling: an unused webfont is a real download for a face nothing
 *      renders.
 *
 * ⛔ LOWER CASE, EXACTLY AS THE CATALOGUE STORES IT. No `text-transform` any
 * more; the keys hold "editing" / "warmup" / "posting" / "inspo" and that is
 * what renders, which is also what the owner first wrote them as.
 *
 * ⚠️ AND THAT IS WHY THE MASK NEEDS PADDING AGAIN. Capitals have no
 * descenders, which is what made a 0.82 line box safe in round 3. Lower case
 * puts a tail under "editing", "posting" and "inspo", so the slot each word is
 * clipped to has to be TALLER than the line spacing — see `StackedWord`.
 *
 * ⛔ ONE SIZE, AND IT MEASURES THE PANEL — NOT THE VIEWPORT.
 *
 * ⬅️ IT USED TO BE TWO `vw` CLAMPS, one below `md` and one above, because "vw
 * is the viewport and the panel is not" and no single viewport-relative number
 * served both. That was always a fit by hand, and it broke the moment the
 * panel's insets changed. Measured, after the stack moved onto the page's
 * `--landing-edge` axis:
 *
 *   avail = panelWidth - ps - pe
 *         = V/2 - 40 - (V - 1240)/2
 *         = 580px  — CONSTANT for every viewport wider than the container cap
 *
 * because `--landing-edge` grew at V/2 and cancelled the panel's own growth.
 * Meanwhile `10.5vw` kept growing. "warmup" is the widest word at 3.735em, so
 * it needed 0.391V and overflowed once V > ~1484px: 14px of slack at 1440,
 * 47px OVER at 1600, 75px at 1920. That is the clipped "warmu|" the owner saw,
 * and the hard vertical edge beside it was `overflow-hidden` on the slot
 * cutting the strike-through along with the glyph.
 *
 * ⚠️ THAT INSET IS GONE NOW (the stack is flush LEFT, so it has no right edge
 * to align), which removes THAT arithmetic but not the lesson: any change to
 * the panel's padding moves the width the type has to fit, and a `vw` clamp
 * cannot see it.
 *
 * `cqw` is 1% of the PANEL's content box (the panel declares
 * `container-type: inline-size`), so the type now measures the one width it is
 * allowed to occupy and the whole class of bug goes away — including at widths
 * nobody thought to check. 26cqw puts "warmup" at ~97% of the available width
 * at every size; the `clamp` floor and ceiling are only there to stop absurd
 * extremes.
 *
 * ⚠️ RE-DERIVE 26, DO NOT NUDGE IT. The widest word's advance is 3.72em
 * (measured: "warmup" 566px at 151px), so the bound is 100/3.72 = 26.9cqw.
 * Change the words, the face or the tracking and that number moves.
 */
// 2026-09-03, owner on a ~2000px screen: "the words are too big on this
// screen" — at the old 11rem cap the four lines filled the whole panel and no
// longer read as a bottom-left block. 22cqw keeps "warmup" inside the box at
// every width (bound is 26.9cqw), and 8.5rem is the ceiling on wide screens.
const WORD_TYPE_CLASS = "text-[clamp(2.4rem,min(22cqw,10svh),8.5rem)] md:text-[clamp(2.4rem,22cqw,8.5rem)]";
/**
 * Owner: line spacing around 0.9. This is the LINE SPACING, not the box the
 * word is clipped to — `StackedWord` explains why those are two numbers now.
 */
const WORD_LEADING = 0.9;
/**
 * The slack under the baseline, for the descenders in "editing", "posting"
 * and "inspo" plus the settle (a word overshoots its slot by 8% and is shoved
 * up to 5% further when the next one lands on it).
 */
const WORD_TAIL = "0.24em";

/* ─────────────────────────────────────────────────────────────────────────── */

export function WordStack() {
  const t = useEditorT("landing");
  const trackRef = useRef<HTMLElement | null>(null);
  const prefersReduced = useReducedMotion();

  /**
   * ⚠️ THE REDUCED-MOTION BRANCH IS CHOSEN AFTER MOUNT, ON PURPOSE. The server
   * cannot know the visitor's media query, so rendering the static branch
   * during SSR and the animated one after hydration is a mismatch React warns
   * about and then discards. The animated markup is the SSR output; a
   * reduced-motion visitor swaps to the static one on their first frame.
   */
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  /**
   * ═══ THE STAGE'S GEOMETRY, FOR WHATEVER DRAWS THE WATER ══════════════════
   * A fluid simulation needs pixels, not percentages: where the seam is, how
   * big the stage is, which way the panels are arranged, and what the device
   * pixel ratio is. `FloodGeometry` is that, remeasured on resize.
   *
   * ⚠️ `null` UNTIL MEASURED, AND THE RENDERER MUST HONOUR THAT. There is no
   * sensible default — guessing 50% of an unknown width puts the seam in the
   * wrong place for one frame on every load, which on a section whose whole
   * point is a boundary is the one frame you would notice.
   *
   * ⚠️ A `ResizeObserver`, NOT A `resize` LISTENER. The stage's height is
   * `100svh - var(--nav-height)`, and on mobile Safari `svh` changes when the
   * URL bar retracts WITHOUT firing `resize`. The observer sees it; the event
   * does not.
   */
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [geometry, setGeometry] = useState<FloodGeometry | null>(null);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      const { width, height } = stage.getBoundingClientRect();
      if (width === 0 || height === 0) return;
      // The same breakpoint Tailwind's `md:` uses, and the same one that
      // decides whether the panels sit side by side or stacked.
      const stacked = window.innerWidth < 768;
      setGeometry({
        width,
        height,
        seamX: stacked ? width : width / 2,
        seamY: stacked ? height * WORD_STACK_SEAM.yMobile : height,
        stacked,
        dpr: window.devicePixelRatio || 1,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);
  // ⚠️ ABOVE THE REDUCED-MOTION EARLY RETURN, BECAUSE HOOKS ARE (see the
  // note on `sinkY`). The stop hook caught it below the return: "Rendered
  // fewer hooks than expected" once `reduced` flipped after mount.
  // Paint only once pinned: the stage's opacity follows its own pin, read
  // from its rect on scroll (the same watcher `BrandRibbon` uses).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let nav = 56;
    let pinned: boolean | null = null;
    const readNav = () => {
      const v = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--nav-height"),
      );
      if (Number.isFinite(v)) nav = v;
    };
    const sync = () => {
      const next = stage.getBoundingClientRect().top <= nav + 1;
      if (next === pinned) return;
      pinned = next;
      stage.style.opacity = next ? "1" : "0";
    };
    const onResize = () => {
      readNav();
      sync();
    };
    readNav();
    sync();
    window.addEventListener("scroll", sync, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", sync);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const still = mounted && prefersReduced === true;

  const { scrollYProgress } = useScroll({
    target: trackRef,
    offset: ["start start", "end end"],
  });

  /**
   * ⚠️ A REAL `MotionValue`, AND AN EARLIER DRAFT'S BUG. The reduced-motion
   * branch needs a value that never moves, and the obvious shortcut —
   * `{ get: () => 1 } as unknown as MotionValue<number>` — TYPE-CHECKS AND
   * THEN THROWS: `useTransform` SUBSCRIBES to what it is given, and a stub
   * with no `on`/`attach` takes the whole section down. The screenshot pass
   * caught it as `#word-stack` simply not existing under
   * `prefers-reduced-motion`.
   *
   * 0.999 rather than 1: several scene transforms declare input ranges whose
   * last stop sits just short of 1, so this keeps every scene strictly inside
   * its own range instead of relying on clamping at the edge.
   *
   * It is created unconditionally, above the early return, because hooks are.
   */
  const frozen = useMotionValue(0.999);

  /**
   * ⚠️ TWO TIMELINES OUT OF ONE TRACK — AND THE FIRST ONE PAUSES. Since
   * 2026-09-04 `contentProgress` holds still across the three interlude
   * windows (`WORD_STACK_INTERLUDES`), so the words and the footage freeze
   * while the dark water is up and carry on from the same value after it.
   * The last viewport of the 500svh track
   * belongs to the flood, so the words and the scenes run on `contentScroll`
   * (the first 80% re-mapped to a full 0..1) and the flood runs on `flood`
   * (the last 20%, likewise). Without the split, adding the flood would have
   * stretched every word landing across it — the same animation, 25% slower,
   * with the last word arriving mid-flood.
   */
  const contentScroll = useTransform(scrollYProgress, contentProgress);
  const flood = useTransform(scrollYProgress, floodProgress);
  /**
   * ⚠️ HOISTED ABOVE THE REDUCED-MOTION EARLY RETURN, BECAUSE HOOKS ARE. These
   * two were written inline in the animated branch's JSX, which puts a
   * `useTransform` call AFTER a conditional `return` — the Rules of Hooks
   * violation that `next build` fails on, and one that would also have
   * changed the hook count the first time a visitor's media query flipped.
   */
  // ⬅️ THE SCENE NO LONGER FADES OUT. Owner, 2026-09-03: *"Right now the
  // phone is fading after posting is getting crossed out in section 2. Don't
  // make it fade."* The last scene's phone stays until `Phone3D` lifts it off
  // the panel during the flood (see `WORD_STACK_FLOOD.flight`).
  /**
   * The last beat of the exit. Owner: *"from the second section to the third
   * the words in the second section should be cleared"*, and on how: *"like as
   * you scroll from second to 3rd the words should fade or something"*.
   *
   * ⛔ ON THE LIST, NOT PER WORD, and mapped from scroll rather than played:
   * see `wordsClearOpacity`. One composited layer, and scrolling back up
   * brings the stack straight back.
   *
   * ⚠️ AND IT RUNS ONLY AFTER THE WATER HAS COVERED THE SCREEN. Owner: *"the
   * wave should start first and blue should cover the screen before the text
   * fades"*. The words are `z-20` and the flood `z-10`, so they ride ON the
   * water the whole way across and are still there when it arrives — which is
   * the point of a flood having something to flood.
   */
  const wordsClear = useTransform(flood, wordsClearOpacity);

  const words = WORD_STACK_WORDS.map(({ key }) => ({
    // i18n: the four words ARE copy and are translated in all five locales —
    // see the `wordStack.*` block in lib/i18n/en/landing/page.ts. They are
    // stored lower case and shouted by CSS; see the type docblock.
    text: t(`wordStack.${key}`),
  }));

  /* ═══ REDUCED MOTION ══════════════════════════════════════════════════════
     Owner asked for a scroll effect; a visitor who has asked their operating
     system for no motion gets the same four ideas with no motion at all.

     ⛔ NOT "the same section with the animations switched off". A pinned
     400svh track whose contents never change is four blank viewports of
     scrolling, which is worse than the animation it replaces. The track, the
     pin and the cross-fade all go: each word sits on its own blue panel beside
     its own scene, at rest. Nothing is hidden and nothing is skipped — the
     three passed words arrive already crossed out, which is the END STATE of
     the animation rather than an omission of it. */
  if (still) {
    /*
     * ⛔ ONE COMPOSED FRAME, AT FULL HEIGHT, NOT A LIST OF FOUR.
     *
     * ⬅️ WHAT THIS REPLACED, AND WHY IT WAS WRONG. The old branch de-pinned
     * into normal flow and emitted one `<li>` per word: four stacked rows,
     * each a half-height scene beside a half-height word. It was written to
     * avoid "four blank viewports of scrolling", which is a real concern, but
     * it traded that for a section that was BROKEN rather than merely still —
     * a phone floating in a short box, `warmup` clipped off the right edge,
     * and an L-shaped white block against the blue. A reduced-motion visitor
     * is asking for no MOTION, not for a different and worse layout.
     *
     * What they get instead is exactly the animated stage's LAST FRAME: the
     * same 50/50 split at the same height, the final scene at rest on the
     * left, and the finished stack on the right with the first three words
     * already crossed out. Nothing is hidden and nothing is skipped — this IS
     * the end state of the animation, held. It is also one viewport rather
     * than four, so the "blank scrolling" objection is answered better than
     * the list answered it.
     *
     * ⚠️ IT SHARES THE ANIMATED BRANCH'S MARKUP AND TOKENS ON PURPOSE — the
     * same panel classes, the same `--landing-edge` axis, the same
     * `StrikeableWord`, the same `WORD_TYPE_CLASS`. That is what stops the two
     * branches drifting until one of them is the broken one nobody looks at.
     */
    return (
      <section
        id="word-stack"
        aria-labelledby="word-stack-heading"
        style={{ background: PANEL }}
      >
        <div
          data-landing-vh-pane=""
          className="flex w-full flex-col md:flex-row"
          style={{ height: "calc(100svh - var(--nav-height))" }}
        >
          <div
            className="relative h-[50vh] supports-[height:1svh]:h-[50svh] w-full shrink-0 md:h-full md:supports-[height:1svh]:h-full md:w-1/2"
            style={{ background: PAPER }}
          >
            {/* A frozen MotionValue: the scenes take one, and at a fixed value
                each renders its own finished state with nothing running. */}
          </div>
          {/* Same panel as the animated branch, same anchoring, same query
              container — see the notes there. Sharing the shape is what stops
              the two drifting until one of them is the broken one. */}
          <div
            className="relative flex w-full flex-1 items-end pb-[5vh] supports-[height:1svh]:pb-[5svh] pe-5 ps-5 md:h-full md:w-1/2 md:pb-[6vh] md:supports-[height:1svh]:pb-[6svh] md:pe-10 md:ps-10"
            style={{ background: PANEL }}
          >
            <h2 id="word-stack-heading" className="sr-only">
              {t("wordStack.heading")}
            </h2>
            {/* Same block position and same query container as the animated
                branch — see the note there. */}
            <ol
              className="ms-auto flex w-[88%] flex-col-reverse text-end md:w-full"
              style={{ containerType: "inline-size" }}
            >
              {words.map((word, i) => (
                <li
                  key={word.text}
                  className={WORD_TYPE_CLASS}
                  style={{
                    lineHeight: WORD_LEADING,
                    paddingBottom: WORD_TAIL,
                    marginBottom: `-${WORD_TAIL}`,
                  }}
                >
                  <span
                    className="block font-extrabold"
                    style={{
                      letterSpacing: "-0.035em",
                      color: WORD_ON_BLUE,
                    }}
                  >
                    {/* `wordStrike(1, i)` is the strike each word carries at
                        the END of the timeline, so the word that landed last
                        is the one still uncrossed — the same rule the
                        animation ends on, read off the same function. */}
                    <StrikeableWord text={word.text} strike={wordStrike(1, i)} />
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>
        {/* ═══ THE INTERLUDES, STILL ═══════════════════════════════════════
            The animated branch fills the PHONE'S screen with dark water three
            times and draws a paragraph on it (`InterludeScreen`, Phone3D.tsx).
            A reduced-motion visitor gets no phone canvas at all, so they get
            the same three paragraphs as static navy panels — the water and
            the text as end states, no rise, no drain. Owner: *"a dark
            overlay… with the paragraph in white text over it"*. Same ground
            (`--loud`), same type, same measure. */}
        {WORD_STACK_INTERLUDES.map(({ key }, k) => (
          <div
            key={key}
            className="relative py-[18vh] supports-[height:1svh]:py-[18svh]"
            style={{ background: "var(--loud)", color: "var(--loud-text)" }}
          >
            {/* The same nav anchors as the animated branch, but this branch has
                no track and no progress: the paragraph is simply HERE, so the
                anchor sits at the top of its own panel. `relative` positions
                them and creates no stacking context (`z-index: auto`).

                ⚠️ ONE PIXEL APART, AND THAT PIXEL IS THE ONLY REASON THE RIGHT
                LINK LIGHTS. Two of these (Auto-posting and Auto-warmup) point
                at the SAME paragraph, which the animated branch tells apart by
                58px of track. This branch has no track, so stacked at `top-0`
                they were coincident and the nav's observer — which marks the
                target nearest its own resting position — could only ever pick
                the first in array order: clicking Auto-warmup lit Auto-posting.
                An index pixel is the smallest separation that makes them
                distinguishable, and it is correct in BOTH directions, because
                whichever one you clicked is the one resting at exactly its
                `scroll-margin-top` while its neighbour sits 1px off. It is
                zero-size and `pointer-events-none`, so a pixel of `top`
                changes nothing anyone can see. */}
            {WORD_STACK_NAV_ANCHORS.filter((a) => a.interlude === k).map((a, i) => (
              <span
                key={a.id}
                id={a.id}
                data-landing-anchor
                aria-hidden="true"
                className="pointer-events-none absolute start-0 block h-0 w-0"
                style={{ top: `${i}px` }}
              />
            ))}
            <div className="landing-container">
              <h3 className="font-extrabold tracking-tight text-[clamp(2rem,3.4vw,3.2rem)] leading-[1.05]">
                {t(`wordStack.interlude.${key}.heading`)}
              </h3>
              <p className="mt-5 max-w-[46ch] text-[clamp(1.05rem,1.35vw,1.3rem)] leading-relaxed">
                {t(`wordStack.interlude.${key}.body`)}
              </p>
            </div>
          </div>
        ))}
      </section>
    );
  }

  return (
    <section
      id="word-stack"
      ref={trackRef}
      aria-labelledby="word-stack-heading"
      className="relative z-0 isolate"
      /* ⚠️ `isolate` + `z-0` GIVE THIS SECTION ITS OWN STACKING CONTEXT, and
         that is for the hand-off, not for tidiness. Section three overlaps its
         pinned frame onto this one's plain-blue tail with a negative top
         margin. Without a stacking context here, this section's own `z-10`
         flood and `z-20` word panel compete in the ROOT context and paint OVER
         the ribbon during that overlap. Isolated, everything inside is
         confined and the later sibling wins, which is what the overlap needs.

         ⛔ DO NOT RAISE THIS ABOVE `z-0`. */
      // ⛔ NO `scroll-snap-align` HERE. The page is a `y proximity` snap
      // container for the typeform stage below; a second opt-in would make
      // this section compete with it for the same gesture.
      // ⚠️ THE TRACK'S OWN GROUND IS THE BLUE, NOT WHITE. The pinned stage
      // covers the viewport, so this is only ever seen in the 56px strip
      // behind the fixed nav and for the instant the stage unpins at the very
      // bottom. Both of those moments are AFTER the flood, so white there is
      // the one visible seam between this section and the blue one below it.
      data-landing-vh-track=""
      style={{
        /* ⚠️ TRANSPARENT, NOT `PANEL`. This track overlaps the statement's tail
           by one frame (see `marginTop`); a background here painted blue over
           that tail before the stage was pinned — measured as a whole-frame
           change on the pin. The panels are on the stage. */
        height: `${WORD_STACK_TRACK_VH}svh`,
        /* ⚠️ THE STANDARD HAND-OFF OVERLAP. Owner, on the statement→stack
           seam: *"The frame isn't really frozen. You need to freeze the frame
           so it's seamless."* This section starts one pinned frame BEFORE the
           statement's track ends, on its plain white/blue tail, and its stage
           paints nothing until it is pinned (see the watcher on `stageRef`),
           so the two grounds are the same pixels across the pin and the only
           thing that moves is the 3D phone, then the words. */
        marginTop: "calc(var(--nav-height) - 100svh)",
      }}
    >
      <InterludeAnchors />
      <div
        ref={stageRef}
        data-word-stack-stage=""
        className="sticky overflow-hidden"
        style={{
          top: "var(--nav-height)",
          height: "calc(100svh - var(--nav-height))",
          opacity: 0,
        }}
      >
        {/* ⚠️ A TRUE 50/50 OF THE VIEWPORT, EDGE TO EDGE, WITH A HARD SEAM.
            Owner: *"there should be no margin and there should be a clear
            division from left and right section"*.

            So there is no `max-w` column here, no `mx-auto`, no gutter and no
            border between the halves — the division IS the colour change, and
            a 1px rule or a gap would only soften the one thing he asked to be
            clear. An earlier build put both halves inside the same 1180px
            column the rest of the page uses, which on a 1440 display left
            130px of white down each edge and made a full-viewport section read
            as a boxed figure.

            Below `md` it stacks: the white scene panel above at a capped
            height, the blue word panel filling the rest, both in one viewport
            and still edge to edge. */}
        <div className="flex h-full w-full flex-col md:flex-row">
          {/* ── LEFT PANEL, WHITE: one container, four scenes, cross-faded in
                 step with the landings. Owner: *"there can be margin in the
                 left section with the animations and stuff"* — so this half
                 alone is allowed an inset, which `SceneLayer` carries. ── */}
          <motion.div
            className="relative z-0 h-[50vh] supports-[height:1svh]:h-[50svh] w-full shrink-0 md:h-full md:supports-[height:1svh]:h-full md:w-[var(--seam-white)]"
            /* The white runs to `x + amplitude`, UNDER the crest band, so the
               crest's troughs show white and never a strip of nothing. Owner:
               *"it looks like just two bumps… the trough is filled in"*. */
            style={{ background: PAPER, "--seam-white": `${(WORD_STACK_SEAM.x + WORD_STACK_SEAM.amplitude) * 100}%` } as React.CSSProperties}
          >
            <motion.div
              className="absolute inset-0"
              // The scene SINKS as the water reaches it, rather than simply
              // being painted over. Transform only: the flood layer above is
              // opaque, so this is the last thing the visitor sees of it.
              style={{
                willChange: "transform, opacity",
              }}
            >
              {/* ⬅️ THE FOUR DOM SCENES ARE GONE. Owner, 2026-09-03: *"Use this
                  video on the phone instead of all the animations and stuff
                  you've generated."* The phone on this panel is the one real
                  3D phone (`Phone3D`), parked on THIS box — the same well the
                  scenes used (82% of the panel's height, the Air's aspect,
                  centred) — with the owner's screen recording scrubbed by
                  scroll (`videoTimeForProgress`). This box is empty on
                  purpose: it is the rect the 3D phone measures and lands on. */}
              <div className="flex h-full w-full items-center justify-center pt-20 md:pt-0">
                <div className="flex h-[82%] max-h-full w-full items-center justify-center">
                  <div data-scene-phone="" className="h-full max-h-full">
                    <div
                      className="h-full max-h-full w-auto max-w-full"
                      style={{ aspectRatio: "7.55 / 15.62", height: "100%" }}
                    />
                  </div>
                </div>
              </div>
            </motion.div>
          </motion.div>

          {/* ── THE FLOOD. It sits ABOVE the white panel and BELOW the blue
                 one (z-10 against z-0 and z-20), which is the whole trick: it
                 sweeps in from the seam, is invisible while it is over the
                 blue half because it IS that blue, and emerges over the white
                 half without ever painting over the words. ── */}
          {/* ═══ THE FLOOD SLOT ═══════════════════════════════════════════
                 Between the panels (`z-0`) and the words (`z-20`), so whatever
                 draws the water is over the white half and under the type. A
                 full-section canvas drops in here unchanged.

                 ═══ THE SLOT HOLDS THE SIDE WAVE, BY RULING ═══════════════
                 Owner, 2026-09-03, after being shown the two renderers that
                 replaced it: *"honestly revert back to the side wave thing"*.

                 THE HISTORY, so nobody re-litigates it a fourth time. This
                 slot has held three things:

                   1. THE SIDE WAVE (b021fda07, refined in 1de7e05c2) — a
                      vertical liquid front advancing across the white panel
                      from the right, three layered crest paths drifting past
                      each other at different rates, a soft feather ahead of
                      them and a stroked highlight on the leading edge. Below
                      `md`, the same front coming up from the bottom, because
                      that is where the blue actually is. Pure transform.
                   2. A SINGLE LEVELLING BODY (8a7af4ee7) — one closed shape
                      whose `d` was rebuilt every frame so it could flatten.
                   3. A REAL 2D FLUID (`LiquidFlood`, 5c8f87e16) — a dam
                      break with a solver.

                 Each replaced the one before it because the owner rejected
                 it. He then rejected 2 and 3 as well, and asked for 1 back.
                 So this is not "the placeholder still being here": it is the
                 chosen renderer, restored deliberately.

                 ⚠️ `LiquidFlood` AND `flood-contract.ts` STAY IN THE REPO,
                 UNMOUNTED. A replacement renderer is being built against the
                 same `FloodRendererProps` slot, and the contract is the only
                 thing the two sides ever share — this file owns the scroll,
                 the panels and the stacking order and knows nothing about how
                 the water is drawn. Swapping the renderer is one import and
                 one line here.

                 ⛔ THE RIGHT PANEL STAYS SOLID. It is a plain `background` on
                 the panel below, and it must remain one for THIS renderer: the
                 side wave sweeps ACROSS a panel it never paints, so fading the
                 panel's ground under it would open a hole in the section for
                 the whole run-up before the front arrives. (The fade that was
                 briefly here belonged to the fluid, which collapses the
                 rectangle itself and needed it out of the way.) */}
          <FloodLayer progress={flood} geometry={geometry} />

          {/* ── RIGHT PANEL, BLUE: the stack, in its BOTTOM-RIGHT corner,
                 PILING UPWARD. Owner: *"the text should stack from the bottom
                 up and on the far right bottom my bad"*.

              ⚠️ `flex-col-reverse` IS THE WHOLE MECHANISM, AND IT IS NOT A
              REORDERING OF THE CONTENT. The `<li>`s stay in the owner's order
              in the DOM — editing, warmup, posting, inspo — so a screen reader
              and the page source still read the pipeline forwards. What
              reverses is only which end of the column each one is PAINTED at,
              so the first word lands lowest and every later one lands on top
              of the pile.

              ⛔ AND THAT IS WHAT FINALLY MAKES THE PHYSICS RIGHT. Piling
              DOWNWARD meant each new word landed UNDER the ones already
              there, which is not a thing that happens; the impact shove in
              `wordOffsetPercent` was pushing the pile the wrong way too. Now a
              block lands on the top of the stack and drives the ones beneath
              it down, which is what the shove was always modelling.

              `items-end` is the bottom edge. ⬅️ `text-end` → `text-start` → `text-end`
              again (owner, 2026-09-03 19:57: "I mean right bottom, like what it
              was before") — the block is right-aligned at the panel's end inset.
              on 2026-09-03 — owner: *"fix the text alignment to the bottom
              left"* — so the pile is flush LEFT now, and this note's old
              "far right" reading is superseded. See the long note at the
              panel's own className.

              ⚠️ EVERY SLOT IS RESERVED FROM THE FIRST FRAME. The four `<li>`s
              are always in the layout at full height and only their TRANSFORM
              and OPACITY change, so the stack never reflows mid-scroll — the
              one thing that would guarantee dropped frames on a 500svh
              track. ── */}
          <div
            /* ⛔ NOT A `max-w` COLUMN. The panel stays edge to edge (owner:
               *"there should be no margin and there should be a clear division
               from left and right section"*); only the TYPE inside it is
               inset, which is all an axis is.

               ═══ BOTTOM-**LEFT**, FLUSH LEFT ═══════════════════════════════
               Owner, 2026-09-03: *"fix the text alignment to the bottom left"*
               — his screenshot showed the words set flush RIGHT with a ragged
               left edge and a field of empty blue beside it.

               ⬅️ THIS REPLACES BOTTOM-RIGHT, which was itself an owner ruling
               (*"the text should stack from the bottom up and on the far right
               bottom my bad"*). Both are recorded because the next person to
               read this will otherwise "restore" the older one.

               ⚠️ AND THE `--landing-edge` INSET WENT WITH IT, WHICH IS NOT A
               REGRESSION OF D2/D4. That axis existed to put the stack's RIGHT
               edge on the page's content edge, the one the footer and the
               pricing column share. Flush-left type has no meaningful right
               edge to align — it is ragged by definition — so aligning it
               would be aligning nothing.

               What the type aligns to now is real: `ps-5 md:ps-10` is the SAME
               inset `SceneLayer` uses on the other half, so both halves stand
               the same distance from the seam that divides them. The end inset
               matches it, so the words can never reach the panel's far edge.

               ⚠️ `ps-`/`pe-` AND `text-start` ARE LOGICAL. "Bottom left" is
               bottom RIGHT for an Urdu reader, which is what the mirrored
               layout should do — the stack sits on the side the language
               starts from. Nothing here names a physical side.

               ⛔ THE QUERY CONTAINER IS THE `<ol>`, NOT THIS PANEL — see the
               note there. `cqw` must measure the box the words are SET in, and
               below `md` that box is narrower than the panel. */
            className="relative z-20 flex w-full flex-1 items-end pb-[5vh] supports-[height:1svh]:pb-[5svh] pe-5 ps-5 md:h-full md:w-[var(--seam-panel)] md:pb-[6vh] md:supports-[height:1svh]:pb-[6svh] md:pe-10 md:ps-10"
            /* The panel starts at `x + amplitude`, behind the crest's troughs
               (see WORD_STACK_SEAM): the blue's visible left edge is the crest
               drawn by `FloodLayer`, never this box's straight edge. */
            style={{ background: PANEL, "--seam-panel": `${(1 - WORD_STACK_SEAM.x - WORD_STACK_SEAM.amplitude) * 100}%` } as React.CSSProperties}
          >
            {/* ⬅️ ══ THE HEADING IS `sr-only` AGAIN, AND THAT IS A RULING ══════
                Audit item D3 asked for it to be visible — small, on the axis,
                above the stack — on the reasoning that four bare words with no
                sentence naming them read as a graphic rather than as a claim.
                It shipped that way for one round. Owner, looking at it: *"what
                did you do? remove the small text"*.

                So the section keeps its accessible name and shows nothing: the
                `<h2>` stays here, stays this section's `aria-labelledby`
                target, and stays translated in five locales — a screen reader
                still hears what the four words are. It is only the VISIBLE
                kicker that is gone.

                ⛔ DO NOT RE-RAISE D3. It has been tried and rejected on sight. */}
            <h2 id="word-stack-heading" className="sr-only">
              {t("wordStack.heading")}
            </h2>
            {/* ═══ THE BLOCK SITS ON THE RIGHT; THE TEXT INSIDE IT IS FLUSH
                   LEFT ══════════════════════════════════════════════════════
                Owner, on the frame after the flood has made the whole viewport
                blue: *"this should be on the right"*.

                ⚠️ TWO DIFFERENT THINGS, AND THE PREVIOUS ROUND ONLY DID ONE.
                *"fix the text alignment to the bottom left"* was about the
                SETTING — the words were ragged-left and are now flush-left.
                This is about the BLOCK'S POSITION: wherever the words are set,
                the pile belongs on the right of the screen.

                At `md` and up that was already true and needed nothing: the
                panel IS the right half, so the block occupies it and the text
                runs flush-left from the seam. Measured through the whole flood
                at 1440, 1728 and 1920 — the words never move, because nothing
                about this element is animated.

                ⛔ BELOW `md` IT WAS NOT TRUE, and that is the frame he was
                looking at. The layout stacks there (blue underneath, no right
                half), so the panel is the FULL width and the pile ran from the
                viewport's left edge — on a split screen the white scene above
                hides that, and the moment the flood makes everything blue the
                block is simply on the left. `w-[88%] ms-auto` gives it a right
                half of its own.

                ⚠️ `container-type` MOVED HERE FROM THE PANEL WITH IT. `cqw`
                has to measure the box the words are SET in; leaving it on the
                panel would size them to 335px and lay them out in 295px, which
                is the clipping bug from two rounds ago rebuilt from the other
                side.

                `ms-auto` and `text-start` are logical: this is the side the
                language ENDS on, so an Urdu reader gets the mirror. */}
            <motion.ol
              className="ms-auto flex w-[88%] flex-col-reverse text-end md:w-full"
              style={{
                opacity: wordsClear,
                willChange: "opacity",
                containerType: "inline-size",
              }}
            >
              {words.map((word, i) => (
                <StackedWord
                  key={word.text}
                  index={i}
                  text={word.text}
                  progress={contentScroll}
                  compact={geometry?.stacked ?? false}
                />
              ))}
            </motion.ol>
          </div>
        </div>
      </div>
      {/* ═══ THE INTERLUDES ══════════════════════════════════════════════
          ⬅️ THE VIEWPORT OVERLAY IS GONE. Owner, 2026-09-04: *"this should be
          on the phone not a separate overlay, these feature paragraphs should
          be on the phone"*. Three times in the word section the PHONE'S OWN
          SCREEN fills with dark water from its floor and the paragraph sits
          on it; `contentProgress` plateaus across each window so the words,
          the strikes and the footage all HOLD while the water is up. The
          water and the type are painted into the screen texture by
          `InterludeScreen` in Phone3D.tsx; nothing here is covered.

          What stays in the DOM is the copy itself, for a screen reader and
          for anyone the WebGL phone never reaches: canvas text is invisible
          to both. Visually hidden, in the scroll order the phone plays them.
       */}
      <div className="sr-only">
        {WORD_STACK_INTERLUDES.map(({ key }) => (
          <div key={key}>
            <h3>{t(`wordStack.interlude.${key}.heading`)}</h3>
            <p>{t(`wordStack.interlude.${key}.body`)}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ─── One word ────────────────────────────────────────────────────────────── */

/**
 * The word plus the rule that crosses it out. Shared by the animated and the
 * reduced-motion branches so there is one piece of markup to keep in step.
 *
 * Owner, 2026-09-03: *"as you scroll and it moves onto the next word in the
 * second section it should get crossed out"*.
 *
 * ⚠️ `scaleX`, NOT A WIDTH. The rule is full width from the first frame and is
 * squashed to nothing; growing a `width` would lay the line out again on every
 * scroll frame, which is the one thing a 400svh scrubbed section cannot
 * afford. Where it grows FROM is set in `app/globals.css` on
 * `[data-word-strike]`, not inline, so an RTL reader gets a line that draws
 * from the start of the word rather than backwards into it — an inline
 * `transformOrigin` would beat the `[dir="rtl"]` override.
 *
 * ⛔ NOT `text-decoration: line-through`. It cannot be animated, its thickness
 * is at the font's discretion, and at this size the browser's rule is a
 * hairline lost against 200px of white capital.
 */
function StrikeableWord({
  text,
  strike,
}: {
  text: string;
  strike: number | MotionValue<number>;
}) {
  return (
    <span className="relative inline-block align-top">
      {text}
      <motion.span
        data-word-strike
        aria-hidden="true"
        // ⚠️ 0.5em, MEASURED, NOT CENTRED ON THE BOX. In a 0.9em line box
        // Inter's baseline sits about 0.815em down and its x-height is about
        // 0.52em, so the middle of the lower-case letterforms is near 0.55em
        // — not 0.45em, which is where "centre the rule in its box" would put
        // it. The first pass used 0.4em and the capture showed the line
        // cutting across the TOP of the x-height rather than through it.
        className="pointer-events-none absolute inset-x-0 top-[0.5em] block h-[0.075em]"
        style={{
          background: WORD_ON_BLUE,
          scaleX: strike,
          willChange: "transform",
        }}
      />
    </span>
  );
}

/**
 * Split out because it owns three `useTransform` calls, and a hook inside a
 * `.map()` callback breaks the Rules of Hooks — an error, not a warning, in
 * this repo's `next build`.
 */
function StackedWord({
  index,
  text,
  progress,
  compact,
}: {
  index: number;
  text: string;
  progress: MotionValue<number>;
  compact: boolean;
}) {
  // A phone screen occupies the whole width on mobile. Name the first feature
  // immediately so its separate blue panel never opens as a blank screen.
  const y = useTransform(progress, (p) => `${wordOffsetPercent(p, index)}%`);
  const opacity = useTransform(progress, (p) => wordOpacity(p, index));
  const strike = useTransform(progress, (p) => wordStrike(p, index));

  /**
   * ⛔ EVERY WORD IS CLIPPED TO ITS OWN LINE BOX, AND THIS IS THE FIX FOR A
   * DEFECT THE FIRST SCREENSHOT PASS CAUGHT IMMEDIATELY.
   *
   * Without the mask a falling word starts about 1.3 line heights above its
   * own slot — which is exactly where the word ABOVE it is already sitting.
   * At a third of the way through the track the 1440 capture showed "editing"
   * and "warmup" printed on top of each other, one blue and one grey,
   * unreadable. Four words passing THROUGH each other is the opposite of
   * stacking.
   *
   * With `overflow: hidden` on the slot the overlap cannot happen at all: a
   * word rises into view from behind the line above it and can never be drawn
   * outside its own row. It also gives the drop a hard edge to arrive at,
   * which is what makes it read as landing rather than as fading in.
   *
   * ═══ THE BOX IS TALLER THAN THE LINE SPACING, AND THE MARGIN IS EXACTLY
   *     THE DIFFERENCE ═══════════════════════════════════════════════════
   * Three numbers, and getting the relationship between them wrong has broken
   * this section twice:
   *
   *   line-height     0.9em   — the spacing the owner asked for
   *   padding-bottom  0.24em  — descender room + the settle
   *   margin-bottom  -0.24em  — cancels the padding, so spacing stays 0.9em
   *
   * ⛔ THE NEGATIVE MARGIN MAY NEVER EXCEED THE PADDING. The first attempt at
   * this mask set `line-height: 1.25` with `margin-bottom: -0.25em`, eating a
   * quarter of an em of the LINE BOX itself — so two slots overlapped where
   * their CONTENT lives, and a falling word painted straight into the row
   * above. The second capture showed "warmup" sitting in the descender of
   * "editing". Here the reclaimed strip is only the padding: a falling word is
   * clipped at exactly the previous line's content bottom and can never reach
   * its glyphs. What the two boxes do share is the descender zone, where one
   * word's tail and the next word's cap sit — which at 0.9 line spacing is
   * ordinary tight typography, not the bug.
   */
  return (
    <li
      className={`overflow-hidden ${WORD_TYPE_CLASS}`}
      style={{
        lineHeight: WORD_LEADING,
        paddingBottom: WORD_TAIL,
        // ⚠️ ON EVERY WORD, INCLUDING THE BOTTOM ONE. `flex-col-reverse`
        // paints the first `<li>` lowest, but flex reverses the MAIN AXIS
        // without moving which physical edge a margin sits on — so each item's
        // bottom margin still closes the gap between it and the item painted
        // beneath it. The bottom-most word has no neighbour there, and its
        // margin reclaims the tail strip against the panel's own `pb-` inset,
        // which is what keeps the stack's optical bottom edge where the
        // padding says it is rather than a quarter of an em above it.
        marginBottom: `-${WORD_TAIL}`,
      }}
    >
      <motion.span
        className="block font-extrabold"
        style={{
          letterSpacing: "-0.035em",
          color: WORD_ON_BLUE,
          y: compact && index === 0 ? 0 : y,
          opacity: compact && index === 0 ? 1 : opacity,
          willChange: "transform, opacity",
        }}
      >
        <StrikeableWord text={text} strike={strike} />
      </motion.span>
    </li>
  );
}

/* ─── One scene layer ─────────────────────────────────────────────────────── */

/* ─── The flood ───────────────────────────────────────────────────────────── */

/**
 * THE TRANSITION INTO SECTION THREE.
 *
 * Owner, 2026-09-03: *"when you reach the bottom of the second section the
 * blue from the right section should flood and cover the screen like water and
 * thats the transition to the 3rd section"*.
 *
 * ═══ THE STACKING ORDER IS THE WHOLE TRICK ═════════════════════════════════
 * This layer sits at `z-10`, ABOVE the white scene panel (`z-0`) and BELOW the
 * blue word panel (`z-20`). So it can be a plain full-viewport rectangle of
 * the panel colour that slides in from off-screen: while it is over the blue
 * half it is invisible, because it IS that blue; it becomes visible only as it
 * crosses the seam onto the white; and it never paints over the words, which
 * are above it. No clip-path against a moving boundary, no mask, no second
 * copy of the type.
 *
 * ═══ WHY THE EDGE IS TWO PATHS AND NOT ONE ═════════════════════════════════
 * One sine edge translating sideways reads as a piece of card being pushed
 * across the screen — the shape never changes, so the eye reads it as a rigid
 * object. Two crest sets of different amplitude and wavelength, sliding
 * ALONG the edge at different rates as the flood advances, never repeat the
 * same silhouette twice. Both are the same solid colour, so the overlap is
 * invisible and only the union — the leading edge — is ever seen.
 *
 * ⛔ TRANSFORM ONLY. The paths are static geometry; what moves is a
 * `translate` on each wave group and one on the body. Re-generating a `d`
 * attribute per frame would put path parsing on the scroll thread, which is
 * the one thing a scrubbed 500svh section cannot afford.
 *
 * ⚠️ TWO ORIENTATIONS, CHOSEN IN CSS AND NOT IN JAVASCRIPT. At `md` and up the
 * panels are side by side, so the water comes in from the side; below `md`
 * they are stacked with the blue underneath, so it comes up from the bottom —
 * owner: the same flood, from where the blue actually is. `hidden md:block`
 * and `md:hidden` pick between them, which means no `matchMedia`, no
 * hydration branch and no resize listener.
 */
function FloodLayer({ progress: flood }: FloodRendererProps) {
  /**
   * ⚠️ SPRING FIRST, THEN EASE. Owner: *"it needs to be fluid ... it must never
   * snap or jump"*.
   *
   * Two problems, two fixes, neither doing the other's job:
   *
   *   · Lenis delivers sub-pixel jitter on a slow trackpad drag and a large
   *     step on a fast flick. Bound straight to a transform, the front
   *     twitches at low speed and jumps at high speed. `useSpring` gives the
   *     water mass: it lags a sudden input and catches up smoothly, which is
   *     both what fixes the stutter and what a body of water actually does.
   *   · A LINEAR map of scroll to position makes the water advance at a
   *     constant rate, which water never does. `floodAdvance` is an
   *     ease-in-out cubic on top, and it finishes at `WORD_STACK_FLOOD.cover`
   *     rather than at 1 — that surplus is the word fade and the hand-off
   *     tail, which is what leaves a plain blue frame for the ribbon to
   *     descend onto.
   *
   * ⛔ AND IT STAYS REVERSIBLE. Everything below is a pure map of `flood`, so
   * scrolling back up runs the water back out; nothing latches.
   *
   * `restDelta` is small because the last fraction of a percent of travel is
   * the difference between "settled at full bleed" and "a hairline of white
   * down the edge of the viewport".
   */
  const smooth = useSpring(flood, {
    stiffness: 90,
    damping: 26,
    mass: 0.55,
    restDelta: 0.0005,
  });
  const advance = useTransform(smooth, floodAdvance);

  /**
   * ⛔ NOTHING IS DRAWN AT PROGRESS 0. Owner, on the frame before the
   * transition: *"also why is there already a corner poking out"*. The front
   * is parked off the trailing edge at rest, which should be enough on its
   * own — but this section sits above four viewports of scrolling, so a single
   * rounding error's worth of crest would be on screen that entire time. The
   * opacity ramp makes it structural instead of arithmetic: at 0 there is
   * provably no ink.
   */

  /**
   * The body travels from entirely off the trailing edge to entirely across.
   * The overshoot at each end is the crest band's own width, so the wave is
   * parked out of sight at rest and clears the far edge at the finish.
   */
  // ⬅️ THE BODY RESTS ON THE SEAM, NOT OFF SCREEN, AND IT IS NEVER INKED IN.
  // It used to start at 114% (fully off to the right) and fade in over the
  // first 0.8% of the advance, so the section's seam was a straight line and
  // the crest appeared from nowhere. Owner: *"Keep the wave still there. Don't
  // make it fade… the wave just continues."* Now the body sits at
  // `WORD_STACK_SEAM.x` with its crest reaching into the white for the whole
  // section, and the exit flood is that same crest sweeping left.
  const bodyX = useTransform(advance, [0, 1], [`${(WORD_STACK_SEAM.x + WORD_STACK_SEAM.amplitude) * 100}%`, "-20%"]);
  const bodyY = useTransform(advance, [0, 1], [`${(WORD_STACK_SEAM.yMobile + WORD_STACK_SEAM.amplitude) * 100}%`, "-20%"]);

  /**
   * ═══ ONE PATH, THREE CREST SETS, NO BOXES ═══════════════════════════════
   * Owner, on the previous build: *"the waves are being choppy"* — a hard
   * horizontal step two thirds down where two pieces of the front met.
   *
   * That version drew THREE SVG layers, each in its own box, each translated
   * vertically by its own drift. Measured on the page, one layer's box ended
   * at y=745 inside a 900px viewport, so below that line it contributed
   * nothing and the union's leading edge jumped ~58px sideways. Three finite
   * boxes at different offsets always have edges somewhere; overshoot only
   * moves the step.
   *
   * The drift lives in the PHASE now (`floodEdgePhase`), and the three crest
   * sets are three sine components inside ONE full-height curve. Same layered,
   * non-repeating silhouette; no joins to show. See the long note above
   * `floodEdgePath` in word-stack-motion.ts for the measurements.
   */
  const phase = useTransform(advance, floodEdgePhase);
  const edgeBody = useTransform(phase, (v) => floodEdgePath(v));
  const edgeLine = useTransform(phase, (v) => floodEdgeLine(v));

  /**
   * The crest band, drawn once and shared by both orientations. `viewBox` is
   * the generator's own 0..120 x 0..1000 space with `preserveAspectRatio
   * "none"`, so the same curve stretches to whatever box it is given — which
   * is what lets the vertical (desktop) and horizontal (phone) fronts be the
   * same geometry rotated, rather than two hand-tuned shapes that drift apart.
   */
  const crest = (
    <>
      <motion.path d={edgeBody} fill="var(--landing-blue)" />
      {/* ⛔ THE FEATHER IS A BLURRED COPY OF THE EDGE, NOT A RECTANGLE AHEAD
          OF IT. The previous build put a `linear-gradient(to right,
          transparent, color-mix(--landing-blue 22%), 62%)` band in front of
          the crests — and over the white panel a translucent blue composites
          to grey. Owner: the grey gradient scrim. It also had straight edges,
          so it announced the front as a rectangle a moment before the water
          arrived as a curve.

          Blurring the SAME path keeps the feather on the wave's own shape, and
          keeps it BLUE rather than grey, because it is the water's colour at
          low alpha rather than a gradient toward transparent. One extra path,
          one static filter, no per-frame cost beyond the `d` it already
          shares. */}
      <motion.path
        d={edgeBody}
        fill="var(--landing-blue)"
        opacity={0.22}
        style={{ filter: "blur(22px)", transform: "translateX(-1.6%)" }}
      />
      <motion.path d={edgeBody} fill="var(--landing-blue)" />
      {/* The crest line: a faint lighter stroke along the front, which is what
          makes a flat fill read as a surface catching light. It is the OPEN
          edge, never the closed body — see `floodEdgeLine`. */}
      <motion.path
        d={edgeLine}
        fill="none"
        stroke="rgba(255,255,255,0.22)"
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </>
  );

  return (
    <>
      {/* ── Side to side, at `md` and up ── */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-10 hidden md:block"
        style={{ x: bodyX, willChange: "transform" }}
      >
        <motion.svg
          className="absolute inset-y-0 h-full"
          style={{
            // rtl-physical-ok: the flood advances across the physical viewport,
            // and its own geometry is what these offsets address.
            right: "100%",
            width: `${WORD_STACK_SEAM.amplitude * 200}%`,
          }}
          viewBox="0 0 120 1000"
          preserveAspectRatio="none"
        >
          {crest}
        </motion.svg>
        <div
          className="absolute inset-y-0 start-0 w-[200%]"
          style={{ background: "var(--landing-blue)" }}
        />
      </motion.div>

      {/* ── Bottom to top, below `md`, where the blue panel is underneath ──
          Owner: the same flood, from where the blue actually is. `hidden
          md:block` and `md:hidden` pick between the two, which means no
          `matchMedia`, no hydration branch and no resize listener.

          ⚠️ THE SAME CURVE, TRANSPOSED — NOT A SECOND WAVE. `matrix(0 1 1 0 0
          0)` swaps the axes, so the generator's (x in 0..120, y in 0..1000)
          lands exactly on this viewBox's (x in 0..1000, y in 0..120). One
          geometry, so the phone's front cannot drift away from the desktop's
          when either is tuned.

          ⛔ NOT `rotate(-90 …)`. A rotation about the viewBox centre is the
          obvious move and it is wrong here, because the two boxes are
          TRANSPOSES of each other rather than the same box turned: rotating
          then translating put the curve at y=1374 in a box 120 tall, i.e.
          nowhere. The transpose is a reflection (determinant -1), which
          mirrors the wave — harmless on a wave, and it keeps the body on the
          correct side: `x > edge` becomes `y > edge`, so the water is BELOW
          its crest, which is what rising water looks like. */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-10 md:hidden"
        style={{ y: bodyY, willChange: "transform" }}
      >
        <motion.svg
          className="absolute inset-x-0 bottom-full w-full"
          style={{ height: "15%" }}
          viewBox="0 0 1000 120"
          preserveAspectRatio="none"
        >
          <g transform="matrix(0 1 1 0 0 0)">{crest}</g>
        </motion.svg>
        {/* ⚠️ `top-0`, NOT `top-full`. The block is the BODY of the water and
            has to fill the wrapper the crest sits on top of; `top-full` puts
            it below the wrapper's bottom edge, which left the whole wrapper
            transparent and the crest floating over the white panel with
            nothing under it. Same relationship as the desktop block's
            `start-0` — the crest is at the leading edge and the body extends
            away from it. */}
        <div
          className="absolute inset-x-0 top-0 h-[200%]"
          style={{ background: "var(--landing-blue)" }}
        />
      </motion.div>
    </>
  );
}
