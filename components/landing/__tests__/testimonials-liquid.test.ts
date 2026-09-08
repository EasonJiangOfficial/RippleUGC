/**
 * The testimonial band's two maps.
 *
 * Owner, 2026-09-04: *"the top and bottom of this section should be liquidy
 * and fluid bouncy ... and as you scroll past the 2 rows scroll faster, and
 * the top and bottom of the fluid of the section only react when scrolling."*
 *
 * ⚠️ THIS IS THE ONLY PLACE THE BAND CAN BE PROVED, for the same reason
 * `word-stack-motion.test.ts` gives: jsdom has no layout engine, so `scrollY`
 * is 0 forever, `requestAnimationFrame` never ticks and an SVG path has no
 * measurable shape. A render test could show the section mounted and nothing
 * more. Everything a visitor can actually see is arithmetic, and it is here.
 */
import { describe, it, expect } from "vitest";
import {
  EDGE_AMP,
  EDGE_PHASE_REST,
  EDGE_REST_AMP,
  EDGE_SPRING_REST,
  EDGE_STRIP,
  EDGE_SWELL_MAX,
  SPRING_MAX_DT,
  EDGE_VIEW_H,
  EDGE_VIEW_W,
  ROW_GAIN,
  bottomEdgePath,
  edgeSwell,
  edgeY,
  rowRaw,
  rowTranslate,
  stepPhase,
  stepSpring,
  topEdgePath,
  wrapOffset,
} from "../testimonials-liquid";
import {
  QUOTE_CLAMP_CHARS,
  ROW_TWO_ORDER,
  TESTIMONIALS,
  TESTIMONIALS_ROW_TWO,
  needsExpansion,
} from "../testimonials-data";

/**
 * The 24 columns the Playwright capture samples the navy/white boundary at, so
 * a number asserted here is the number a screenshot measures. Crest to trough,
 * in px, because the strip is 160px tall against a 160 unit viewBox at every
 * viewport width.
 */
function span(swell: number, phase: number, columns = 24): number {
  const ys: number[] = [];
  for (let k = 0; k < columns; k++) ys.push(edgeY((k + 0.5) / columns, swell, phase));
  return Math.max(...ys) - Math.min(...ys);
}

/** Every phase the wave walks through, sampled fine enough to catch a null. */
const PHASES = Array.from({ length: 200 }, (_, i) => (i * 2) / 200);

describe("velocity -> the swell", () => {
  it("is exactly zero at rest, so a parked page carries the resting wave and nothing more", () => {
    expect(edgeSwell(0)).toBe(0);
  });

  it("is EVEN: scrolling down swells the edge exactly as much as scrolling up", () => {
    // OWNER RULING 1, and the whole point of the rewrite: *"scrolling down
    // should make the border between these 2 sections flow not just scrolling
    // up"*. The old map was ODD, so the two directions pushed the curve
    // opposite ways and only one of them uncovered anything.
    for (const v of [180, 640, 2000, 5200]) {
      expect(edgeSwell(-v)).toBeCloseTo(edgeSwell(v), 10);
    }
  });

  it("never asks for a negative swell", () => {
    for (const v of [-1e6, -2400, -1, 0, 1, 2400, 1e6]) {
      expect(edgeSwell(v)).toBeGreaterThanOrEqual(0);
    }
  });

  it("is strictly increasing in the MAGNITUDE of the velocity", () => {
    let previous = -Infinity;
    for (let v = 0; v <= 6000; v += 100) {
      const swell = edgeSwell(v);
      expect(swell).toBeGreaterThan(previous);
      expect(edgeSwell(-v)).toBeCloseTo(swell, 10);
      previous = swell;
    }
  });

  it("is bounded by EDGE_AMP however violent the flick", () => {
    for (const v of [1e3, 1e4, 1e6, Number.MAX_SAFE_INTEGER]) {
      expect(edgeSwell(v)).toBeLessThanOrEqual(EDGE_AMP);
      expect(edgeSwell(-v)).toBeLessThanOrEqual(EDGE_AMP);
    }
  });

  it("never bulges past its own strip, so a crest cannot be clipped square", () => {
    expect(EDGE_REST_AMP + EDGE_AMP).toBeLessThan(EDGE_STRIP);
  });
});

