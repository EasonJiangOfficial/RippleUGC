"use client";

/**
 * THE SECOND SECTION, DIRECTLY UNDER THE HERO.
 *
 * Owner, 2026-09-03: *"the second section on ripple after the hero, I want you
 * to do this cool scrolling effect where, as you scroll, big words should come
 * down and kind of stack on top of each other, Also implement ease scrolling on
 * the site, the words should be editing, warmup, posting, inspo, and have cool
 * graphics with animations too … The section should be the full viewport and it
 * should be like a white background and then some words come down as blue and
 * some black."*
 *
 * …and, on the layout: *"Have the words on the right side of the screen and
 * then on the left should be like a Cool animated graphic of the thing."*
 *
 * Then, having seen it running (*"I like the second section"*), two more:
 *
 *   · *"i want the text to be like huge and bold and stack on top of eachother
 *     like blocks almost, like it should feel 3dish and the text is on th
 *     right half while the left half of the screen is the animations and
 *     effects fully it should cover the full left half of the viewport while
 *     the right is the text, fill the screen"*
 *   · *"the words should be huge and all caps bold like this"* — with a
 *     reference of ultra-condensed Druk-style display type.
 *
 * ═══ HOW IT WORKS ══════════════════════════════════════════════════════════
 * The `<section>` is a 400svh SCROLL TRACK containing one PINNED stage
 * (`position: sticky`). The visitor scrolls the track; the stage does not
 * move; `useScroll` turns the track's progress into 0..1 and every word and
 * every scene is a pure function of that number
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
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useTransform,
  type MotionValue,
} from "framer-motion";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  WORD_STACK_TRACK_VH,
  WORD_STACK_WORDS,
  sceneOpacity,
  sceneProgress,
  wordOffsetPercent,
  wordOpacity,
} from "./word-stack-motion";
import {
  WORD_STACK_BLUE,
  WORD_STACK_EXTRUDE,
  WORD_STACK_INK,
  WORD_STACK_SCENES,
} from "./WordStackScenes";

/**
 * ═══ THE TYPE ══════════════════════════════════════════════════════════════
 * Owner, with a Druk-style reference: *"the words should be huge and all caps
 * bold like this"*, and *"huge and bold and stack on top of eachother like
 * blocks almost"*.
 *
 * ⛔ INTER CANNOT DO THIS, WHICH IS WHY A FACE WAS ADDED. Inter Black is a
 * text face at its heaviest: upright, open counters, generous sidebearings.
 * Set four short words in it at 10rem and you get four wide, airy lines, not
 * blocks. `font-block` is ANTON (`app/layout.tsx`, `--font-block`) — an
 * ultra-condensed display cut whose caps are tall, narrow and nearly
 * counterless, so a stack of four reads as a masonry wall.
 *
 * ⛔ CAPS, AND THE `<span>` DOES IT, NOT THE CATALOGUE. The four keys hold
 * "editing" / "warmup" / … in lower case in every locale; `text-transform`
 * makes them shout. That way a translator is never asked to type in caps, a
 * language with no case (none of the five, but the rule is free) degrades to
 * its own forms, and the SPOKEN string a screen reader gets is the ordinary
 * word rather than an initialism.
 *
 * ⚠️ CAPS IS ALSO WHAT MAKES THE 0.82 LINE HEIGHT SAFE. Latin capitals have
 * no descenders, so the clipping mask each word sits in (see `StackedWord`)
 * can be tight against the cap height without cutting anything. The same
 * setting in lower case would have eaten the tails of "editing", "posting"
 * and "inspo".
 *
 * ⚠️ TWO SIZES, BECAUSE `vw` IS THE VIEWPORT AND THE COLUMN IS NOT. Below
 * `md` the stack has the WHOLE width; at `md` and up it has half of it. One
 * `clamp` cannot serve both: tuned to fill the half at 1440 it overflows the
 * full width at 375, and tuned for 375 it leaves a third of the desktop half
 * empty — which is what the first build did, and what *"fill the screen"*
 * rules out.
 *
 *   · mobile  `clamp(3.2rem, 24vw, 6.5rem)` — 24vw is 90px at 375, where
 *     "WARMUP" (the widest of the four, about 3.4em in this face) is 305px
 *     inside 335px of usable width. The stack then runs to about 42% of the
 *     viewport with the scene above it, which is as much as both can have.
 *   · `md` up `clamp(2.6rem, 11.2vw, 12rem)` — 161px at 1440, so "WARMUP" is
 *     about 546px inside the 624px the half leaves after its padding, and the
 *     four masked boxes come to roughly 590px of an 844px stage.
 *
 * The `12rem` ceiling stops the words outgrowing the half on a very wide
 * display, where 11.2vw would otherwise run past 200px.
 */
