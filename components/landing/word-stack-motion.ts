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
 * The four words, in LANDING order — first here lands first, and lands
 * LOWEST.
 *
 * ⚠️ THIS ARRAY IS THE REVERSE OF WHAT THE FINISHED STACK READS, AND THAT IS
 * THE ONE THING TO GET STRAIGHT BEFORE EDITING IT. The stack piles UPWARD
 * (`flex-col-reverse` in WordStack.tsx — owner: *"the text should stack from
 * the bottom up and on the far right bottom"*), so index 0 is painted at the
 * BOTTOM of the pile and index 3 at the top.
 *
 * Owner, 2026-09-03: *"swap the order of this to inspo at the bottom then the
 * rest of the order is fine"*. Read top to bottom, the finished stack is
 * therefore:
 *
 *     posting        <- index 3, lands last
 *     warmup            index 2
 *     editing           index 1
 *     inspo          <- index 0, lands first, sits lowest
 *
 * ⬅️ It used to be `editing, warmup, posting, inspo` here, i.e. inspo at the
 * TOP of the finished pile.
 *
 * ⚠️ AND THE NEW ORDER IS ALSO THE REAL WORKFLOW, which is why it reads
 * right rather than merely different: a creator finds the inspiration, cuts
 * the video, warms the account, then posts. The stack now builds in the order
 * the work happens.
 *
 * ⚠️ THESE ARE INDICES INTO THE CATALOGUE, NOT COPY. The rendered text is
 * `t("wordStack.editing")` and friends, translated in all five locales. What
 * is fixed here is the ORDER and the COLOUR ALTERNATION, which are design.
 *
 * ⛔ `WORD_STACK_SCENES` IN WordStackScenes.tsx IS INDEXED BY THE SAME `i`
 * and must be reordered with this, or every word gets the previous word's
 * graphic. There is no key linking them — only the index.
 */
export const WORD_STACK_WORDS = [
  { key: "inspo", tone: "blue" },
  { key: "editing", tone: "ink" },
  { key: "warmup", tone: "blue" },
  { key: "posting", tone: "ink" },
] as const;

export type WordStackTone = (typeof WORD_STACK_WORDS)[number]["tone"];

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * How many viewport heights of scroll the pinned section consumes: one per
 * word (400), plus the exit (240).
 *
 * ⬅️ 500 -> 640 -> 740 (2026-09-03), in two steps and for two reasons.
 *
 * 500 -> 640: owner, *"the wave effect goes by too fast while scrolling"*. The
 * flood had one viewport of track, and one viewport is about three wheel
 * notches — the water crossed the screen faster than the eye could follow it.
 *
 * 640 -> 740: the HAND-OFF. Section three overlaps its own pinned frame onto
 * the end of this one, so the tail it lands on has to be long enough to
 * overlap into: at least ~100svh of plain blue with nothing drawn on it. See
 * `WORD_STACK_FLOOD` for how the exit's 340svh is spent.
 *
 * ⚠️ THE 140svh WENT ENTIRELY TO THE EXIT. The word section is untouched at
 * 400svh: `contentProgress` re-maps the first `WORD_STACK_FLOOD_START` of the
 * track onto its own full 0..1, so every landing and every scene window still
 * occupies exactly the scroll it did before. Lengthening the track without
 * that split would have slowed the whole section down by 28% to fix the last
 * fifth of it.
 */
/**
 * ⬅️ 740 -> 1100 (2026-09-04): THREE INTERLUDES, 120svh EACH, INSERTED INTO
 * THE WORD SECTION. Owner: *"For the paragraph text maybe in between each of
 * the steps in the footage, have a dark overlay appear going from the bottom
 * up until it covers the entire screen… As you scroll more this animation
 * happens while you scroll and just extends the scroll length to fit this
 * in."* The words still get their 400svh and the exit its 340svh; the 360svh
 * added is spent entirely inside the three pauses — see `WORD_STACK_INTERLUDES`
 * and `contentProgress`, which holds the content timeline still across each.
 */
export const WORD_STACK_CONTENT_VH = 400;
export const WORD_STACK_INTERLUDE_VH = 120;
export const WORD_STACK_EXIT_VH = 340;
const INTERLUDE_COUNT = 3;
export const WORD_STACK_TRACK_VH =
  WORD_STACK_CONTENT_VH +
  INTERLUDE_COUNT * WORD_STACK_INTERLUDE_VH +
  WORD_STACK_EXIT_VH;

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
export const WORD_STACK_FLOOD_START =
  (WORD_STACK_CONTENT_VH + INTERLUDE_COUNT * WORD_STACK_INTERLUDE_VH) /
  WORD_STACK_TRACK_VH;

/**
 * Raw track progress -> the 0..1 the words and the scenes run on.
 *
 * ⚠️ IT PLATEAUS THREE TIMES. Across each interlude window the content
 * timeline is HELD at that interlude's `at`, so every word, every strike and
 * — through `videoTimeForProgress` — the footage on the phone stands still
 * while the dark water is up. Owner: *"obviously the footage pauses when this
 * overlay thing starts."* Continuous at both edges of every window, so
 * nothing jumps on the way in or the way out.
 */
export function contentProgress(p: number): number {
  const u = clamp01(p) * WORD_STACK_TRACK_VH;
  let paused = 0;
  for (let k = 0; k < WORD_STACK_INTERLUDES.length; k++) {
    const s = interludeStartVh(k);
    if (u < s) break;
    if (u < s + WORD_STACK_INTERLUDE_VH) return WORD_STACK_INTERLUDES[k].at;
    paused += WORD_STACK_INTERLUDE_VH;
  }
  return clamp01((u - paused) / WORD_STACK_CONTENT_VH);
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

/* ═══════════════════════════════════════════════════════════════════════════
   THE INTERLUDES — dark water fills the frame between the steps

   Owner, 2026-09-04: *"For the paragraph text maybe in between each of the
   steps in the footage, have a dark overlay appear going from the bottom up
   until it covers the entire screen. It's like a wave, like water filling
   the phone. It's a dark overlay that starts from the bottom going up till
   the entire screen is kind of dark, with the paragraph in white text over
   it. As you scroll more this animation happens while you scroll and just
   extends the scroll length to fit this in. Do this in between each step.
   For exiting the animation you just keep on scrolling and the text
   disappears. The overlay goes down like the wave, like water draining, and
   you keep scrolling and it moves on to the footage starting to play again.
   And obviously the footage pauses when this overlay thing starts."*

   ⚠️ EACH ONE SITS ON A LANDING, AND THAT IS WHAT MAKES THE PAUSE CLEAN. The
   paragraph for a step comes AFTER that step's cross-out, and a word is
   crossed out as the NEXT word lands (`wordStrike`). So interlude k pauses
   the content timeline at landing k+1 exactly: the previous word is fully
   struck, the new one has just come to rest, and `videoTimeForProgress` is
   sitting on a cue-sheet boundary (7.0s, 16.0s, 20.0s) — the frame between
   two steps of the footage, which is where the owner asked for it.

   The third paragraph is "Auto Warmup + Posting", so it sits after warm-up's
   cross-out and BEFORE the posting footage plays; posting then runs and the
   exit flood follows as before.

   ⛔ THE SCROLL IS INSERTED, NOT BORROWED. `contentProgress` holds still for
   `WORD_STACK_INTERLUDE_VH` of raw track at each `at`, then carries on from
   the same value. The words' 400svh and the flood's 340svh are untouched, so
   both hand-offs (statement → stack, stack → ribbon) are the pixels they were.

   ⬅️ THE WATER FILLS THE PHONE, NOT THE VIEWPORT (2026-09-04). The first
   version put a fixed dark layer over the whole frame; the owner rejected the
   placement outright: *"this should be on the phone not a separate overlay,
   these feature paragraphs should be on the phone"*. Every number in this
   block is unchanged — the windows, the plateau, the five beats — but they are
   read by `InterludeScreen` in `Phone3D.tsx`, which composites the paused
   frame, the rising water and the paragraph into the phone's own 720x1566
   screen texture. The viewport is never covered.
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * Where each interlude pauses the content timeline, in CONTENT progress. The
 * `key` is the catalogue suffix (`wordStack.interlude.<key>.heading/body`).
 */
export const WORD_STACK_INTERLUDES = [
  { key: "ideation", at: WORD_STACK_LANDINGS[1] },
  { key: "editing", at: WORD_STACK_LANDINGS[2] },
  { key: "warmupPosting", at: WORD_STACK_LANDINGS[3] },
] as const;

/** Where interlude `k`'s window starts, in svh of the raw track. */
export function interludeStartVh(k: number): number {
  return (
    WORD_STACK_INTERLUDES[k].at * WORD_STACK_CONTENT_VH +
    k * WORD_STACK_INTERLUDE_VH
  );
}

/** Interlude `k`'s window on the RAW track, 0..1. */
export function interludeWindow(k: number): readonly [number, number] {
  const s = interludeStartVh(k) / WORD_STACK_TRACK_VH;
  return [s, s + WORD_STACK_INTERLUDE_VH / WORD_STACK_TRACK_VH];
}

/** Which interlude the raw track progress `p` is inside, or -1. */
export function activeInterlude(p: number): number {
  const u = clamp01(p) * WORD_STACK_TRACK_VH;
  for (let k = 0; k < WORD_STACK_INTERLUDES.length; k++) {
    const s = interludeStartVh(k);
    if (u >= s && u < s + WORD_STACK_INTERLUDE_VH) return k;
  }
  return -1;
}

/** Interlude `k`'s own 0..1 at raw track progress `p`. */
export function interludeProgress(p: number, k: number): number {
  const u = clamp01(p) * WORD_STACK_TRACK_VH;
  return clamp01((u - interludeStartVh(k)) / WORD_STACK_INTERLUDE_VH);
}

/* ════════════════════════════════════════════════════════════════════════════
   THE NAV'S FEATURE ANCHORS

   Owner, 2026-09-04: *"For the nav bar why is pricing The only item on there
   should be all the different main features on there too. Like auto-posting,
   auto-warm-up, editing"*.

   ⚠️ THE PAGE EXPLAINS ALL THREE INSIDE THIS PINNED TRACK, NOT IN A CARD.
   `FEATURE_CARDS` covers the MINOR features (agent, planner, drive, earnings,
   portfolio); the three the owner named are the interludes on the phone
   screen. So a nav link to any of them is a hash link into 1100svh of pinned
   scroll, and the only thing that decides whether it lands on a readable
   paragraph or on blank water is the OFFSET, which is what this block owns.

   ⚠️ WARMUP AND POSTING SHARE ONE PARAGRAPH, AND THE TWO LINKS ARE HONEST
   ABOUT IT. `wordStack.interlude.warmupPosting` is headed "Ripple Auto Warmup
   + Posting" and its body explains both ("...handles auto warmup and posting
   from phone farms..."). There is no separate posting paragraph to point at,
   so both links land inside that one window, at two different beats of its
   readable plateau rather than at the same pixel.

   ⛔ DO NOT MOVE AN ANCHOR OUTSIDE `[textIn[1], textOut[0]]`. Outside that the
   paragraph is mid-fade or absent and the click reports success onto a blank
   phone, which is the same failure a dead `#` anchor is.
   ════════════════════════════════════════════════════════════════════════════ */

/**
 * Where inside an interlude's own window a nav jump should land, as that
 * window's 0..1. Both sit on the plateau where `interludeTextOpacity` is
 * exactly 1 (`textIn[1]` = 0.44 through `textOut[0]` = 0.6) and the water is
 * fully up, so the paragraph is at full strength the moment the jump settles.
 */
export const INTERLUDE_ANCHOR_Q = 0.5;
export const INTERLUDE_ANCHOR_Q_SECOND = 0.56;

/**
 * The nav's three feature links, each bound to the interlude that explains it.
 *
 * `id` is the DOM id the anchor carries and the `#hash` the nav points at;
 * `labelKey` is the catalogue suffix under `nav.`. Both files read this array
 * rather than repeating the ids, so a rename cannot leave the nav pointing at
 * an anchor that no longer exists.
 */
export const WORD_STACK_NAV_ANCHORS = [
  { id: "auto-posting", labelKey: "autoPosting", interlude: 2, q: INTERLUDE_ANCHOR_Q_SECOND },
  { id: "auto-warmup", labelKey: "autoWarmup", interlude: 2, q: INTERLUDE_ANCHOR_Q },
  { id: "editing", labelKey: "editing", interlude: 1, q: INTERLUDE_ANCHOR_Q },
] as const;

/**
 * How far below the TRACK'S TOP EDGE, in svh, a zero-size anchor must sit so
 * that a hash jump to it leaves the track at raw progress `q` through
 * interlude `k`.
 *
 * ⚠️ THE DIVISOR IS THE TRACK'S SCROLLABLE RANGE, NOT ITS HEIGHT. `useScroll`
 * in WordStack.tsx runs `["start start", "end end"]`, so progress 1 is reached
 * when the track's BOTTOM meets the viewport's bottom: the scroll it spends is
 * `WORD_STACK_TRACK_VH - 100` viewport heights, not `WORD_STACK_TRACK_VH`.
 * Using the raw height here would land every jump ~9% short, which on this
 * track is a whole interlude window out.
 *
 * ⛔ THE `scroll-margin-top` IS NOT INCLUDED. `[data-landing-anchor]` in
 * app/globals.css parks a target 68px below the viewport top so the floating
 * pill never covers it; the caller adds that clearance back to this offset in
 * CSS (`calc(<vh>svh + max(var(--nav-height), 68px))`) so the token stays in
 * one place.
 */
export function interludeAnchorVh(k: number, q: number): number {
  const u = interludeStartVh(k) + clamp01(q) * WORD_STACK_INTERLUDE_VH;
  return (u / WORD_STACK_TRACK_VH) * (WORD_STACK_TRACK_VH - 100);
}

/**
 * THE FIVE BEATS OF ONE INTERLUDE, as fractions of its own window. In the
 * owner's order: the water rises and covers the frame; the paragraph comes
 * up (12px rise + fade); it is read; it fades out FIRST; then the water
 * drains back down and the footage resumes.
 *
 * ⚠️ THE DRAIN ENDS BEFORE THE WINDOW DOES. The last ~6svh of the window are
 * slack: the water is off the glass before the content timeline moves again,
 * so the footage never resumes underneath a still-draining wave.
 */
export const WORD_STACK_INTERLUDE = {
  rise: [0, 0.3] as const,
  textIn: [0.32, 0.44] as const,
  textOut: [0.6, 0.7] as const,
  drain: [0.72, 0.94] as const,
} as const;

/** How far up the frame the dark water stands during interlude `k`, 0..1. */
export function interludeWater(q: number): number {
  const I = WORD_STACK_INTERLUDE;
  if (q < I.rise[1]) return floodEase((q - I.rise[0]) / (I.rise[1] - I.rise[0]));
  if (q < I.drain[0]) return 1;
  return 1 - floodEase((q - I.drain[0]) / (I.drain[1] - I.drain[0]));
}

/** The paragraph's opacity inside one interlude, 0..1. */
export function interludeTextOpacity(q: number): number {
  const I = WORD_STACK_INTERLUDE;
  const fadeIn = clamp01((q - I.textIn[0]) / (I.textIn[1] - I.textIn[0]));
  const fadeOut = 1 - clamp01((q - I.textOut[0]) / (I.textOut[1] - I.textOut[0]));
  return Math.min(fadeIn, fadeOut);
}

/**
 * How far below its rest the paragraph starts, in SCREEN-TEXTURE px.
 *
 * ⬅️ 12 -> 16 (2026-09-04). Owner, rejecting the viewport overlay: *"this
 * should be on the phone not a separate overlay, these feature paragraphs
 * should be on the phone"*. The paragraph is now drawn into the phone's
 * 720x1566 screen texture, which is displayed at roughly 0.45x on a 1440px
 * viewport, so the old 12 DOM px read as five. 16 texture px is the same
 * gesture at the size it is actually seen.
 */
export const INTERLUDE_TEXT_RISE = 16;

/** The paragraph's rise, in screen-texture px: it arrives from below its rest. */
export function interludeTextRise(q: number): number {
  const I = WORD_STACK_INTERLUDE;
  return (
    INTERLUDE_TEXT_RISE *
    (1 - clamp01((q - I.textIn[0]) / (I.textIn[1] - I.textIn[0])))
  );
}

/**
 * The water's cover as a function of the RAW track, 0 everywhere outside the
 * three windows — one continuous curve the overlay can spring and map, with
 * no seam at either edge of any interlude.
 */
export function interludeCover(p: number): number {
  const k = activeInterlude(p);
  return k < 0 ? 0 : interludeWater(interludeProgress(p, k));
}

/** The paragraph's opacity on the RAW track; 0 outside the windows. */
export function interludeTextOpacityAt(p: number): number {
  const k = activeInterlude(p);
  return k < 0 ? 0 : interludeTextOpacity(interludeProgress(p, k));
}

/** The paragraph's rise on the RAW track, screen-texture px. */
export function interludeTextRiseAt(p: number): number {
  const k = activeInterlude(p);
  return k < 0 ? INTERLUDE_TEXT_RISE : interludeTextRise(interludeProgress(p, k));
}

/**
 * Seconds into the recording at RAW track progress `p`: the cue sheet
 * through the plateaued content timeline. Flat across every interlude — the
 * footage pauses on the frame it reached and resumes from that same frame.
 */
export function videoTimeForTrack(p: number): number {
  return videoTimeForProgress(contentProgress(p));
}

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
  /** The last word is crossed out here. */
  strike: [0.9, 0.95] as const,
  /**
   * ⬅️ `fade` IS GONE, AND `sceneOutroOpacity` WITH IT. The left scene used
   * to fade to nothing over 0.95..1. Owner, 2026-09-03: *"Right now the phone
   * is fading after posting is getting crossed out in section 2. Don't make
   * it fade."* The scene's phone now stays put until the 3D phone
   * (`Phone3D`) lifts it off the panel during the flood — see
   * `WORD_STACK_FLOOD.flight`.
   */
};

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
/**
 * ⚠️ THE THREE BEATS, AND WHAT THEY ARE WORTH IN SCROLL. The flood owns
 * `WORD_STACK_TRACK_VH - 400` = 240svh, so at these fractions:
 *
 *   advance   0    .. 0.50   ~170svh   the water slumps, swishes and fills
 *   clear     0.53 .. 0.64   ~37svh    the words fade off the blue
 *   hand-off  0.64 .. 1      ~122svh   plain blue, nothing drawn on it
 *
 * The advance used to be worth 62svh, which is where *"the wave effect goes by
 * too fast while scrolling"* came from.
 *
 * ⛔ THE HAND-OFF TAIL IS NOT SLACK, AND IT IS THE LONGEST OF THE THREE. It is
 * what section three overlaps its own pinned frame onto: 122svh of settled,
 * flat, full-bleed `--landing-blue` with the words gone, the surface off the
 * top of the screen and no foam left anywhere. Shortening it puts the ribbon's
 * helix on screen while this section is still moving.
 */
export const WORD_STACK_FLOOD = {
  /**
   * ⬅️ THE ORDER FLIPPED AGAIN, ON THE OWNER'S NEWEST RULING. It was
   * advance → cover → clear (*"blue should cover the screen before the text
   * fades"*). Then, 2026-09-03, watching the phone fly with the words still
   * up: *"The timing is also off… The text that's being crossed out should
   * already be gone when it reaches the middle… the text disappears first and
   * then the phone starts moving."* So the words clear FIRST, on the still
   * blue panel; then the phone lifts off and the water sweeps the white half
   * behind it; then a plain-blue hold for the ribbon to pin on.
   */
  /** The words fade off the blue across this window, nothing else moving. */
  clear: [0, 0.1] as const,
  /** The 3D phone lifts off the scene and flies to the centre across this. */
  flight: [0.12, 0.62] as const,
  /** The water starts with the flight and has covered the viewport by here. */
  cover: 0.62,
};

/**
 * How far the water has advanced, 0..1, at flood progress `p`.
 *
 * ⚠️ IT REACHES 1 AT `cover`, NOT AT 1. That is what buys the last third of
 * the flood window for the word fade and the hand-off frame — the advance is
 * finished while the timeline is not.
 */
export function floodAdvance(p: number): number {
  const [from] = WORD_STACK_FLOOD.flight;
  return floodEase(clamp01((p - from) / (WORD_STACK_FLOOD.cover - from)));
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

/* ─── The water ───────────────────────────────────────────────────────────── */

/**
 * ═══ ONE BODY OF LIQUID, WITH ONE SURFACE ═════════════════════════════════
 *
 * Owner, 2026-09-03, rejecting the previous two attempts outright: *"you got
 * this transition effect completely wrong I mean the blue on the right should
 * turn into liquid and swish around and level itself out until it fills to
 * the top and everything is blue"*.
 *
 * ⬅️ WHAT BOTH EARLIER VERSIONS GOT WRONG, because the mistake is the same one
 * twice and it is worth naming:
 *
 *   1. A painted FRONT sliding left. A vertical wall of water translating
 *      sideways at constant height is a wipe. Water falls.
 *   2. A POUR: a diagonal tongue running down-left plus a pool rising from the
 *      bottom. Better physics, still wrong — it was TWO objects, so it read as
 *      a striped waterfall next to a puddle while the right panel sat there as
 *      a hard rectangle behind them.
 *
 * Both treated the water as something ARRIVING. It is not: the right panel's
 * blue IS the water. Nothing new comes on screen — the mass that is already
 * there stops being a rectangle, slumps, spreads and settles.
 *
 * ⚠️ SO THERE IS EXACTLY ONE SHAPE, and it is a function `y(x)` across the
 * FULL width of the viewport:
 *
 *     surface(x) = level + tilt · (x − ½) + ripples(x)
 *
 * At progress 0 the tilt is enormous (about 2.4 viewport heights across the
 * width), which puts the surface below the bottom-left corner and above the
 * top-right one — so the water covers the right half and nothing else, exactly
 * coincident with the panel that is already painted there. Nothing appears to
 * happen. As progress runs, the tilt decays through a damped oscillation (the
 * swish), the level rises, and the ripples flatten: the same body of water
 * spreads left, rocks, and levels out until its surface leaves the top of the
 * screen.
 *
 * ⛔ A SINGLE-VALUED `y(x)` CANNOT DESCRIBE A VERTICAL SEAM, and that is
 * accepted rather than worked around. At progress 0 the boundary is a very
 * steep diagonal, not a vertical line — invisible, because the static blue
 * panel is behind it and the diagonal only becomes visible once it has moved
 * off that panel and onto the white. The alternative (a real fluid solver, or
 * a shape that is not a function of x) buys nothing a visitor can see.
 */

/** The painted tones, lightest at the crest. Flat, never a gradient — flat
 *  colour inside a drawn line is the whole visual grammar of illustration. */
export const FLOOD_TONES = {
  foam: "#FFFFFF",
  crest: "#7FA5F2",
  band: "#2A5BD0",
} as const;

/** Where the water's surface sits at `x` (0..1 across the viewport), as a
 *  fraction of the viewport height measured UP from the bottom. */
export function waterSurfaceAt(
  x: number,
  level: number,
  tilt: number,
  ripple: number,
  phase: number,
): number {
  const waves =
    Math.sin(2 * Math.PI * (2.3 * x + phase)) * 0.6 +
    Math.sin(2 * Math.PI * (4.1 * x - phase * 1.4)) * 0.28 +
    Math.sin(2 * Math.PI * (7.3 * x + phase * 0.6)) * 0.12;
  return level + tilt * (x - 0.5) + waves * ripple;
}

/**
 * The surface as SVG paths in a 100x100 box (y down), closed to the bottom.
 *
 * ⚠️ THIS `d` IS REBUILT EVERY FRAME, AND THAT IS A DELIBERATE EXCEPTION TO
 * THIS FILE'S "transform and opacity only" RULE. A surface that LEVELS OUT
 * cannot be a static path being moved: the shape itself has to change, because
 * flattening a curve is not a translation, a rotation or a scale. Two previous
 * attempts respected the rule by animating rigid shapes, and both read as
 * cardboard — which is exactly what the owner said.
 *
 * The cost is bounded and small: `SAMPLES` points, one `d` attribute write per
 * frame on three paths, and no layout or style recalculation of anything else.
 * 72 samples is under 1.4% of the width per segment, which is smooth at 1440
 * and well under a millisecond to build.
 */
const SAMPLES = 72;

export function waterPaths(
  level: number,
  tilt: number,
  ripple: number,
  phase: number,
): { body: string; crest: string; band: string; foam: string } {
  const top: string[] = [];
  const under: string[] = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const x = i / SAMPLES;
    const h = waterSurfaceAt(x, level, tilt, ripple, phase);
    // 100 - h*100 converts "height up from the bottom" into SVG's y-down.
    const y = 100 - h * 100;
    top.push(`${(x * 100).toFixed(2)},${y.toFixed(2)}`);
    under.push(`${(x * 100).toFixed(2)},${(y + 3.2).toFixed(2)}`);
  }
  const crest = `M${top.join(" L")}`;

  /**
   * Foam where the water hits the walls and where it is steepest — the
   * splashes. A handful of discs drawn as one path, so the whole treatment is
   * four attribute writes rather than a dozen elements.
   */
  const blobs: string[] = [];
  for (const [x, r] of [
    [0.02, 2.4],
    [0.07, 1.5],
    [0.31, 1.9],
    [0.63, 1.6],
    [0.93, 1.5],
    [0.98, 2.2],
  ] as const) {
    const y = 100 - waterSurfaceAt(x, level, tilt, ripple, phase) * 100;
    // Only draw a blob that is actually on screen; one clamped to the edge
    // reads as a sticker, not as spray.
    if (y < -6 || y > 106) continue;
    const cx = x * 100;
    blobs.push(
      `M${(cx - r).toFixed(2)},${y.toFixed(2)}a${r},${r} 0 1,0 ${(r * 2).toFixed(2)},0a${r},${r} 0 1,0 ${(-r * 2).toFixed(2)},0`,
    );
  }

  return {
    body: `${crest} L100,110 L0,110 Z`,
    crest,
    band: `M${under.join(" L")}`,
    foam: blobs.join(" "),
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE SIDE WAVE'S LEADING EDGE — ONE CONTINUOUS CURVE

   Owner, 2026-09-03: *"honestly revert back to the side wave thing"*, then, on
   the restored version: *"the waves are being choppy"*.

   ⬅️ WHY IT WAS CHOPPY, MEASURED RATHER THAN GUESSED. The original side wave
   built its front from THREE separate SVG layers, each a `floodWavePath` in
   its own box, each translated vertically by its own drift so the composite
   silhouette changed as they slid past each other. Probed on the real page at
   1440x900, mid-flood, the three boxes were:

     layer A  x=336  w=187  translateY -357px   spans y -504 … 745
     layer B  x=394  w=130  translateY +262px   spans y  115 … 1364
     layer C  x=437  w= 86  translateY +116px   spans y  -30 … 1219

   Each box is finite, and the drift is far larger than the 24% overshoot meant
   to hide its ends — so a layer's BOX EDGE lands inside the viewport. Above
   y=745 the union's leftmost extent is min(A,B,C) ≈ 336; below it, layer A is
   simply not there and the extent jumps to min(B,C) ≈ 394. That is a ~58px
   HARD HORIZONTAL STEP in the water's edge, two thirds of the way down, which
   is exactly what the owner drew a box around. It was never a tuning problem
   and no amount of overshoot fixes it: three finite boxes at different offsets
   will always have edges somewhere.

   ⛔ SO THE DRIFT MOVED FROM THE TRANSFORM INTO THE PHASE. There is ONE path
   now, spanning the full height, and the three crest sets are three SINE
   COMPONENTS inside it whose phases advance at different rates. The layering
   the owner liked is preserved exactly — the silhouette still never repeats
   down the height or in time — but a sum of sines has no box, so it has no
   edge, so it cannot step. `floodEdgeLine` and `floodEdgePath` share one
   generator, so the crest highlight can never drift off the body it sits on.

   ⚠️ THE `d` IS REBUILT PER FRAME, A DELIBERATE EXCEPTION TO THIS SECTION'S
   "transform and opacity only" RULE. It has to be: a crest set whose phase
   moves is not a translation of a fixed shape. The cost is bounded and known —
   160 samples, three sines each, two `d` writes per frame, and no layout or
   style recalculation of anything else. Measured at 60fps on the real page.
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * Amplitude taper. The crest flattens to the mid-line at the very top and
 * bottom so no crest is sliced off by the edge of the viewport.
 *
 * ⛔ SMOOTHSTEP, AND NOT `sin(pi*t)` OR `t ** 0.45`. Both were tried:
 *   · `t ** 0.45` has an INFINITE derivative at 0 and 1, so the amplitude
 *     ramped vertically at both ends and put a genuine corner into a curve
 *     whose entire purpose is that it has none.
 *   · `sin(pi*t)` is smooth but peaks only at the exact middle, so the crests
 *     are at half amplitude across most of the height and the wave reads as
 *     one long bulge rather than as water.
 * Smoothstep over the outer 12% is flat through the middle 76% and has a
 * finite derivative everywhere.
 */
function edgeTaper(t: number): number {
  const e = 0.12;
  const s = (u: number) => (u >= 1 ? 1 : u <= 0 ? 0 : u * u * (3 - 2 * u));
  return s(t / e) * s((1 - t) / e);
}

/** Where the water's edge sits at height `t` (0 top, 1 bottom), in 0..100. */
function edgeAt(t: number, phase: number): number {
  const mid = 100 - FLOOD_EDGE_AMP;
  // ⚠️ THE THREE WAVE COUNTS ARE DELIBERATELY NOT HARMONICS OF EACH OTHER, and
  // neither are their phase rates. Harmonics would repeat down the height and
  // return to the same silhouette every cycle of the slowest one.
  const w =
    Math.sin(2 * Math.PI * (1.6 * t + phase)) * 0.6 +
    Math.sin(2 * Math.PI * (2.77 * t + phase * 2.1)) * 0.28 +
    Math.sin(2 * Math.PI * (0.66 * t + phase * 0.7)) * 0.12;
  return mid + w * FLOOD_EDGE_AMP * edgeTaper(t);
}

/** Crest depth, in the 0..100 box's own units. */
export const FLOOD_EDGE_AMP = 34;

/**
 * The water body: down the wavy edge, then out to the right and back.
 * Everything to the RIGHT of the curve is water.
 */
export function floodEdgePath(phase: number, samples = 160): string {
  const pts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    pts.push(`${edgeAt(t, phase).toFixed(2)},${(t * 1000).toFixed(1)}`);
  }
  return `M${pts.join(" L")} L120,1000 L120,0 Z`;
}

/**
 * The SAME curve as an OPEN polyline, for stroking the crest highlight.
 *
 * ⛔ A CLOSED PATH MUST NOT BE STROKED. `floodEdgePath` closes with
 * `L120,1000 L120,0 Z`, the straight right-hand side that turns the curve into
 * a filled body. Stroking that draws a bright vertical hairline down the
 * middle of the water, where the closure runs — a seam in the one element
 * whose whole job is to have none. It shares the generator rather than
 * repeating the maths, so the line cannot drift off the edge it sits on.
 */
export function floodEdgeLine(phase: number, samples = 160): string {
  const filled = floodEdgePath(phase, samples);
  return filled.slice(0, filled.indexOf(" L120,"));
}

/**
 * How far the crest phases travel across the whole flood. Small: the crests
 * should breathe as the front crosses, not scroll past like a barber's pole.
 */
export function floodEdgePhase(advance: number): number {
  return WORD_STACK_SEAM.phase + advance * 0.85;
}

/**
 * THE SEAM IS A WAVE, AND IT IS SHARED.
 *
 * Owner, 2026-09-03: *"The wave transition to the middle of the screen is
 * kinda weird because the wave then disappears for some reason. Keep the wave
 * still there. Don't make it fade. And then obviously for the next section the
 * wave just continues and then fills the whole screen with blue so it just
 * makes sense for the wave to still be there. It's like a continuation of the
 * animation transition."*
 *
 * So the word stack's blue panel does not end on a straight line: its left
 * edge is the flood's crest, held still at `phase`, sitting on the seam at
 * `x` (of the stage width, `md` and up) for the whole section — and the exit
 * flood STARTS from exactly that crest (`floodEdgePhase(0) === phase`, body
 * at `x`) and sweeps left. The statement section above settles its own wave
 * to this same shape, so its last frame and this section's first frame are
 * one picture. Below `md` the panels stack and the seam is horizontal at
 * `yMobile` of the stage (the white panel is `40svh` of a `100svh - nav`
 * stage). The crest band is `2 × amplitude` wide, centred on the seam.
 */
export const WORD_STACK_SEAM = {
  x: 0.5,
  yMobile: 0.426,
  phase: 0.35,
  /**
   * Half the crest band, as a fraction of the stage: the crest peaks reach
   * `x - amplitude` into the white and its troughs `x + amplitude` into the
   * blue, so the wave is CENTRED on the seam. Owner: *"The wave is going too
   * far. It needs to go to the middle of the screen. Also the wave should be
   * attached… there's a thin border between them."* The blue panel's own
   * left edge sits at `x + amplitude`, behind the crest's troughs, so no
   * straight edge is ever visible.
   */
  amplitude: 0.04,
} as const;

/**
 * THE SCREEN RECORDING'S CUE SHEET. Owner, 2026-09-03: *"Use this video on the
 * phone instead of all the animations and stuff you've generated. 1–6 seconds
 * is the inspo. 6–7 seconds [the swipe between]. 6–16 seconds is editing.
 * 16–20 seconds is warm-up. 20–23 seconds is posting."* Seconds into
 * `public/landing/devices/phone-screen.mp4`, mapped onto CONTENT progress:
 * each beat plays across its word's dwell (landing to landing), the swipe
 * across the last `swipe` of the first dwell.
 */
export const WORD_STACK_VIDEO = {
  inspo: [1, 6] as const,
  swipe: [6, 7] as const,
  editing: [7, 16] as const,
  warmup: [16, 20] as const,
  posting: [20, 23] as const,
  /** Content progress spent on the swipe, just before word 2 lands. */
  swipeWindow: 0.04,
} as const;

/** Seconds into the recording at content progress `p`. Pure, reversible. */
export function videoTimeForProgress(p: number): number {
  const v = WORD_STACK_VIDEO;
  const [l1, l2, l3] = [WORD_STACK_LANDINGS[1], WORD_STACK_LANDINGS[2], WORD_STACK_LANDINGS[3]];
  const seg = (a: number, b: number, from: number, to: number) =>
    from + (to - from) * clamp01((p - a) / (b - a));
  const swipeAt = l1 - v.swipeWindow;
  if (p < swipeAt) return seg(0, swipeAt, v.inspo[0], v.inspo[1]);
  if (p < l1) return seg(swipeAt, l1, v.swipe[0], v.swipe[1]);
  if (p < l2) return seg(l1, l2, v.editing[0], v.editing[1]);
  if (p < l3) return seg(l2, l3, v.warmup[0], v.warmup[1]);
  return seg(l3, 1, v.posting[0], v.posting[1]);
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

/* ─── The water's choreography ────────────────────────────────────────────── */

/**
 * The three numbers the surface is made of, each a pure function of the eased
 * advance so the whole thing runs backwards on a scroll up.
 *
 *   MELT   the tilt collapses from 2.4 (the right panel, effectively vertical)
 *          toward level, so the mass slumps left
 *   SLOSH  a damped oscillation rides on the tilt: the surface rocks past
 *          level and back, decaying
 *   FILL   the level rises until the surface leaves the top of the screen
 */

/** How much higher the right edge sits than the left, in viewport heights. */
export function waterTilt(advance: number): number {
  // The steep start decays fast; what is left is the rocking.
  const settle = Math.pow(1 - clamp01(advance / 0.55), 2.2) * 2.4;
  return settle + swish(advance) * 0.42;
}

/** The surface's height at mid-screen, in viewport heights. */
export function waterLevel(advance: number): number {
  /**
   * ⛔ IT STARTS AT EXACTLY ZERO, AND THE 0.06 THAT USED TO BE HERE WAS A
   * VISIBLE BUG. Owner, looking at the section long before the transition:
   * *"also why is there already a corner poking out"*.
   *
   * With a level of 0.06 and the opening tilt, the surface crossed the seam
   * six percent of a viewport ABOVE the bottom — so a blue wedge sat in the
   * bottom-right of the white panel through the whole word section, four
   * viewports before the flood it belonged to. At 0 the surface passes exactly
   * through the seam's foot and everything left of it is below the floor.
   */
  const u = clamp01((advance - 0.12) / 0.88);
  return (1 - Math.pow(1 - u, 2.05)) * 1.2;
}

/** Ripple amplitude, in viewport heights. Gone by the time it is flat. */
export function waterRipple(advance: number): number {
  const grow = clamp01(advance / 0.18);
  const calm = 1 - clamp01((advance - 0.42) / 0.5);
  return grow * calm * 0.035;
}

/** The travelling phase of the ripples. Monotonic, so they never reverse. */
export function waterPhase(advance: number): number {
  return advance * 1.15;
}

/**
 * THE SWISH. A damped oscillation: the body rocks after it slumps and settles
 * as it fills.
 *
 * ⛔ IT DECAYS TO EXACTLY ZERO BEFORE THE END, and that is not a detail: the
 * section has to settle to a FLAT full-bleed frame for section three to
 * continue without a seam. A surface still rocking by a fraction of a percent
 * at `advance = 1` puts a visible wedge across the hand-off. The trailing
 * `(1 - u)` is what guarantees the exact zero, rather than the exponential's
 * merely-very-small tail.
 */
const SWISH_START = 0.16;
const SWISH_CYCLES = 1.75;
const SWISH_DECAY = 3.4;

function swish(advance: number): number {
  const u = clamp01((advance - SWISH_START) / (0.9 - SWISH_START));
  if (u <= 0 || u >= 1) return 0;
  return (
    Math.sin(2 * Math.PI * SWISH_CYCLES * u) *
    Math.exp(-SWISH_DECAY * u) *
    (1 - u)
  );
}