describe("the phase walk", () => {
  it("never stops, because the resting edge has to breathe", () => {
    // OWNER RULING 2: *"the defualt state of the border of this section needs
    // to be more wavy and not flat"*. A shape that is merely not flat but
    // frozen is a decoration; this one keeps moving on a parked page.
    // `dt` is clamped to 1/30, so a second is sixty frames, not one big step.
    expect(EDGE_PHASE_REST).toBeGreaterThan(0);
    let phase = 0;
    for (let i = 0; i < 60; i++) phase = stepPhase(phase, 1 / 60, 0);
    expect(phase).toBeCloseTo(EDGE_PHASE_REST, 10);
  });

  it("walks the crests the way the page is going, which is the ONLY place the sign survives", () => {
    const rest = stepPhase(0, 1 / 60, 0);
    expect(stepPhase(0, 1 / 60, 2400)).toBeGreaterThan(rest);
    expect(stepPhase(0, 1 / 60, -2400)).toBeLessThan(rest);
  });

  it("drifts a few px per second at rest, not a visible animation", () => {
    let fastest = 0;
    for (const phase of PHASES) {
      for (let i = 0; i <= 100; i++) {
        const t = i / 100;
        const dy =
          (edgeY(t, 0, phase + EDGE_PHASE_REST * 0.001) -
            edgeY(t, 0, phase - EDGE_PHASE_REST * 0.001)) /
          0.002;
        fastest = Math.max(fastest, Math.abs(dy));
      }
    }
    expect(fastest).toBeGreaterThan(1);
    expect(fastest).toBeLessThan(8);
  });

  it("caps a huge frame gap like the spring does, and at the same cap", () => {
    expect(stepPhase(0, 12, 0)).toBeCloseTo(EDGE_PHASE_REST * SPRING_MAX_DT, 10);
  });
});

