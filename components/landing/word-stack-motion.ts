/**
 * The maths behind the landing page's word-stack section, as pure functions.
 *
 * Owner, 2026-09-03: *"the second section on ripple after the hero, I want you
 * to do this cool scrolling effect where, as you scroll, big words should come
 * down and kind of stack on top of each other ... the words should be editing,
 * warmup, posting, inspo, and have cool graphics with animations too ... The
 * section should be the full viewport and it should be like a white background
 * and then some words come down as blue and some black."*
 *
 * ⚠️ WHY THIS IS A SEPARATE MODULE AND NOT INLINE IN THE COMPONENT. Every
 * number below decides what a visitor sees at a given scroll offset, and none
 * of it is observable from a jsdom render: `useScroll` reports 0 forever
 * without a layout engine, so a component test can only ever prove the section
 * mounted. Pulled out here it is ordinary arithmetic, and
 * `components/landing/__tests__/word-stack-motion.test.ts` pins the whole
 * timeline — that no word lands before the one above it, that the scene
 * windows tile the track without a gap, and that the section is fully
 * assembled by the time the track runs out.
 *
 * ⛔ TRANSFORM AND OPACITY ONLY. Every value this module returns feeds a
 * `translate`, a `scale` or an `opacity`. Nothing here may ever drive a width,
 * a height, a `top` or a colour: those are layout and paint, and the section
 * is 400vh of continuous scrubbing on a marketing page that has to hold 60fps
 * on a laptop trackpad.
 */

/**
 * The four words, in the order the owner said them, and in the order the
 * work actually happens to a creator's video.
 *
 * ⚠️ THESE ARE INDICES INTO THE CATALOGUE, NOT COPY. The rendered text is
 * `t("wordStack.editing")` and friends, translated in all five locales. What
 * is fixed here is the ORDER and the COLOUR ALTERNATION, which are design.
 */
export const WORD_STACK_WORDS = [
  { key: "editing", tone: "blue" },
  { key: "warmup", tone: "ink" },
  { key: "posting", tone: "blue" },
  { key: "inspo", tone: "ink" },
] as const;

export type WordStackTone = (typeof WORD_STACK_WORDS)[number]["tone"];

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * How many viewport heights of scroll the pinned section consumes: one per
 * word, plus one for the flood that hands off to the next section.
 */
export const WORD_STACK_TRACK_VH = 500;

/**
 * Where the words are finished and the FLOOD begins, as a fraction of the
 * track. Owner, 2026-09-03: *"when you reach the bottom of the second section
 * the blue from the right section should flood and cover the screen like
 * water and thats the transition to the 3rd section"*.
 *
 * ⚠️ THIS IS WHY THERE ARE TWO PROGRESS VALUES AND NOT ONE. Adding a viewport
 * of flood to the end of the track would otherwise have stretched every word
 * landing and every scene window across it too — the same animation, 25%
 * slower, with the last word arriving in the middle of the flood. `content`
 * and `flood` below re-map the raw track progress into the two independent
 * 0..1 timelines the section actually has, so `WORD_STACK_LANDINGS` and every
 * scene window keep meaning exactly what they meant before the flood existed.
 */
export const WORD_STACK_FLOOD_START = 0.8;

/** Raw track progress -> the 0..1 the words and the scenes run on. */
export function contentProgress(p: number): number {
  return clamp01(p / WORD_STACK_FLOOD_START);
}

/** Raw track progress -> the 0..1 the flood runs on. */
export function floodProgress(p: number): number {
  return clamp01(
    (p - WORD_STACK_FLOOD_START) / (1 - WORD_STACK_FLOOD_START),
  );
}