const WORD_TYPE_CLASS =
  "text-[clamp(3.2rem,24vw,6.5rem)] md:text-[clamp(2.6rem,11.2vw,12rem)]";
/** Cap-tight. Safe only because the words are set in capitals — see above. */
const WORD_LEADING = 0.82;

/**
 * The section's ground. Owner: *"it should be like a white background"*.
 *
 * ⛔ A CONSTANT, NOT `bg-white`. `__tests__/design/no-hardcoded-palette.test.ts`
 * bans the whole `bg-white` / `text-white/N` family, and not out of tidiness:
 * that alternation was added after a severity-1 sweep found a Bio textarea
 * painted `border-white/10 bg-white/5` on a #FFFFFF card, measuring 1.00:1 —
 * a field that was literally not there. The ground is stated once, here, and
 * the pinned stage repeats it because a `position: sticky` element with a
 * transparent background shows the track scrolling behind it.
 */
const PAPER = "#FFFFFF";

const toneColor = (tone: "blue" | "ink") =>
  tone === "blue" ? WORD_STACK_BLUE : WORD_STACK_INK;

/**
 * THE 3D. Owner: *"stack on top of eachother like blocks almost, like it
 * should feel 3dish"*.
 *
 * ⛔ NOT A BLUR, AND NOT A GRADIENT. A soft drop shadow makes type look like
 * it is floating above paper; the owner asked for BLOCKS. This is a hard
 * extrude: a run of offset copies with no blur at all, stepping down and to
 * the right, so each word reads as a solid slab with a visible side.
 *
 * ⚠️ ONE LIGHT SOURCE FOR THE WHOLE SECTION, which is why the side is a
 * single pale constant rather than a tint of each word's own colour. Extruding
 * the blue word in dark blue and the black word in grey would light the two
 * from opposite directions — a detail nobody names and everybody feels.
 *
 * ⚠️ IT COSTS NOTHING TO ANIMATE. `text-shadow` is painted once per word and
 * never changes; the fall is a `transform` on the same element, so the extrude
 * rides along on the compositor rather than being re-rasterised per frame.
 * Expressed in `em` so it scales with the `clamp()` instead of turning into a
 * hairline at 1440 and a slab at 375.
 */
