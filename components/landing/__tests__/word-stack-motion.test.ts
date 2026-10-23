/**
 * The word-stack timeline, pinned.
 *
 * ⚠️ THIS IS THE ONLY PLACE THE SECTION CAN BE PROVED. `useScroll` needs a
 * layout engine and reports 0 forever in jsdom, so a component render can show
 * that the section mounted and nothing else — not that the words land in
 * order, not that the scenes tile the track, not that the whole thing is
 * assembled before the track runs out. All of that is arithmetic in
 * `word-stack-motion.ts`, and all of it is here.
 *
 * Owner, 2026-09-03: *"as you scroll, big words should come down and kind of
 * stack on top of each other ... the words should be editing, warmup, posting,
 * inspo"*, and *"on the left should be like a Cool animated graphic of the
 * thing ... as you scroll it changes to warm up ... And then as you scroll it
 * turns into posting"*.
 */
import { describe, it, expect } from "vitest";
import {
  WORD_STACK_FALL,
  WORD_STACK_LANDINGS,
  WORD_STACK_FLOOD_START,
  WORD_STACK_TRACK_VH,
  WORD_STACK_WORDS,
  contentProgress,
  floodProgress,
  activeSceneIndex,
  sceneOpacity,
  sceneProgress,
  sceneStackCoverage,
  sceneWindow,
  wordFallStart,
  wordOffsetPercent,
  wordOpacity,
  wordStrike,
  WORD_STACK_FLOOD,
  WORD_STACK_OUTRO,
  WORD_STACK_SEAM,
  WORD_STACK_VIDEO,
  videoTimeForProgress,
  floodEdgePhase,
  floodAdvance,
  floodEase,
  waterLevel,
  waterPaths,
  waterPhase,
  waterRipple,
  waterSurfaceAt,
  waterTilt,
  wordsClearOpacity,
  WORD_STACK_CONTENT_VH,
  WORD_STACK_EXIT_VH,
  WORD_STACK_INTERLUDE,
  WORD_STACK_INTERLUDES,
  WORD_STACK_INTERLUDE_VH,
  activeInterlude,
  interludeCover,
  interludeProgress,
  interludeTextOpacity,
  interludeTextOpacityAt,
  INTERLUDE_TEXT_RISE,
  interludeTextRise,
  interludeWater,
  interludeWindow,
  videoTimeForTrack,
} from "../word-stack-motion";

const COUNT = WORD_STACK_WORDS.length;
/** A fine sweep of the whole track, so no assertion below rests on 4 samples. */
const SWEEP = Array.from({ length: 1001 }, (_, i) => i / 1000);

describe("the four words are the four the owner named, in his order", () => {
  it("lands inspo, editing, views, posting — so the pile READS posting-first", () => {
    /*
     * ⚠️ THIS ARRAY IS THE REVERSE OF WHAT THE FINISHED STACK READS. The stack
     * piles UPWARD (`flex-col-reverse`), so index 0 lands first and sits
     * LOWEST. Top to bottom the visitor sees:
     *
     *     posting / warmup / editing / inspo
     *
     * ⬅️ It was `editing, warmup, posting, inspo` — inspo at the TOP of the
     * pile. Owner, 2026-09-03: *"swap the order of this to inspo at the bottom
     * then the rest of the order is fine"*.
     *
     * The new order is also the real workflow — find the inspiration, cut the
     * video, warm the account, post it — which is why it reads right and not
     * merely different.
     */
    // ⬅️ 2026-10-21: the third word was "warmup". Warm-up was boosted
    // posting's phone farm, which has ended, so it reads "views" now.
    expect(WORD_STACK_WORDS.map((w) => w.key)).toEqual([
      "inspo",
      "editing",
      "views",
      "posting",
    ]);
  });

  it("alternates blue and black, starting blue", () => {
    // Owner: *"some words come down as blue and some black"*. Alternating is
    // the only reading of "some/some" that is a rule rather than a mood, and
    // it is what makes the stack read as one object.
    expect(WORD_STACK_WORDS.map((w) => w.tone)).toEqual([
      "blue",
      "ink",
      "blue",
      "ink",
    ]);
  });

  it("has one landing per word, and one scene per word", () => {
    expect(WORD_STACK_LANDINGS).toHaveLength(COUNT);
  });
});