/**
 * Track progress (0..1) at which each word has fully come to rest.
 *
 * Evenly spaced with a short lead-in and a hold at the end: the first word
 * needs a beat after the section pins before it drops (landing at 0 would mean
 * it was already down before the visitor saw the section arrive), and the last
 * needs a beat after it lands so the finished stack is READ rather than
 * glimpsed on the way out.
 *
 * ⬅️ THE LEAD-IN WAS HALVED AFTER THE FIRST SCREENSHOT PASS. It used to be
 * 0.11 of the track — about 44vh of scrolling in which the right half of a
 * full-viewport section was completely blank while the visitor waited for
 * something to happen. It is 24vh now: enough to register that the timeline
 * arrived first, not enough to read as a dead section.
 */
export const WORD_STACK_LANDINGS = [0.22, 0.44, 0.66, 0.88] as const;

/** How much of the track one word spends falling. */
export const WORD_STACK_FALL = 0.16;

/**
 * The overshoot, as a percentage of the word's own line height, and the point
 * in the fall where it is reached. A word travels past its resting line and
 * settles back — the difference between a value being interpolated and an
 * object being dropped.
 */
const OVERSHOOT_PERCENT = 8;
const OVERSHOOT_AT = 0.76;
/** Where a word starts, in percent of its own line height, above its slot. */
const START_PERCENT = -130;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * ⬅️ THE FALL ACCELERATES, AND THE FIRST DRAFT HAD IT BACKWARDS.
 *
 * It used `1 - (1 - t)^3` — fast out, slow in — which is what a UI element
 * does when it is being presented. A DROPPED object does the opposite: it
 * starts at rest and gathers speed. The 1440 capture showed the consequence
 * plainly: at a third of the way through its own fall the second word was
 * already 84% of the way down, sitting almost on the line above with nothing
 * left to do, so the whole gesture read as a lazy fade rather than a drop.
 *
 * `t²` is the honest curve (constant acceleration), and it has a second,
 * bigger benefit: the word now spends most of its window still hidden behind
 * the line above it, so the mask does its job instead of decorating.
 */
const accelerate = (t: number) => t * t;
/** The settle after the overshoot: this one IS a UI motion, so it eases out. */
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** When word `i` starts moving. */
export function wordFallStart(i: number): number {
  return WORD_STACK_LANDINGS[i] - WORD_STACK_FALL;
}

/**
 * Vertical offset for word `i` at track progress `p`, as a percentage of that
 * word's own line height. 0 is its resting slot; negative is above it.
 *
 * Two things are summed here, and the second one is the whole reason the
 * section reads as a STACK rather than as four independent reveals:
 *
 *   1. the word's own fall, with an overshoot and a settle;
 *   2. an IMPACT — when the next word lands on it, this one gets shoved down
 *      and springs back. Owner: *"stack on top of each other"*. Without it
 *      four words simply appear in sequence and nothing is ever stacked ON
 *      anything.
 *
 * The impact decays with distance up the stack, so word 1 barely moves when
 * word 4 arrives, the way a real pile behaves.
 */
export function wordOffsetPercent(p: number, i: number): number {
  const land = WORD_STACK_LANDINGS[i];
  const start = wordFallStart(i);

  let y: number;
  if (p <= start) y = START_PERCENT;
  else if (p >= land) y = 0;
  else {
    const f = (p - start) / WORD_STACK_FALL;
    y =
      f < OVERSHOOT_AT
        ? lerp(START_PERCENT, OVERSHOOT_PERCENT, accelerate(f / OVERSHOOT_AT))
        : lerp(
            OVERSHOOT_PERCENT,
            0,
            easeOut((f - OVERSHOOT_AT) / (1 - OVERSHOOT_AT)),
          );
  }

  // The shove from every word that lands AFTER this one.
  for (let j = i + 1; j < WORD_STACK_LANDINGS.length; j++) {
    const hit = WORD_STACK_LANDINGS[j];
    const window = WORD_STACK_FALL * 0.55;
    if (p <= hit - window * 0.3 || p >= hit + window) continue;
    const t = clamp01((p - (hit - window * 0.3)) / (window * 1.3));
    const decay = Math.pow(0.45, j - i - 1);
    y += 5 * decay * Math.sin(Math.PI * t) * (1 - t * 0.4);
  }

  return y;
}