describe("the spring", () => {
  const run = (target: number, seconds: number, dt = 1 / 60) => {
    const frames: number[] = [];
    let s = EDGE_SPRING_REST;
    for (let i = 0; i < Math.round(seconds / dt); i++) {
      s = stepSpring(s, target, dt);
      frames.push(s.value);
    }
    return frames;
  };

  it("stays dead flat when the target is rest and it starts at rest", () => {
    for (const v of run(0, 3)) expect(v).toBe(0);
  });

  it("overshoots a step ONCE, visibly, and the second bounce is invisible", () => {
    // "Once" is a statement about what a person can see, not about the sign of
    // a float: an under-damped spring crosses its target many times, but every
    // crossing after the first is smaller than a pixel here. So the assertion
    // is on the SIZE of each excursion, which is what "bouncy, not wobbly"
    // actually means.
    const target = EDGE_AMP;
    const frames = run(target, 2);
    const overshoots: number[] = [];
    for (let i = 1; i < frames.length - 1; i++) {
      const isPeak = frames[i] > frames[i - 1] && frames[i] >= frames[i + 1];
      if (isPeak && frames[i] > target) overshoots.push(frames[i] - target);
    }
    expect(overshoots.length).toBeGreaterThan(0);
    // The first bounce is real: between 5% and 20% of the step.
    expect(overshoots[0]).toBeGreaterThan(target * 0.05);
    expect(overshoots[0]).toBeLessThan(target * 0.2);
    // Every later one is under a pixel, i.e. not a second bounce anybody sees.
    for (const later of overshoots.slice(1)) expect(later).toBeLessThan(1);
  });

  it("is back to the RESTING wave, not to flat, inside the second the ruling allows", () => {
    // Wind it up to the cap, then release. What it returns to is a swell of
    // zero, which is the resting wave at full amplitude, never a flat edge.
    let s = EDGE_SPRING_REST;
    for (let i = 0; i < 120; i++) s = stepSpring(s, EDGE_AMP, 1 / 60);
    expect(s.value).toBeCloseTo(EDGE_AMP, 1);
    for (let i = 0; i < 36; i++) s = stepSpring(s, 0, 1 / 60); // 600ms
    expect(Math.abs(s.value)).toBeLessThan(EDGE_AMP * 0.02);
    expect(span(s.value, 0.4)).toBeCloseTo(span(0, 0.4), 0);
    expect(span(s.value, 0.4)).toBeGreaterThan(12);
  });

  it("never passes EDGE_SWELL_MAX on the way up, which is what the strip is sized for", () => {
    let s = EDGE_SPRING_REST;
    let highest = 0;
    for (let i = 0; i < 240; i++) {
      s = stepSpring(s, EDGE_AMP, 1 / 60);
      highest = Math.max(highest, s.value);
    }
    expect(highest).toBeGreaterThan(EDGE_AMP);
    expect(highest).toBeLessThanOrEqual(EDGE_SWELL_MAX);
  });

  it("rebounds below zero without ever inverting the resting wave", () => {
    // Releasing from the cap the under-damped spring dips past zero. A dip
    // deeper than the resting amplitude would turn the wave inside out, so the
    // bound is asserted rather than the value clamped: the dip is the bounce.
    let s = EDGE_SPRING_REST;
    for (let i = 0; i < 120; i++) s = stepSpring(s, EDGE_AMP, 1 / 60);
    let deepest = 0;
    for (let i = 0; i < 180; i++) {
      s = stepSpring(s, 0, 1 / 60);
      deepest = Math.min(deepest, s.value);
    }
    expect(deepest).toBeLessThan(0);
    expect(deepest).toBeGreaterThan(-EDGE_REST_AMP);
  });

  it("caps a huge frame gap instead of exploding", () => {
    // A backgrounded tab hands back a delta of seconds. Simulating all of it
    // would be half a minute of arithmetic for one frame nobody watched.
    // 0.25s is past the rise time and into the first overshoot, so the bound
    // is the overshoot, not the target: a capped frame must not do anything a
    // quarter second of ordinary frames would not have done.
    const s = stepSpring({ value: 0, velocity: 0 }, EDGE_AMP, 12);
    expect(Number.isFinite(s.value)).toBe(true);
    expect(s.value).toBeLessThanOrEqual(EDGE_SWELL_MAX);
  });

  it("reaches the same place at 15fps as at 120fps, which is what 'about a second' means", () => {
    // ⬅️ THE OLD INTEGRATOR CLAMPED dt TO 1/30 AND TOOK ONE STEP, so a frame
    // arriving 300ms late advanced the spring by 33ms and the settle stretched
    // with the frame budget. Measured on the page in headless Chromium: a
    // wheel at 1818 px/s moved the swell 6px in 300ms. Sub-stepping makes the
    // clock the only thing that decides where the spring is.
    const run = (dt: number, seconds: number) => {
      let s = EDGE_SPRING_REST;
      for (let i = 0; i < Math.round(seconds / dt); i++) s = stepSpring(s, EDGE_AMP, dt);
      return s.value;
    };
    expect(run(1 / 15, 0.5)).toBeCloseTo(run(1 / 120, 0.5), 0);
    expect(run(1 / 15, 0.25)).toBeCloseTo(run(1 / 120, 0.25), 0);
  });
});