const EXTRUDE_STEPS = 9;
const BLOCK_SHADOW = Array.from({ length: EXTRUDE_STEPS }, (_, i) => {
  const d = ((i + 1) * 0.014).toFixed(3);
  return `${d}em ${d}em 0 ${WORD_STACK_EXTRUDE}`;
}).join(", ");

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
  const still = mounted && prefersReduced === true;

  const { scrollYProgress } = useScroll({
    target: trackRef,
    offset: ["start start", "end end"],
  });

  /**
   * ⚠️ A REAL `MotionValue`, AND THE FIRST DRAFT'S BUG. The reduced-motion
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

  const words = WORD_STACK_WORDS.map(({ key, tone }) => ({
    tone,
    // i18n: the four words ARE copy and are translated in all five locales —
    // see the `wordStack.*` block in lib/i18n/en/landing/page.ts. They are
    // stored lower case and shouted by CSS; see the WORD_TYPE docblock.
    text: t(`wordStack.${key}`),
  }));

  /* ═══ REDUCED MOTION ══════════════════════════════════════════════════════
     Owner asked for a scroll effect; a visitor who has asked their operating
     system for no motion gets the same four ideas with no motion at all.

     ⛔ NOT "the same section with the animations switched off". A pinned
     400svh track whose contents never change is four blank viewports of
     scrolling, which is worse than the animation it replaces. The track, the
     pin and the cross-fade all go: each word sits beside its own scene, at
     rest, in one ordinary column. Nothing is hidden and nothing is skipped. */
  if (still) {
    return (
      <section
        id="word-stack"
        aria-labelledby="word-stack-heading"
        className="py-16 md:py-24"
        style={{ background: PAPER }}
      >
        <h2 id="word-stack-heading" className="sr-only">
          {t("wordStack.heading")}
        </h2>
        <ol className="mx-auto flex w-[90vw] max-w-[1200px] flex-col gap-20">
          {words.map((word, i) => {
            const Scene = WORD_STACK_SCENES[i];
            return (
              <li
                key={word.text}
                className="flex flex-col items-center gap-8 md:flex-row md:gap-12"
              >
                <div className="h-[46svh] w-full md:w-1/2">
                  {/* A frozen MotionValue: the scenes take one, and at a fixed
                      value each renders its own finished state. */}
                  <Scene progress={frozen} />
                </div>
                <p
                  className={`w-full font-block uppercase md:w-1/2 ${WORD_TYPE_CLASS}`}
                  style={{
                    lineHeight: WORD_LEADING,
                    letterSpacing: "-0.01em",
                    color: toneColor(word.tone),
                    textShadow: BLOCK_SHADOW,
                  }}
                >
                  {word.text}
                </p>
              </li>
            );
          })}
        </ol>
      </section>
    );
  }

  return (
    <section
      id="word-stack"
      ref={trackRef}
      aria-labelledby="word-stack-heading"
      className="relative"
      // ⛔ NO `scroll-snap-align` HERE. The page is a `y proximity` snap
      // container for the typeform stage below; a second opt-in would make
      // this section compete with it for the same gesture.
      style={{ background: PAPER, height: `${WORD_STACK_TRACK_VH}svh` }}
    >
      <h2 id="word-stack-heading" className="sr-only">
        {t("wordStack.heading")}
      </h2>

      <div
        className="sticky overflow-hidden"
        style={{
          background: PAPER,
          top: "var(--nav-height)",
          height: "calc(100svh - var(--nav-height))",
        }}
      >
        {/* ⚠️ A TRUE 50/50 OF THE VIEWPORT, EDGE TO EDGE, AND NO COLUMN.
            Owner: *"the text is on th right half while the left half of the
            screen is the animations and effects fully it should cover the full
            left half of the viewport while the right is the text, fill the
            screen"*.

            This is why there is no `max-w-[1200px] mx-auto` here and no card
            around the scene. The first build put both halves inside the same
            1180px column the rest of the page uses, which on a 1440 display
            left 130px of white down each edge and made a "full viewport"
            section read as a boxed figure. The stage is `w-full` and the two
            halves are exactly half of it.

            Below `md` it stacks: scene above at a capped height, words below,
            both still inside one viewport. */}
        <div className="flex h-full w-full flex-col md:flex-row">
          {/* ── LEFT HALF: one container, four scenes, cross-faded in step
                 with the landings. `py` only, so a scene is never cut off by
                 the viewport edge while still filling the half. ── */}
          {/* ⚠️ NO PADDING ON THIS BOX — IT WOULD DO NOTHING. Its children
                 are `absolute inset-0`, and `inset-0` resolves against the
                 PADDING BOX, so padding here is simply ignored. The first
                 build put `py-8` here and the 1440 capture showed the phone
                 running off both the top and the bottom of the viewport. The
                 inset lives on `SceneLayer` instead. */}
          <div className="relative h-[36svh] w-full shrink-0 md:h-full md:w-1/2">
            {WORD_STACK_SCENES.map((Scene, i) => (
              <SceneLayer
                key={i}
                index={i}
                progress={scrollYProgress}
                Scene={Scene}
              />
            ))}
          </div>

          {/* ── RIGHT HALF: the stack.

              ⚠️ EVERY SLOT IS RESERVED FROM THE FIRST FRAME. The four `<li>`s
              are always in the layout at full height and only their TRANSFORM
              and OPACITY change, so the stack never reflows mid-scroll — the
              one thing that would guarantee dropped frames on a 400svh track.
              It is also why they are still a real ordered list to a screen
              reader before a single pixel has moved. ── */}
          <div className="flex w-full flex-1 items-center px-5 md:w-1/2 md:px-8 lg:px-12">
            <ol className="w-full">
              {words.map((word, i) => (
                <StackedWord
                  key={word.text}
                  index={i}
                  text={word.text}
                  tone={word.tone}
                  progress={scrollYProgress}
                />
              ))}
            </ol>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ─── One word ────────────────────────────────────────────────────────────── */

/**
 * Split out because it owns two `useTransform` calls, and a hook inside a
 * `.map()` callback breaks the Rules of Hooks — an error, not a warning, in
 * this repo's `next build`.
 */
function StackedWord({
  index,
  text,
  tone,
  progress,
}: {
  index: number;
  text: string;
  tone: "blue" | "ink";
  progress: MotionValue<number>;
}) {
  const y = useTransform(progress, (p) => `${wordOffsetPercent(p, index)}%`);
  const opacity = useTransform(progress, (p) => wordOpacity(p, index));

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
   * ⛔ AND THE BOXES MUST NOT OVERLAP EACH OTHER — a second bug, from the
   * first attempt at this mask. It set `line-height: 1.25` and then pulled the
   * rows back together with `margin-bottom: -0.25em` to buy a tight stack.
   * That defeats the whole mechanism: a box can only clip its OWN content, so
   * two boxes overlapping by a quarter of an em let a falling word paint a
   * quarter of an em into the row above, which the second capture showed with
   * "warmup" sitting in the descender of "editing".
   *
   * ⚠️ SO THE LINE SPACING IS THE BOX HEIGHT, AND CAPITALS ARE WHAT MAKE THAT
   * AFFORDABLE. Latin capitals have no descenders, so a 0.82 line box is
   * tight against the cap height without cutting a tail off anything —
   * `padding-bottom` covers only the settle, where a word overshoots its slot
   * by 8% and is shoved up to 5% further when the next one lands on it. The
   * same setting in lower case would have clipped "editing", "posting" and
   * "inspo". See the `WORD_TYPE` docblock.
   */
  return (
    <li
      className={`overflow-hidden ${WORD_TYPE_CLASS}`}
      style={{ lineHeight: WORD_LEADING, paddingBottom: "0.1em" }}
    >
      <motion.span
        className="block font-block uppercase"
        style={{
          letterSpacing: "-0.01em",
          color: toneColor(tone),
          textShadow: BLOCK_SHADOW,
          y,
          opacity,
          willChange: "transform, opacity",
        }}
      >
        {text}
      </motion.span>
    </li>
  );
}

/* ─── One scene layer ─────────────────────────────────────────────────────── */

function SceneLayer({
  index,
  progress,
  Scene,
}: {
  index: number;
  progress: MotionValue<number>;
  Scene: (typeof WORD_STACK_SCENES)[number];
}) {
  const opacity = useTransform(progress, (p) => sceneOpacity(p, index));
  const own = useTransform(progress, (p) => sceneProgress(p, index));
  // A scene that is fully faded out must not eat the pointer, and must not be
  // painted: four stacked graphics all compositing every frame is four times
  // the work for one visible result.
  const visible = useTransform(opacity, (o) =>
    o < 0.01 ? "hidden" : "visible",
  );

  return (
    <motion.div
      // The inset that the parent cannot carry — see the note at the call
      // site. It keeps every scene clear of the viewport edge while still
      // filling the half.
      className="pointer-events-none absolute inset-0 px-4 py-3 md:px-8 md:py-10"
      style={{ opacity, visibility: visible, willChange: "opacity" }}
    >
      <Scene progress={own} />
    </motion.div>
  );
}