/**
 * Word `i`'s opacity at `p`.
 *
 * ⚠️ THE MASK IS WHAT REVEALS THE WORD; THIS IS ONLY A GUARD. Each word is
 * clipped to its own line box (see `StackedWord`), so for most of its fall it
 * is simply not inside its own box and no opacity is needed to hide it. What
 * this stops is the one frame at the very top of the track where a word could
 * otherwise be caught part-way into its slot before it has begun to fall.
 */
export function wordOpacity(p: number, i: number): number {
  const start = wordFallStart(i);
  return clamp01((p - start) / (WORD_STACK_FALL * 0.25));
}

/**
 * The slice of the track scene `i` owns: from the moment its word starts
 * falling until the moment the NEXT word starts falling.
 *
 * ⚠️ THE WINDOWS TILE THE TRACK WITH NO GAP AND NO OVERLAP, and scene 0
 * starts at 0 rather than at its word's fall. The left half is never empty:
 * the timeline is already on screen when the section pins, and the first word
 * drops onto a scene the visitor has had a moment to read.
 */
export function sceneWindow(i: number): readonly [number, number] {
  const start = i === 0 ? 0 : wordFallStart(i);
  const end =
    i + 1 < WORD_STACK_LANDINGS.length ? wordFallStart(i + 1) : 1;
  return [start, end];
}

/** Scene `i`'s own 0..1 progress, for whatever it animates internally. */
export function sceneProgress(p: number, i: number): number {
  const [start, end] = sceneWindow(i);
  return clamp01((p - start) / (end - start));
}

/**
 * Scene `i`'s opacity: a short cross-fade at each seam so one scene has
 * visibly BECOME another rather than cutting.
 *
 * ⚠️ THE CROSS-FADE IS CENTRED ON THE SEAM, AND THAT IS A BUG FIX, NOT A
 * STYLE CHOICE. The first version faded scene `i` out over the last slice of
 * ITS window and scene `i+1` in over the first slice of the NEXT one. Those
 * two intervals do not overlap — they meet — so at exactly the seam both were
 * at zero and the left half of the section went BLANK for a frame, four times
 * per scroll. `word-stack-motion.test.ts` ("never leaves the left half
 * empty") is what caught it and is what keeps it caught.
 *
 * Each scene therefore starts fading in HALF a fade before its window opens
 * and finishes fading out HALF a fade after it closes, so the outgoing and
 * incoming curves are complements over one shared interval.
 *
 * ⛔ A DIP AT THE SEAM IS UNAVOIDABLE AND IS NOT THE SAME DEFECT. Two
 * partially transparent siblings compositing over white cannot sum to fully
 * opaque; at the midpoint the pair carries about three quarters of its ink.
 * FADE_WIDTH is small (about 8vh of a 400svh track) so that moment is brief.
 * The failure worth guarding is a hole, not a dip.
 */
const FADE_WIDTH = 0.045;

export function sceneOpacity(p: number, i: number): number {
  const [start, end] = sceneWindow(i);
  const half = FADE_WIDTH / 2;
  const fadeIn = i === 0 ? 1 : clamp01((p - (start - half)) / FADE_WIDTH);
  const fadeOut =
    i + 1 < WORD_STACK_LANDINGS.length
      ? 1 - clamp01((p - (end - half)) / FADE_WIDTH)
      : 1;
  return Math.min(fadeIn, fadeOut);
}

/**
 * How much ink the whole scene column carries at `p`, 0..1 — the four layers
 * composited, since they are stacked siblings and each one paints over the
 * ones before it. This is what a screenshot would actually show, and it is
 * the number the "never leaves the left half empty" guard reads.
 */
export function sceneStackCoverage(p: number): number {
  let clear = 1;
  for (let i = 0; i < WORD_STACK_LANDINGS.length; i++) {
    clear *= 1 - sceneOpacity(p, i);
  }
  return 1 - clear;
}