describe("the fall timeline", () => {
  it("lands the words strictly in order, no two at once", () => {
    for (let i = 1; i < COUNT; i++) {
      expect(WORD_STACK_LANDINGS[i]).toBeGreaterThan(WORD_STACK_LANDINGS[i - 1]);
    }
  });

  it("never starts a word before the one above it has landed", () => {
    // This is what makes it a STACK. If word 3 started falling while word 2
    // was still in the air they would cross, and the section would read as
    // confetti rather than as a pile.
    for (let i = 1; i < COUNT; i++) {
      expect(wordFallStart(i)).toBeGreaterThanOrEqual(
        WORD_STACK_LANDINGS[i - 1],
      );
    }
  });

  it("gives the first word a run-up and the last one a hold", () => {
    // A word that has landed at progress 0 was never seen to fall; a word that
    // lands at 1 is gone before it is read.
    expect(wordFallStart(0)).toBeGreaterThan(0.05);
    expect(WORD_STACK_LANDINGS[COUNT - 1]).toBeLessThan(0.95);
  });

  it("is fully assembled before the track runs out", () => {
    for (let i = 0; i < COUNT; i++) {
      expect(wordOffsetPercent(1, i)).toBeCloseTo(0, 6);
      expect(wordOpacity(1, i)).toBe(1);
    }
  });

  it("starts with nothing on screen and every word above its slot", () => {
    for (let i = 0; i < COUNT; i++) {
      expect(wordOpacity(0, i)).toBe(0);
      expect(wordOffsetPercent(0, i)).toBeLessThan(-50);
    }
  });

  it("brings each word DOWN — the offset never goes back above its start", () => {
    for (let i = 0; i < COUNT; i++) {
      const start = wordOffsetPercent(0, i);
      for (const p of SWEEP) {
        expect(wordOffsetPercent(p, i)).toBeGreaterThanOrEqual(start - 1e-9);
      }
    }
  });

  it("overshoots and settles, rather than easing flatly into place", () => {
    // The overshoot is what makes it read as a dropped object. Every word must
    // pass BELOW its resting line at some point in its own fall.
    for (let i = 0; i < COUNT; i++) {
      const below = SWEEP.filter(
        (p) =>
          p > wordFallStart(i) &&
          p < WORD_STACK_LANDINGS[i] &&
          wordOffsetPercent(p, i) > 0.5,
      );
      expect(below.length).toBeGreaterThan(0);
    }
  });

  it("shoves the words below when a new one lands on them", () => {
    /**
     * ⛔ THE ASSERTION THAT MAKES THIS A STACK AND NOT FOUR REVEALS. Owner:
     * *"stack on top of each other"*. After word 0 has landed it must still
     * be disturbed by word 1 arriving — otherwise nothing was ever stacked on
     * anything and the four words merely appeared in sequence.
     */
    const afterFirstLanded = SWEEP.filter(
      (p) => p > WORD_STACK_LANDINGS[0] && p < 1,
    );
    const disturbed = afterFirstLanded.filter(
      (p) => Math.abs(wordOffsetPercent(p, 0)) > 0.5,
    );
    expect(disturbed.length).toBeGreaterThan(0);

    // …and the impact decays UP the stack: the word directly under an impact
    // moves more than one further away from it.
    const hit = WORD_STACK_LANDINGS[2];
    const near = Math.abs(wordOffsetPercent(hit, 1));
    const far = Math.abs(wordOffsetPercent(hit, 0));
    expect(near).toBeGreaterThan(far);
  });

  it("never lets an impact throw a landed word off its slot", () => {
    // The shove is a nudge, not a relaunch: 6% of a line height is the ceiling.
    for (let i = 0; i < COUNT; i++) {
      for (const p of SWEEP) {
        if (p <= WORD_STACK_LANDINGS[i]) continue;
        expect(Math.abs(wordOffsetPercent(p, i))).toBeLessThan(6);
      }
    }
  });

  it("keeps every offset and opacity finite and in range", () => {
    for (let i = 0; i < COUNT; i++) {
      for (const p of SWEEP) {
        expect(Number.isFinite(wordOffsetPercent(p, i))).toBe(true);
        const o = wordOpacity(p, i);
        expect(o).toBeGreaterThanOrEqual(0);
        expect(o).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("the scenes on the left", () => {
  it("tile the whole track with no gap and no overlap", () => {
    expect(sceneWindow(0)[0]).toBe(0);
    expect(sceneWindow(COUNT - 1)[1]).toBe(1);
    for (let i = 1; i < COUNT; i++) {
      expect(sceneWindow(i)[0]).toBe(sceneWindow(i - 1)[1]);
    }
  });

  it("never leaves the left half empty", () => {
    /**
     * ⚠️ THE ONE THING A CROSS-FADE CAN GET WRONG, AND IT DID. The first
     * version of `sceneOpacity` faded a scene out over the END of its own
     * window and the next one in over the START of the next — intervals that
     * MEET rather than overlap. At exactly the seam both were zero, so the
     * left half of the section went blank for a frame, four times per scroll.
     * The fade is centred on the seam now.
     *
     * ⛔ THE ASSERTION READS THE COMPOSITE, NOT THE BRIGHTEST LAYER. The four
     * scenes are stacked siblings, so what the visitor sees is all four
     * composited; asking whether any ONE of them is nearly opaque would have
     * demanded something a cross-dissolve cannot do and would have been
     * "fixed" by weakening the fade into a cut.
     */
    for (const p of SWEEP) {
      expect(sceneStackCoverage(p)).toBeGreaterThan(0.72);
    }
    // …and the dip is brief: the track spends most of itself on a scene that
    // is essentially fully painted.
    const solid = SWEEP.filter((p) => sceneStackCoverage(p) > 0.98);
    expect(solid.length / SWEEP.length).toBeGreaterThan(0.8);
  });

  it("changes scene in step with the words, in the owner's order", () => {
    // Owner: *"as you scroll it changes to warm up ... And then as you scroll
    // it turns into posting"*. The scene showing when a word lands is that
    // word's own scene.
    for (let i = 0; i < COUNT; i++) {
      expect(activeSceneIndex(WORD_STACK_LANDINGS[i])).toBe(i);
    }
    expect(activeSceneIndex(0)).toBe(0);
    expect(activeSceneIndex(1)).toBe(COUNT - 1);
  });

  it("gives each scene its own full 0..1 to animate across", () => {
    for (let i = 0; i < COUNT; i++) {
      const [start, end] = sceneWindow(i);
      expect(sceneProgress(start, i)).toBe(0);
      expect(sceneProgress(end, i)).toBe(1);
      // Monotonic: a scene never plays backwards mid-window.
      let previous = -1;
      for (const p of SWEEP) {
        const now = sceneProgress(p, i);
        expect(now).toBeGreaterThanOrEqual(previous);
        previous = now;
      }
    }
  });

  it("gives every scene a real slice of the track, not a flash", () => {
    for (let i = 0; i < COUNT; i++) {
      const [start, end] = sceneWindow(i);
      // At 400svh, 0.15 of the track is about 60vh of scrolling.
      expect(end - start).toBeGreaterThan(0.15);
    }
  });
});

describe("the track itself", () => {
  it("gives the WORDS exactly one viewport each, whatever the exit costs", () => {
    /**
     * ⬅️ THIS PAIR WAS REWRITTEN WHEN THE TRACK GREW 500 -> 640svh. Owner:
     * *"the wave effect goes by too fast while scrolling"*.
     *
     * The old assertions pinned the track at `100 * (COUNT + 1)` and the flood
     * at exactly the last viewport — which would have made lengthening the
     * exit look like a regression. What actually matters, and what these pin
     * now, is that the extra scroll went to the EXIT and not to the words:
     * `contentProgress` still maps 400svh onto a full 0..1, so every landing
     * occupies the scroll it always did.
     */
    /**
     * ⬅️ AMENDED 2026-09-04. The track before the flood now also carries the
     * three interludes. Owner: *"As you scroll more this animation happens
     * while you scroll and just extends the scroll length to fit this in."*
     * So the interlude scroll is SUBTRACTED before the words are measured:
     * they still get exactly one viewport each, and the extension is the
     * interludes' and nothing else's.
     */
    const contentVh =
      WORD_STACK_FLOOD_START * WORD_STACK_TRACK_VH -
      WORD_STACK_INTERLUDES.length * WORD_STACK_INTERLUDE_VH;
    expect(contentVh).toBeCloseTo(100 * COUNT, 6);
    expect(WORD_STACK_CONTENT_VH).toBe(100 * COUNT);
  });

  it("gives the exit enough track that the water does not fly past", () => {
    const exitVh = (1 - WORD_STACK_FLOOD_START) * WORD_STACK_TRACK_VH;
    // Comfortably more than the one viewport it had when the owner said it
    // went by too fast, and the advance alone is worth more than that.
    expect(exitVh).toBeGreaterThan(200);
    expect(exitVh * WORD_STACK_FLOOD.cover).toBeGreaterThan(120);
    // …but the exit is still the minority of the section: the words are the
    // content, and a section that is mostly transition is a loading screen.
    expect(exitVh).toBeLessThan(WORD_STACK_FLOOD_START * WORD_STACK_TRACK_VH);
  });

  it("re-maps the track into two independent 0..1 timelines", () => {
    /**
     * ⛔ THE ASSERTION THAT KEEPS THE FLOOD FROM STRETCHING THE WORDS. Adding
     * a viewport of flood to the end of the track would otherwise have spread
     * every landing and every scene window across it too — the same animation,
     * 25% slower, with the last word arriving in the middle of the flood.
     * `contentProgress` must therefore reach 1 exactly where the flood starts,
     * and the flood must be untouched until then.
     */
    expect(contentProgress(0)).toBe(0);
    expect(contentProgress(WORD_STACK_FLOOD_START)).toBe(1);
    expect(contentProgress(1)).toBe(1);

    expect(floodProgress(0)).toBe(0);
    expect(floodProgress(WORD_STACK_FLOOD_START)).toBe(0);
    expect(floodProgress(1)).toBe(1);

    // Both are monotonic and stay in range across the whole track.
    let lastContent = -1;
    let lastFlood = -1;
    for (const p of SWEEP) {
      const c = contentProgress(p);
      const f = floodProgress(p);
      expect(c).toBeGreaterThanOrEqual(lastContent);
      expect(f).toBeGreaterThanOrEqual(lastFlood);
      expect(c).toBeLessThanOrEqual(1);
      expect(f).toBeLessThanOrEqual(1);
      lastContent = c;
      lastFlood = f;
    }
  });

  it("has the whole stack landed and struck before the flood starts", () => {
    // The water must not arrive over an unfinished stack.
    for (let i = 0; i < COUNT; i++) {
      expect(wordOffsetPercent(contentProgress(WORD_STACK_FLOOD_START), i)).toBeCloseTo(0, 6);
      expect(wordOpacity(contentProgress(WORD_STACK_FLOOD_START), i)).toBe(1);
    }
  });

  it("spends less than a quarter of the track on any single fall", () => {
    // A fall that occupied a whole viewport of scroll would read as a stall.
    expect(WORD_STACK_FALL).toBeLessThan(1 / COUNT);
    expect(WORD_STACK_FALL).toBeGreaterThan(0.05);
  });
});

describe("the strike-through", () => {
  /**
   * Owner, 2026-09-03: *"as you scroll and it moves onto the next word in the
   * second section it should get crossed out"*.
   */
  it("crosses a word out only once the NEXT one has started falling", () => {
    for (let i = 0; i + 1 < COUNT; i++) {
      // Clean while it is the current word.
      expect(wordStrike(WORD_STACK_LANDINGS[i], i)).toBe(0);
      expect(wordStrike(wordFallStart(i + 1), i)).toBe(0);
      // Fully struck by the time the next word has landed.
      expect(wordStrike(WORD_STACK_LANDINGS[i + 1], i)).toBe(1);
    }
  });

  it("crosses out the LAST word too, on its own trigger", () => {
    /**
     * ⬅️ THIS CASE WAS INVERTED ON 2026-09-03, AND THE OLD ONE WAS WRONG.
     * It asserted the last word is NEVER struck, on the reasoning that a
     * fully struck list says the section had nothing to show. Owner, looking
     * at the finished section: *"before this wave transition, the thing on
     * the left needs to fade out and the last word needs to get crossed
     * out"*.
     *
     * He is right and the old reasoning was backwards: three struck words
     * and one clean one reads as an UNFINISHED list, not as a promise. The
     * pipeline is done when the fourth is done.
     *
     * `inspo` cannot use the "when the next word lands" rule — it has no next
     * word — so it gets the OUTRO window, after it has landed and before the
     * water moves.
     */
    const last = COUNT - 1;
    expect(wordStrike(WORD_STACK_LANDINGS[last], last)).toBe(0);
    expect(wordStrike(WORD_STACK_OUTRO.strike[0], last)).toBe(0);
    expect(wordStrike(WORD_STACK_OUTRO.strike[1], last)).toBe(1);
    expect(wordStrike(1, last)).toBe(1);
    // It is never struck before it has landed.
    expect(WORD_STACK_OUTRO.strike[0]).toBeGreaterThan(
      WORD_STACK_LANDINGS[last],
    );
  });

  it("draws in one direction and undoes itself on the way back up", () => {
    // ⛔ A FUNCTION OF SCROLL, NOT A LATCHED EVENT. Monotonic in `p` means
    // scrolling up retracts the line rather than leaving four struck words
    // above an unfinished stack.
    for (let i = 0; i < COUNT; i++) {
      let previous = -1;
      for (const p of SWEEP) {
        const now = wordStrike(p, i);
        expect(now).toBeGreaterThanOrEqual(previous);
        expect(now).toBeGreaterThanOrEqual(0);
        expect(now).toBeLessThanOrEqual(1);
        previous = now;
      }
    }
  });

  it("has every word struck by the end of the content timeline", () => {
    const struck = Array.from({ length: COUNT }, (_, i) => wordStrike(1, i));
    expect(struck).toEqual(Array.from({ length: COUNT }, () => 1));
  });
});

describe("the exit: strike, then clear, then the phone flies while the water moves", () => {
  /**
   * Owner, 2026-09-03, the newest of three rulings on this order and the one
   * that stands: *"The timing is also off… The text that's being crossed out
   * should already be gone when it reaches the middle… the text disappears
   * first and then the phone starts moving."* And on the scene: *"Right now
   * the phone is fading after posting is getting crossed out in section 2.
   * Don't make it fade."*
   *
   * ⛔ THIS SUITE EXISTS BECAUSE THE INSTRUCTION IS AN ORDER, NOT A SET. Each
   * assertion below pins one "before".
   */
  it("strikes the last word only after it has landed", () => {
    expect(WORD_STACK_OUTRO.strike[0]).toBeGreaterThan(
      WORD_STACK_LANDINGS[COUNT - 1],
    );
  });

  it("never fades the scene: the phone is handed to the 3D layer, not faded", () => {
    expect("fade" in WORD_STACK_OUTRO).toBe(false);
    // The strike is finished before the flood timeline begins.
    expect(WORD_STACK_OUTRO.strike[1]).toBeLessThanOrEqual(1);
    expect(floodProgress(WORD_STACK_FLOOD_START)).toBe(0);
  });

  it("clears the words FIRST, on a still panel, before anything moves", () => {
    expect(WORD_STACK_FLOOD.clear[0]).toBe(0);
    expect(wordsClearOpacity(0)).toBe(1);
    expect(wordsClearOpacity(WORD_STACK_FLOOD.clear[1])).toBe(0);
    // Gone before the phone lifts off and before the water advances.
    expect(WORD_STACK_FLOOD.clear[1]).toBeLessThanOrEqual(
      WORD_STACK_FLOOD.flight[0],
    );
    expect(floodAdvance(WORD_STACK_FLOOD.flight[0])).toBe(0);
    expect(wordsClearOpacity(1)).toBe(0);

    // ⛔ AND A PLAIN BLUE FRAME IS LEFT AT THE END, for section three's ribbon
    // to descend onto: the water has covered the screen and the phone has
    // arrived before the window ends.
    expect(WORD_STACK_FLOOD.cover).toBeLessThan(1);
    expect(WORD_STACK_FLOOD.flight[1]).toBeLessThanOrEqual(WORD_STACK_FLOOD.cover);
    expect(floodAdvance(WORD_STACK_FLOOD.cover)).toBe(1);

    // Monotonic: scrolling back up brings them back.
    let previous = 2;
    for (const p of SWEEP) {
      const o = wordsClearOpacity(p);
      expect(o).toBeLessThanOrEqual(previous);
      previous = o;
    }
  });

  it("finishes the water's advance before the flood window ends", () => {
    expect(floodAdvance(0)).toBe(0);
    expect(floodAdvance(1)).toBe(1);
    // The advance is done while the timeline is not — that surplus IS the
    // word fade and the hand-off frame, not slack.
    expect(WORD_STACK_FLOOD.cover).toBeLessThan(1);
    let previous = -1;
    for (const p of SWEEP) {
      const v = floodAdvance(p);
      expect(v).toBeGreaterThanOrEqual(previous);
      previous = v;
    }
  });
});

describe("the water is ONE body with one surface", () => {
  /**
   * Owner, 2026-09-03, rejecting two earlier attempts: *"you got this
   * transition effect completely wrong I mean the blue on the right should
   * turn into liquid and swish around and level itself out until it fills to
   * the top and everything is blue"*.
   *
   * ⛔ THE FIRST TWO VERSIONS TREATED THE WATER AS SOMETHING ARRIVING — a
   * painted front sliding in, then a pouring tongue plus a rising pool. Both
   * were two objects, or a rigid one; this suite pins the properties that make
   * it one body instead.
   */
  const XS = Array.from({ length: 101 }, (_, i) => i / 100);

  it("draws NOTHING left of the seam at progress 0", () => {
    /**
     * ⛔ THE "CORNER POKING OUT". Owner, looking at the section four viewports
     * ABOVE the transition: *"also why is there already a corner poking out"*.
     *
     * The level started at 0.06, so the surface crossed the seam six percent
     * of a viewport above the floor and put a blue wedge into the bottom-right
     * of the white panel — on screen for the whole word section, before the
     * effect it belongs to had started. At progress 0 the water must be at or
     * below the floor everywhere left of the seam.
     */
    const [l, t, r, p] = [
      waterLevel(0),
      waterTilt(0),
      waterRipple(0),
      waterPhase(0),
    ];
    expect(l).toBe(0);
    expect(r).toBe(0);
    for (let x = 0; x <= 0.5; x += 0.01) {
      expect(waterSurfaceAt(x, l, t, r, p)).toBeLessThanOrEqual(0);
    }
  });

  it("starts as the right half and nothing else", () => {
    // At advance 0 the surface is below the bottom-left corner and above the
    // top-right one, so the water is exactly coincident with the blue panel
    // already painted there and nothing appears to happen yet.
    const [l, t, r, p] = [
      waterLevel(0),
      waterTilt(0),
      waterRipple(0),
      waterPhase(0),
    ];
    expect(waterSurfaceAt(0, l, t, r, p)).toBeLessThan(0);
    expect(waterSurfaceAt(1, l, t, r, p)).toBeGreaterThan(1);
    // …and the crossing is exactly AT the seam, not above it.
    expect(waterSurfaceAt(0.5, l, t, r, p)).toBe(0);
  });

  it("ends flat, level, and entirely above the top of the screen", () => {
    /**
     * ⛔ THE HAND-OFF DEPENDS ON THIS. Section three overlaps its own frame
     * onto the tail of this one, so the last frame must be plain blue: no
     * surface, no tilt, no ripple. A surface still rocking by a fraction of a
     * percent puts a visible wedge across the seam between the two sections.
     */
    expect(waterTilt(1)).toBe(0);
    expect(waterRipple(1)).toBe(0);
    for (const x of XS) {
      expect(waterSurfaceAt(x, waterLevel(1), 0, 0, waterPhase(1))).toBeGreaterThan(1);
    }
  });

  it("levels out: the tilt decays monotonically once the swish is spent", () => {
    // It rocks — so it is not monotonic early — but from the moment the
    // oscillation dies it only ever gets flatter.
    let previous = Infinity;
    for (const a of SWEEP.filter((v) => v >= 0.9)) {
      const t = Math.abs(waterTilt(a));
      expect(t).toBeLessThanOrEqual(previous + 1e-9);
      previous = t;
    }
    expect(Math.abs(waterTilt(0.95))).toBeLessThan(0.02);
  });

  it("rocks past level before it settles — that is the swish", () => {
    // A tilt that only decayed would be a lid closing. It must cross zero.
    const tilts = SWEEP.map(waterTilt);
    expect(Math.min(...tilts)).toBeLessThan(0);
    expect(Math.max(...tilts)).toBeGreaterThan(1);
  });

  it("rises: the level never goes down", () => {
    let previous = -Infinity;
    for (const a of SWEEP) {
      const l = waterLevel(a);
      expect(l).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = l;
    }
  });

  it("ripples, then calms", () => {
    expect(waterRipple(0)).toBe(0);
    expect(waterRipple(0.3)).toBeGreaterThan(0.02);
    expect(waterRipple(1)).toBe(0);
    // The travelling phase never reverses, so the ripples cannot swim
    // backwards mid-scroll.
    let previous = -Infinity;
    for (const a of SWEEP) {
      const p = waterPhase(a);
      expect(p).toBeGreaterThanOrEqual(previous);
      previous = p;
    }
  });

  it("is a single continuous curve with no step anywhere across the width", () => {
    /**
     * ⬅️ THE NOTCH. An earlier version drew the front as three stacked SVG
     * layers, and a layer that had drifted up ran OUT two thirds of the way
     * down the viewport — the front stepped sideways to whatever layer was
     * still covering, and the owner photographed it. One `y(x)` cannot have
     * that failure mode, and this is what says so.
     */
    for (const a of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      const [l, t, r, p] = [
        waterLevel(a),
        waterTilt(a),
        waterRipple(a),
        waterPhase(a),
      ];
      let previous = waterSurfaceAt(0, l, t, r, p);
      for (const x of XS.slice(1)) {
        const now = waterSurfaceAt(x, l, t, r, p);
        // A whole viewport height of tilt across the width is 0.024 per 1%
        // step; nothing may jump more than a few times that.
        expect(Math.abs(now - previous)).toBeLessThan(0.09);
        previous = now;
      }
    }
  });

  it("emits a closed body, an open crest, a band and foam", () => {
    const d = waterPaths(0.4, 0.3, 0.03, 0.2);
    // ⛔ THE BODY IS CLOSED AND THE CREST IS NOT. Stroking a closed path draws
    // its closing edge as a bright line through the middle of the water — the
    // exact defect an earlier version shipped.
    expect(d.body.endsWith("Z")).toBe(true);
    expect(d.crest.endsWith("Z")).toBe(false);
    expect(d.crest.startsWith("M")).toBe(true);
    expect(d.band.startsWith("M")).toBe(true);
    // Sampled finely enough that no segment reads as a straight line.
    expect(d.crest.split(" L").length).toBeGreaterThan(60);
    expect(Number.isNaN(Number.parseFloat(d.crest.slice(1)))).toBe(false);
  });

  it("draws no foam once the surface has left the screen", () => {
    // A blob clamped to the edge of a finished frame reads as a sticker, and
    // the hand-off tail has to be plain.
    expect(waterPaths(waterLevel(1), 0, 0, waterPhase(1)).foam).toBe("");
  });

  it("advances with an ease-in-out, not linearly", () => {
    expect(floodEase(0)).toBe(0);
    expect(floodEase(1)).toBe(1);
    expect(floodEase(0.5)).toBeCloseTo(0.5, 6);
    expect(floodEase(0.2)).toBeLessThan(0.2);
    expect(floodEase(0.8)).toBeGreaterThan(0.8);
    let previous = -1;
    for (const p of SWEEP) {
      const v = floodEase(p);
      expect(v).toBeGreaterThanOrEqual(previous);
      previous = v;
    }
    expect(floodEase(-0.4)).toBe(0);
    expect(floodEase(1.4)).toBe(1);
  });
});

describe("the seam is the flood's crest, held", () => {
  /**
   * Owner, 2026-09-03: *"Keep the wave still there. Don't make it fade… the
   * wave just continues and then fills the whole screen with blue."* The
   * statement section settles its wave to this shape; the exit starts from it.
   */
  it("starts the flood's crest at the seam's own phase", () => {
    expect(floodEdgePhase(0)).toBe(WORD_STACK_SEAM.phase);
    expect(WORD_STACK_SEAM.x).toBe(0.5);
    expect(WORD_STACK_SEAM.amplitude).toBeGreaterThan(0);
    expect(WORD_STACK_SEAM.amplitude).toBeLessThan(0.5);
  });
});

describe("the recording's cue sheet", () => {
  it("plays each beat across its word's dwell, in order, reversibly", () => {
    const v = WORD_STACK_VIDEO;
    expect(videoTimeForProgress(0)).toBe(v.inspo[0]);
    expect(videoTimeForProgress(WORD_STACK_LANDINGS[1])).toBe(v.editing[0]);
    expect(videoTimeForProgress(WORD_STACK_LANDINGS[2])).toBe(v.warmup[0]);
    expect(videoTimeForProgress(WORD_STACK_LANDINGS[3])).toBe(v.posting[0]);
    expect(videoTimeForProgress(1)).toBe(v.posting[1]);
    // The swipe (6→7s) sits just before word 2 lands.
    expect(videoTimeForProgress(WORD_STACK_LANDINGS[1] - v.swipeWindow)).toBe(v.swipe[0]);
    // Monotonic: scroll up rewinds.
    let prev = -1;
    for (const p of SWEEP) {
      const t = videoTimeForProgress(p);
      expect(t).toBeGreaterThanOrEqual(prev);
      prev = t;
    }
  });
});

describe("the interludes: dark water between the steps, and the footage holds", () => {
  /**
   * Owner, 2026-09-04: *"in between each of the steps in the footage, have a
   * dark overlay appear going from the bottom up until it covers the entire
   * screen… with the paragraph in white text over it… just extends the scroll
   * length to fit this in. Do this in between each step… the text disappears.
   * The overlay goes down like the wave, like water draining… And obviously
   * the footage pauses when this overlay thing starts."*
   */
  const N = WORD_STACK_INTERLUDES.length;
  /** A fine sweep INSIDE one window, plus its edges. */
  const inside = (k: number) => {
    const [a, b] = interludeWindow(k);
    return Array.from({ length: 401 }, (_, i) => a + ((b - a) * i) / 400);
  };

  it("has three, one per paragraph, each sitting on the landing after its step", () => {
    expect(N).toBe(3);
    expect(WORD_STACK_INTERLUDES.map((i) => i.key)).toEqual([
      "ideation",
      "editing",
      "posting",
    ]);
    // After inspo's cross-out is exactly where editing lands, and so on.
    expect(WORD_STACK_INTERLUDES.map((i) => i.at)).toEqual([
      WORD_STACK_LANDINGS[1],
      WORD_STACK_LANDINGS[2],
      WORD_STACK_LANDINGS[3],
    ]);
    // The word before each one is fully struck by the time it opens.
    for (let k = 0; k < N; k++) {
      expect(wordStrike(WORD_STACK_INTERLUDES[k].at, k)).toBe(1);
    }
  });

  it("gives each one its own scroll window, ~110–130svh, and the extension is theirs alone", () => {
    expect(WORD_STACK_INTERLUDE_VH).toBeGreaterThanOrEqual(110);
    expect(WORD_STACK_INTERLUDE_VH).toBeLessThanOrEqual(130);
    expect(WORD_STACK_TRACK_VH).toBe(
      WORD_STACK_CONTENT_VH + N * WORD_STACK_INTERLUDE_VH + WORD_STACK_EXIT_VH,
    );
    // The exit is the 340svh it was before the interludes existed, so the
    // stack → ribbon hand-off is untouched.
    expect(WORD_STACK_EXIT_VH).toBe(340);
    expect((1 - WORD_STACK_FLOOD_START) * WORD_STACK_TRACK_VH).toBeCloseTo(340, 6);
    for (let k = 0; k < N; k++) {
      const [a, b] = interludeWindow(k);
      expect((b - a) * WORD_STACK_TRACK_VH).toBeCloseTo(WORD_STACK_INTERLUDE_VH, 6);
    }
  });

  it("windows are in order, never overlap, and all sit before the flood", () => {
    for (let k = 0; k < N; k++) {
      const [a, b] = interludeWindow(k);
      expect(a).toBeLessThan(b);
      if (k > 0) expect(a).toBeGreaterThanOrEqual(interludeWindow(k - 1)[1]);
      expect(b).toBeLessThanOrEqual(WORD_STACK_FLOOD_START);
      for (const p of inside(k).slice(0, -1)) expect(activeInterlude(p)).toBe(k);
    }
    expect(activeInterlude(0)).toBe(-1);
    expect(activeInterlude(WORD_STACK_FLOOD_START)).toBe(-1);
    expect(activeInterlude(1)).toBe(-1);
  });

  it("HOLDS the content timeline — words, strikes and footage — across every window", () => {
    for (let k = 0; k < N; k++) {
      const at = WORD_STACK_INTERLUDES[k].at;
      const t0 = videoTimeForProgress(at);
      for (const p of inside(k).slice(0, -1)) {
        expect(contentProgress(p)).toBe(at);
        expect(videoTimeForTrack(p)).toBe(t0);
        for (let i = 0; i < COUNT; i++) {
          expect(wordOffsetPercent(contentProgress(p), i)).toBe(wordOffsetPercent(at, i));
          expect(wordStrike(contentProgress(p), i)).toBe(wordStrike(at, i));
        }
      }
    }
  });

  it("pauses the footage on a cue-sheet boundary and resumes from the same frame", () => {
    const v = WORD_STACK_VIDEO;
    const boundaries = [v.editing[0], v.warmup[0], v.posting[0]];
    for (let k = 0; k < N; k++) {
      const [a, b] = interludeWindow(k);
      expect(videoTimeForTrack(a)).toBeCloseTo(boundaries[k], 9);
      // The frame it resumes on is the frame it paused on.
      expect(videoTimeForTrack(b)).toBeCloseTo(boundaries[k], 9);
      expect(videoTimeForTrack(b + 1e-6)).toBeGreaterThanOrEqual(boundaries[k]);
      expect(videoTimeForTrack(b + 1e-6) - boundaries[k]).toBeLessThan(0.01);
    }
    // The whole cue sheet is still played, in order, across the raw track.
    expect(videoTimeForTrack(0)).toBe(v.inspo[0]);
    expect(videoTimeForTrack(WORD_STACK_FLOOD_START)).toBe(v.posting[1]);
    let prev = -1;
    for (const p of SWEEP) {
      const t = videoTimeForTrack(p);
      expect(t).toBeGreaterThanOrEqual(prev);
      prev = t;
    }
  });

  it("keeps the content timeline continuous and monotonic through the plateaus", () => {
    let prev = 0;
    for (const p of SWEEP) {
      const c = contentProgress(p);
      expect(c).toBeGreaterThanOrEqual(prev);
      // No jump: 1/1000 of the track is 1.1svh, which is at most 0.00275 of
      // content — anything larger is a seam at a window edge.
      expect(c - prev).toBeLessThan(0.004);
      prev = c;
    }
    expect(contentProgress(WORD_STACK_FLOOD_START)).toBe(1);
  });

  it("rises, holds, shows the text, hides it FIRST, then drains — in the owner's order", () => {
    const I = WORD_STACK_INTERLUDE;
    expect(I.rise[0]).toBe(0);
    expect(I.rise[1]).toBeLessThanOrEqual(I.textIn[0]);
    expect(I.textIn[1]).toBeLessThan(I.textOut[0]);
    expect(I.textOut[1]).toBeLessThanOrEqual(I.drain[0]);
    expect(I.drain[1]).toBeLessThan(1);
    // The water is off the screen at both ends of the window and full while
    // the paragraph is up.
    expect(interludeWater(0)).toBe(0);
    expect(interludeWater(1)).toBe(0);
    for (let q = I.textIn[0]; q <= I.textOut[1]; q += 0.01) {
      expect(interludeWater(q)).toBe(1);
    }
    expect(interludeTextOpacity(I.textIn[0])).toBe(0);
    expect(interludeTextOpacity(I.textIn[1])).toBe(1);
    expect(interludeTextOpacity(I.textOut[0])).toBe(1);
    expect(interludeTextOpacity(I.textOut[1])).toBe(0);
    // Text is never visible without full water under it.
    for (let q = 0; q <= 1; q += 0.001) {
      if (interludeTextOpacity(q) > 0) expect(interludeWater(q)).toBe(1);
    }
    // The text rises into place and is at rest once fully in.
    // ⬅️ 12 -> `INTERLUDE_TEXT_RISE` (16). Owner, 2026-09-04, moving the
    // interludes off the viewport: *"this should be on the phone not a
    // separate overlay, these feature paragraphs should be on the phone"*.
    // The rise is now drawn into the phone's 720x1566 screen texture, seen at
    // roughly 0.45x, so the number is texture px, not DOM px. The RAMP is
    // what this pins, and it is unchanged.
    expect(interludeTextRise(0)).toBe(INTERLUDE_TEXT_RISE);
    expect(interludeTextRise(I.textIn[1])).toBe(0);
    expect(interludeTextRise(1)).toBe(0);
  });

  it("is one continuous, reversible map of the raw track with no seam at any window edge", () => {
    let prev = 0;
    for (const p of SWEEP) {
      const c = interludeCover(p);
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
      // 1.1svh of scroll moves the water at most ~9% (the eased rise's
      // steepest point, 3 × 1.1/36); a seam at a window edge would be ~1.
      expect(Math.abs(c - prev)).toBeLessThan(0.12);
      prev = c;
      const o = interludeTextOpacityAt(p);
      expect(o).toBeGreaterThanOrEqual(0);
      expect(o).toBeLessThanOrEqual(1);
    }
    expect(interludeCover(0)).toBe(0);
    expect(interludeCover(WORD_STACK_FLOOD_START)).toBe(0);
    expect(interludeCover(1)).toBe(0);
    for (let k = 0; k < N; k++) {
      const [a, b] = interludeWindow(k);
      expect(interludeCover(a)).toBeCloseTo(0, 9);
      expect(interludeCover(b)).toBeCloseTo(0, 9);
      expect(interludeProgress(a, k)).toBeCloseTo(0, 9);
      expect(interludeProgress(b, k)).toBeCloseTo(1, 9);
    }
  });
});
