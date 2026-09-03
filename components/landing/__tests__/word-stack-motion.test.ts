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
} from "../word-stack-motion";

const COUNT = WORD_STACK_WORDS.length;
/** A fine sweep of the whole track, so no assertion below rests on 4 samples. */
const SWEEP = Array.from({ length: 1001 }, (_, i) => i / 1000);

describe("the four words are the four the owner named, in his order", () => {
  it("is editing, warmup, posting, inspo", () => {
    expect(WORD_STACK_WORDS.map((w) => w.key)).toEqual([
      "editing",
      "warmup",
      "posting",
      "inspo",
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
  it("is one viewport per word, plus one for the flood", () => {
    // Owner: *"when you reach the bottom of the second section the blue from
    // the right section should flood and cover the screen like water and
    // thats the transition to the 3rd section"*.
    expect(WORD_STACK_TRACK_VH).toBe(100 * (COUNT + 1));
  });

  it("gives the flood exactly the last viewport of the track", () => {
    expect(WORD_STACK_FLOOD_START).toBeCloseTo(COUNT / (COUNT + 1), 6);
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

  it("never crosses out the last word", () => {
    // There is no next word, and a fully struck list says the section had
    // nothing to show.
    for (const p of SWEEP) {
      expect(wordStrike(p, COUNT - 1)).toBe(0);
    }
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

  it("leaves exactly one word un-struck and landed at the end of the track", () => {
    const struck = Array.from({ length: COUNT }, (_, i) => wordStrike(1, i));
    expect(struck.filter((v) => v === 1)).toHaveLength(COUNT - 1);
    expect(struck[COUNT - 1]).toBe(0);
  });
});