/**
 * How far word `i`'s STRIKE-THROUGH is drawn, 0..1.
 *
 * Owner, 2026-09-03: *"as you scroll and it moves onto the next word in the
 * second section it should get crossed out"*.
 *
 * A word is struck as the NEXT one starts falling, and the line draws across
 * it over that next word's fall — so the two read as one gesture: the new
 * block lands, the finished job is crossed off. The LAST word is never
 * struck: there is no next word, and crossing out the whole list would say
 * the section had nothing left to show.
 *
 * ⚠️ THIS IS A FUNCTION OF SCROLL, NOT A ONE-WAY EVENT, WHICH IS WHY IT
 * UNDOES ITSELF. Scrolling back up runs the same arithmetic backwards and the
 * line retracts. Latching "already crossed" in state would leave a visitor who
 * scrolled up looking at four struck words above an unfinished stack.
 */
export function wordStrike(p: number, i: number): number {
  const last = WORD_STACK_LANDINGS.length - 1;
  if (i === last) {
    /**
     * ⬅️ THE LAST WORD IS STRUCK TOO, AND IT NEEDS ITS OWN TRIGGER. Owner,
     * 2026-09-03: *"before this wave transition, the thing on the left needs
     * to fade out and the last word needs to get crossed out"*.
     *
     * Every other word is crossed off "when the next one lands", and `inspo`
     * has no next one — so it returned 0 forever and the section ended on
     * three struck words and one clean one, which reads as an unfinished
     * list rather than a finished pipeline. Its window is the OUTRO instead:
     * after it has landed and before the water starts moving.
     */
    return clamp01(
      (p - WORD_STACK_OUTRO.strike[0]) /
        (WORD_STACK_OUTRO.strike[1] - WORD_STACK_OUTRO.strike[0]),
    );
  }
  const start = wordFallStart(i + 1);
  const end = WORD_STACK_LANDINGS[i + 1];
  return clamp01((p - start) / (end - start));
}

/**
 * THE OUTRO: what happens after the last word lands and before the flood.
 *
 * Owner, in order: *"before this wave transition, the thing on the left needs
 * to fade out and the last word needs to get crossed out"*. So the end of the
 * section is a sequence, not a pile-up:
 *
 *   inspo lands (0.88) -> inspo is crossed out -> the left scene fades ->
 *   the flood begins (which is `floodProgress`, a separate timeline)
 *
 * ⚠️ THE TWO WINDOWS DO NOT OVERLAP, AND THAT IS THE INSTRUCTION. Running the
 * strike and the fade together would have been one beat instead of three, and
 * "before" would have been false of both of them.
 *
 * These are stops on CONTENT progress, which reaches 1 exactly where the
 * flood's own 0 is — so the scene is already gone when the water moves.
 */
export const WORD_STACK_OUTRO = {
  /** `inspo` is crossed out here. */
  strike: [0.9, 0.95] as const,
  /** …then the left scene fades to nothing here. */
  fade: [0.95, 1] as const,
};

/** The left scene's opacity across the outro: 1 until its window, then 0. */
export function sceneOutroOpacity(p: number): number {
  const [start, end] = WORD_STACK_OUTRO.fade;
  return 1 - clamp01((p - start) / (end - start));
}