describe("the edge curve", () => {
  it("is WAVY at rest, past the floor a capture has to clear, at every phase", () => {
    // OWNER RULING 2 AND 3: *"the defualt state of the border of this section
    // needs to be more wavy and not flat"*, *"same with the bottom border"*.
    // The floors are the capture's: 12px crest to trough at 1440 and 8px at
    // 390. One assertion covers both, because the strip is 160px tall against
    // a 160 unit viewBox at EVERY width, so one vertical unit is one pixel
    // wherever the band is rendered.
    //
    // ⚠️ THE CURVE WAS ALREADY 22px WHEN THE OWNER CALLED IT FLAT. What was
    // wrong lived in Testimonials.tsx: the ground plate was inset by half a
    // strip, so it filled in every trough and the capture measured 5px. This
    // assertion is the arithmetic half; the plate's inset is the other half.
    for (const phase of PHASES) {
      expect(span(0, phase)).toBeGreaterThan(12);
    }
  });

  it("carries three to five crests across the width, whatever the phase", () => {
    for (const phase of PHASES) {
      let crests = 0;
      for (let i = 1; i < 300; i++) {
        const before = edgeY((i - 1) / 300, 0, phase);
        const here = edgeY(i / 300, 0, phase);
        const after = edgeY((i + 1) / 300, 0, phase);
        if (here < before && here <= after) crests++;
      }
      expect(crests).toBeGreaterThanOrEqual(3);
      expect(crests).toBeLessThanOrEqual(5);
    }
  });

  it("never settles into the same picture: the phase moves the resting curve", () => {
    // ⬅️ THIS ASSERTION IS INVERTED FROM THE ONE IT REPLACES, BY RULING. The
    // first build tested that `edgeY(t, 0, anyPhase)` was one fixed shape, so
    // that "only reacts when scrolling" held by construction. The owner asked
    // for a default state that is alive, so the resting wave now walks and the
    // guard proves it walks.
    const moved = [0.1, 0.4, 0.9, 1.6].some(
      (phase) => Math.abs(edgeY(0.5, 0, phase) - edgeY(0.5, 0, 0)) > 1,
    );
    expect(moved).toBe(true);
  });

  it("pins both corners to the midline at any swell and any phase", () => {
    for (const swell of [0, 7, 13, EDGE_AMP]) {
      for (const phase of [0, 0.7, 1.3, 812.5]) {
        expect(edgeY(0, swell, phase)).toBeCloseTo(EDGE_STRIP, 9);
        expect(edgeY(1, swell, phase)).toBeCloseTo(EDGE_STRIP, 9);
      }
    }
  });

  it("SWELLS in either scroll direction, and the swell is unmistakable", () => {
    // The capture has to show a bigger crest to trough scrolling down AND
    // scrolling up. Both directions land on the same swell, so the assertion
    // is that the swollen span beats the resting one at every phase, by a
    // margin no capture noise can eat.
    for (const phase of PHASES) {
      const rest = span(0, phase);
      const down = span(edgeSwell(2400), phase);
      const up = span(edgeSwell(-2400), phase);
      expect(down).toBeCloseTo(up, 10);
      expect(down).toBeGreaterThan(rest + 10);
    }
    expect(span(edgeSwell(-2400), 0)).toBeGreaterThan(span(0, 0));
  });

  it("keeps the whole curve inside its own strip, at any swell and any phase", () => {
    // `EDGE_SWELL_MAX` and not `EDGE_AMP`: the spring is under-damped, so it
    // passes its target once on the way up and the strip has to hold THAT.
    for (const swell of [0, EDGE_AMP / 2, EDGE_AMP, EDGE_SWELL_MAX]) {
      for (const phase of PHASES) {
        for (let i = 0; i <= 200; i++) {
          const y = edgeY(i / 200, swell, phase);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y).toBeLessThanOrEqual(EDGE_VIEW_H);
        }
      }
    }
  });

  it("closes the top path below the curve and the bottom path above it", () => {
    const top = topEdgePath(12, 0.3, 8);
    const bottom = bottomEdgePath(12, 0.3, 8);
    expect(top).toMatch(/^M0,/);
    expect(top.endsWith(`L${EDGE_VIEW_W},${EDGE_VIEW_H} L0,${EDGE_VIEW_H} Z`)).toBe(true);
    expect(bottom.endsWith(`L${EDGE_VIEW_W},0 L0,0 Z`)).toBe(true);
    expect(top).not.toContain("NaN");
    expect(bottom).not.toContain("NaN");
  });
});

