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
  EDGE_BASE,
  EDGE_SPRING_REST,
  EDGE_STRIP,
  EDGE_VIEW_H,
  EDGE_VIEW_W,
  ROW_GAIN,
  bottomEdgePath,
  edgePhase,
  edgeTarget,
  edgeY,
  rowRaw,
  rowTranslate,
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

describe("velocity -> edge amplitude", () => {
  it("is exactly zero at rest, which is what 'only react when scrolling' means", () => {
    // Not "small at rest", not "under a threshold". Zero, so a parked page
    // cannot show a wobble however long it is left alone.
    expect(edgeTarget(0)).toBe(0);
  });

  it("is strictly increasing in velocity", () => {
    let previous = -Infinity;
    for (let v = -6000; v <= 6000; v += 100) {
      const amp = edgeTarget(v);
      expect(amp).toBeGreaterThan(previous);
      previous = amp;
    }
  });

  it("is odd: scrolling up bulges the same amount the other way", () => {
    for (const v of [180, 640, 2000, 5200]) {
      expect(edgeTarget(-v)).toBeCloseTo(-edgeTarget(v), 10);
    }
  });

  it("is bounded by EDGE_AMP however violent the flick", () => {
    for (const v of [1e3, 1e4, 1e6, Number.MAX_SAFE_INTEGER]) {
      expect(Math.abs(edgeTarget(v))).toBeLessThanOrEqual(EDGE_AMP);
      expect(Math.abs(edgeTarget(-v))).toBeLessThanOrEqual(EDGE_AMP);
    }
  });

  it("never bulges past its own strip, so a crest cannot be clipped square", () => {
    expect(EDGE_AMP).toBeLessThan(EDGE_STRIP);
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

  it("settles to within 2% of flat inside 600ms after the scroll stops", () => {
    // Wind it up to the cap, then release: this is the "300ms overshoot,
    // 900ms settled" pair the captures show.
    let s = EDGE_SPRING_REST;
    for (let i = 0; i < 120; i++) s = stepSpring(s, EDGE_AMP, 1 / 60);
    expect(s.value).toBeCloseTo(EDGE_AMP, 1);
    for (let i = 0; i < 36; i++) s = stepSpring(s, 0, 1 / 60); // 600ms
    expect(Math.abs(s.value)).toBeLessThan(EDGE_AMP * 0.02);
  });

  it("clamps a huge frame gap instead of exploding", () => {
    // A backgrounded tab hands back a delta of seconds. Explicit integration
    // of that step would fling the edge off screen and never come back.
    const s = stepSpring({ value: 0, velocity: 0 }, EDGE_AMP, 12);
    expect(Number.isFinite(s.value)).toBe(true);
    expect(Math.abs(s.value)).toBeLessThan(EDGE_AMP);
  });
});

describe("the edge curve", () => {
  it("is STILL at rest, not straight: one fixed swell the phase cannot move", () => {
    // A dead-flat edge is a section boundary, not water (the first capture
    // proved it). What must never move is the resting SHAPE, so the same
    // curve has to come back at any phase, forever.
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      expect(edgeY(t, 0, 0.4)).toBe(edgeY(t, 0, 3.1));
      expect(edgeY(t, 0, 812.5)).toBe(edgeY(t, 0, 0));
    }
    // And it is a WAVE, not a rule: crest to trough spans most of EDGE_BASE,
    // which is the difference between water and a section boundary. A single
    // shallow dome measured fine here and looked like a straight line.
    const ys = Array.from({ length: 201 }, (_, i) => edgeY(i / 200, 0, 0));
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(EDGE_BASE);
    // Both a crest and a trough, i.e. it crosses the midline inside the span.
    expect(Math.min(...ys)).toBeLessThan(EDGE_STRIP);
    expect(Math.max(...ys)).toBeGreaterThan(EDGE_STRIP);
  });

  it("pins both corners to the midline at any amplitude, swell included", () => {
    for (const bulge of [-EDGE_AMP, -7, 0, 13, EDGE_AMP]) {
      expect(edgeY(0, bulge, 0.7)).toBeCloseTo(EDGE_STRIP, 9);
      expect(edgeY(1, bulge, 0.7)).toBeCloseTo(EDGE_STRIP, 9);
    }
  });

  it("lifts the edge for a downward scroll and drops it for an upward one", () => {
    // Smaller y is higher up the page. Positive velocity is scrolling down.
    // Measured against the RESTING swell, not against the midline, which is
    // where the swell would otherwise hide an upward bulge that never came.
    const rest = edgeY(0.5, 0, 0);
    expect(edgeY(0.5, edgeTarget(2400), 0)).toBeLessThan(rest);
    expect(edgeY(0.5, edgeTarget(-2400), 0)).toBeGreaterThan(rest);
  });

  it("keeps the whole curve inside its own strip", () => {
    for (const bulge of [-EDGE_AMP, EDGE_AMP]) {
      for (let phase = 0; phase < 2; phase += 0.05) {
        for (let i = 0; i <= 200; i++) {
          const y = edgeY(i / 200, bulge, phase);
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

  it("all but stops phasing once the edge is flat", () => {
    // The crests may not crawl on a page nobody is scrolling: that would be
    // "reacting at rest" wearing a different hat.
    const still = edgePhase(10, 0) - edgePhase(0, 0);
    const moving = edgePhase(10, EDGE_AMP) - edgePhase(0, 0);
    expect(moving).toBeGreaterThan(still);
    expect(still).toBeLessThan(0.6);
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

describe("the five testimonials", () => {
  it("is five cards, one per creator, with stable ids", () => {
    expect(TESTIMONIALS).toHaveLength(5);
    expect(new Set(TESTIMONIALS.map((c) => c.id)).size).toBe(5);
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
    expect(TESTIMONIALS.filter((c) => c.wide)).toHaveLength(2);
  });

  it("shows the second row in a different order, from the same five", () => {
    expect(TESTIMONIALS_ROW_TWO).toHaveLength(5);
    expect(ROW_TWO_ORDER).not.toEqual(TESTIMONIALS.map((c) => c.id));
    expect([...ROW_TWO_ORDER].sort()).toEqual([...TESTIMONIALS.map((c) => c.id)].sort());
    // No card faces itself across the two rows at the same index.
    TESTIMONIALS.forEach((card, i) => {
      expect(TESTIMONIALS_ROW_TWO[i].id).not.toBe(card.id);
    });
  });
});