/**
 * ═══ THE ORDER OF THE EXIT, AND IT IS AN ORDER ═════════════════════════════
 *
 * Owner, 2026-09-03, correcting the first build of it: *"you got the order
 * wrong in the transition from 2nd to 3rd section the wave should start first
 * and blue should cover the screen before the text fades then the ribbon
 * should come down from the top of the screen"*.
 *
 * ⬅️ WHAT IT USED TO DO, AND WHY THAT WAS WRONG. The words faded across the
 * FIRST 40% of the flood, so they were gone before the water had crossed the
 * screen — the visitor watched an empty blue panel being flooded by the same
 * blue, which is nothing happening. The words are what the water is coming
 * for; they have to still be there when it arrives.
 *
 * So the flood timeline is now three beats, not one:
 *
 *   0 .. cover        the water advances and covers the whole viewport,
 *                     WITH the four words riding on top of it (the stack is
 *                     `z-20`, the flood `z-10` — see `FloodLayer`)
 *   cover .. clear[1] only now do the words fade out, on scroll
 *   clear[1] .. 1     a plain blue frame, nothing on it, which is what
 *                     section three's ribbon descends onto
 *
 * ⚠️ THE TAIL IS NOT SLACK. It is the hand-off: the ribbon comes down from
 * the top of the screen, and it needs a frame of plain blue to come down ONTO.
 * Shortening it puts the helix on screen while the words are still fading.
 */
export const WORD_STACK_FLOOD = {
  /** The water has covered the whole viewport by here. */
  cover: 0.62,
  /** …and only then do the words fade, across this window. */
  clear: [0.66, 0.92] as const,
};

/**
 * How far the water has advanced, 0..1, at flood progress `p`.
 *
 * ⚠️ IT REACHES 1 AT `cover`, NOT AT 1. That is what buys the last third of
 * the flood window for the word fade and the hand-off frame — the advance is
 * finished while the timeline is not.
 */
export function floodAdvance(p: number): number {
  return floodEase(clamp01(p / WORD_STACK_FLOOD.cover));
}

/**
 * The word stack's opacity, as a function of FLOOD progress.
 *
 * Owner: *"from the second section to the third the words in the second
 * section should be cleared"*, then, on how: *"like as you scroll from second
 * to 3rd the words should fade or something"*, and on when: *"blue should
 * cover the screen before the text fades"*.
 *
 * ⛔ SCROLL-DRIVEN, NOT TIMED. A CSS transition or a one-shot animation fires
 * once and cannot be taken back: a visitor who scrolled up would be looking at
 * a blue panel whose words had simply gone. This is a pure map of scroll
 * position, so scrolling back up brings them straight back — the same rule the
 * strike-throughs follow.
 *
 * ⚠️ ALL FOUR TOGETHER, AND ONE LAYER. The instruction is that the stack is
 * CLEARED, not that it unstacks — so this is applied once to the list rather
 * than staggered per word, which also means the browser composites one element
 * instead of four.
 */
export function wordsClearOpacity(floodP: number): number {
  const [start, end] = WORD_STACK_FLOOD.clear;
  return 1 - clamp01((floodP - start) / (end - start));
}

/** The scene that is most visible at `p` — what a screenshot would show. */
export function activeSceneIndex(p: number): number {
  let best = 0;
  for (let i = 1; i < WORD_STACK_LANDINGS.length; i++) {
    if (sceneOpacity(p, i) > sceneOpacity(p, best)) best = i;
  }
  return best;
}

/* ─── The flood's edge ────────────────────────────────────────────────────── */

/**
 * THE WATER'S LEADING EDGE, AS A PATH.
 *
 * Owner, 2026-09-03: *"the wave effect transition is kinda bad it needs to be
 * fluid"*.
 *
 * ⬅️ WHAT WAS WRONG. The old edge was two hand-written `d` strings of four
 * cubics each. Four control points cannot describe a wave: the curve had
 * visible corners where the segments met, the amplitude was constant down the
 * whole height so it read as a repeating scallop, and — worst — the shape
 * NEVER CHANGED. A rigid silhouette translating sideways is a piece of card
 * being pushed across the screen, whatever colour it is.
 *
 * ⚠️ SO THE EDGE IS SAMPLED, NOT DRAWN. `floodWavePath` walks a sum of three
 * sines at 240 points down a 1000-unit box. Three components with
 * incommensurable wavelengths never repeat within the height, so there is no
 * scallop; 240 samples over a ~900px edge is under 4px a segment, so there is
 * no visible polygon. The amplitude is also tapered towards the ends, which
 * is what stops the crests looking clipped where they leave the viewport.
 *
 * ⛔ IT IS STILL STATIC GEOMETRY. Three of these are generated ONCE at module
 * load, at different phases, and the animation is a `translate` on each. The
 * alternative — regenerating `d` per frame — puts 240 points of string
 * building and path parsing on the scroll thread, which is exactly the budget
 * a scrubbed 500svh section does not have.
 *
 * @param phase  0..1, where this layer's crests sit.
 * @param amp    crest height, in the 0..100 box's own units.
 * @param waves  roughly how many crests fill the height.
 */