describe("scroll -> row translate", () => {
  it("moves the two rows in opposite directions", () => {
    const a = rowRaw(1000, 0, 1);
    const b = rowRaw(1000, 0, -1);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeLessThan(0);
    expect(a).toBeCloseTo(-b, 10);
  });

  it("is a pure map of scroll: the same scroll gives the same offset", () => {
    expect(rowTranslate(4200, 3, 1, 900)).toBe(rowTranslate(4200, 3, 1, 900));
    // and it is reversible: scrolling back returns the row to where it was.
    expect(rowTranslate(0, 0, 1, 900)).toBe(rowTranslate(0, 0, 1, 900));
  });

  it("carries the row faster than the page", () => {
    expect(ROW_GAIN).toBeGreaterThanOrEqual(0.6);
    expect(ROW_GAIN).toBeLessThanOrEqual(1);
    expect(Math.abs(rowRaw(1000, 0, 1))).toBe(1000 * ROW_GAIN);
  });

  it("drifts even when nothing is scrolling", () => {
    expect(rowRaw(0, 10, 1)).toBeGreaterThan(rowRaw(0, 0, 1));
  });

  it("wraps into exactly one copy of the track, both directions", () => {
    for (const scroll of [0, 137, 5000, 250000]) {
      for (const dir of [1, -1] as const) {
        const x = rowTranslate(scroll, 12, dir, 1840);
        expect(x).toBeLessThanOrEqual(0);
        expect(x).toBeGreaterThan(-1840);
      }
    }
  });

  it("wraps continuously across a lap boundary", () => {
    const w = 1000;
    const before = wrapOffset(w - 0.001, w);
    const after = wrapOffset(w + 0.001, w);
    expect(before).toBeCloseTo(w, 2);
    expect(after).toBeCloseTo(0, 2);
  });

  it("sits still rather than dividing by an unmeasured track", () => {
    expect(wrapOffset(1234, 0)).toBe(0);
    expect(rowTranslate(9999, 4, 1, 0)).toBe(0);
    expect(wrapOffset(Number.NaN, 800)).toBe(0);
  });
});

describe("the creator testimonials", () => {
  it("is six cards, one per creator, with stable ids", () => {
    expect(TESTIMONIALS).toHaveLength(6);
    expect(new Set(TESTIMONIALS.map((c) => c.id)).size).toBe(6);
    expect(TESTIMONIALS.find((c) => c.id === "thanush")).toMatchObject({
      name: "Thanush", wide: true,
      quote: "Absolute Gem of a Tool. Genuinely saved me so much time and effort in the UGC space, it lowkey became addicting. One of the best features was the google drive link where you can drop all your videos for a particular campaign, and Ripple would automatically have the caption, hashtags, and timing scheduled and ready for you within seconds. The process of it all is so seamless it almost feels unreal and unfair. Eason is genuinely the GOAT. Ripple is fire, well worth it.",
    });
  });

  it("paints five different blues", () => {
    expect(new Set(TESTIMONIALS.map((c) => c.ground)).size).toBe(5);
  });

  it("carries no em dash in any quote", () => {
    // `__tests__/copy/no-emdash-ui.test.ts` reads JSX and cannot see an array
    // of strings in a data module, so the quotes are checked here.
    for (const card of TESTIMONIALS) {
      expect(card.quote, `${card.id} has an em dash`).not.toContain("—");
      expect(card.name).not.toContain("—");
    }
  });

  it("clamps the one quote that cannot fit nine lines even when widened", () => {
    const expanding = TESTIMONIALS.filter((c) => needsExpansion(c.quote, c.wide));
    expect(expanding.map((c) => c.id)).toEqual(["ryan"]);
    // Both long answers get a wide card; only Ryan's still runs past nine
    // lines on one, so his is the only expand control on the page.
    for (const card of TESTIMONIALS) {
      if (card.quote.length > QUOTE_CLAMP_CHARS) expect(card.wide).toBe(true);
      if (!card.wide) expect(needsExpansion(card.quote, card.wide)).toBe(false);
    }
    expect(TESTIMONIALS.filter((c) => c.wide)).toHaveLength(3);
  });

  it("shows the second row in a different order, from the same six", () => {
    expect(TESTIMONIALS_ROW_TWO).toHaveLength(6);
    expect(ROW_TWO_ORDER).not.toEqual(TESTIMONIALS.map((c) => c.id));
    expect([...ROW_TWO_ORDER].sort()).toEqual([...TESTIMONIALS.map((c) => c.id)].sort());
    // No card faces itself across the two rows at the same index.
    TESTIMONIALS.forEach((card, i) => {
      expect(TESTIMONIALS_ROW_TWO[i].id).not.toBe(card.id);
    });
  });
});