export function floodWavePath(
  phase: number,
  amp: number,
  waves: number,
  samples = 240,
): string {
  const H = 1000;
  const mid = 100 - amp;
  const points: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    // Three components, deliberately not harmonics of each other, so the
    // silhouette does not repeat down the height.
    const w =
      Math.sin(2 * Math.PI * (waves * t + phase)) * 0.6 +
      Math.sin(2 * Math.PI * (waves * 1.73 * t + phase * 2.1)) * 0.28 +
      Math.sin(2 * Math.PI * (waves * 0.41 * t + phase * 0.7)) * 0.12;
    /**
     * Taper to the mid-line at both ends: a crest cut off by the top of the
     * viewport reads as a mistake, not as water.
     *
     * ⚠️ EXPONENT 1, AND NOT LESS. The first draft used `** 0.45` to keep the
     * crests nearer full height for longer. `t^0.45` has an INFINITE
     * derivative at 0 and 1, so the amplitude ramped vertically at both ends
     * and put a genuine corner in the curve — in a wave whose entire purpose
     * is that it has no corners. The no-kink guard in
     * `word-stack-motion.test.ts` measured it at 2.21 against a 0.5 ceiling.
     * A plain half-sine has a finite slope everywhere.
     */
    const taper = Math.sin(Math.PI * t);
    const x = mid + w * amp * taper;
    points.push(`${x.toFixed(2)},${(t * H).toFixed(1)}`);
  }
  // Down the wavy edge, then out to the right and back — the body of the
  // water is everything to the right of the curve.
  return `M${points.join(" L")} L120,${H} L120,0 Z`;
}

/**
 * The SAME curve as an OPEN polyline, for stroking the crest line.
 *
 * ⛔ A CLOSED PATH MUST NOT BE STROKED, and the first capture showed exactly
 * why: `floodWavePath` closes with `L120,H L120,0 Z`, the straight right-hand
 * side that turns the curve into a filled body. Stroking that path drew a
 * bright vertical hairline down the middle of the water where the closure
 * runs — a seam in the one element whose whole job is to have no seam.
 *
 * ⚠️ IT SHARES THE GENERATOR RATHER THAN REPEATING THE MATHS, so the line can
 * never drift off the edge it is meant to sit on.
 */
export function floodWaveEdge(
  phase: number,
  amp: number,
  waves: number,
  samples = 240,
): string {
  const filled = floodWavePath(phase, amp, waves, samples);
  return filled.slice(0, filled.indexOf(" L120,"));
}

/**
 * The advance, eased. Owner: it should *"accelerate like a wave and settle"*.
 *
 * A linear map of scroll to position makes the water arrive at a constant
 * rate, which is the one thing water never does. This is a standard
 * ease-in-out cubic: slow to break, quick across the middle, and settling
 * rather than stopping at full bleed.
 *
 * ⚠️ IT IS APPLIED ON TOP OF A SPRING, NOT INSTEAD OF ONE. The spring takes
 * the stutter out of the raw scroll value (Lenis delivers sub-pixel jitter on
 * a slow trackpad drag); the easing is the shape of the motion. They do
 * different jobs and the section needs both.
 */
export function floodEase(t: number): number {
  const v = clamp01(t);
  return v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2;
}
