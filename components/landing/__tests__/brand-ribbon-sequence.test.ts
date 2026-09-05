/**
 * THE BAND'S LOGO ORDER — the owner's report, as arithmetic.
 *
 * Owner, 2026-09-04: *"I'm seeing the same logos on each line. Also only some
 * logos show up in the inner ribbon. They should be random or something. It
 * shouldn't be repeating. On the ribbon"*.
 *
 * Both halves of that are properties of the SEQUENCE, not of the renderer, so
 * they can be proved here rather than judged from a screenshot:
 *
 *   • "the same logos on each line" — adjacent turns read adjacent passes, so
 *     no brand may sit at the same slot on two adjacent passes.
 *   • "only some logos show up in the inner ribbon" — the near half of the
 *     cylinder is a FIXED half-turn, so it can only ever reach the first and
 *     last quarter of a pass. Every brand therefore has to visit that window
 *     on at least one pass, and the far window on at least one other.
 *
 * The screenshot still decides whether it LOOKS right. This decides whether it
 * CAN be right.
 */
import { describe, expect, it } from "vitest";

import { BRANDS } from "../brand-ribbon-path";
import { COMPACT_HELIX, DESKTOP_HELIX, LABEL_SLOTS } from "../brand-ribbon-helix";
import {
  RIBBON_SEQUENCE_SEED,
  isNearSlot,
  ribbonPassOrder,
} from "../brand-ribbon-sequence";

/** The two shipped frames, with the numbers the atlas actually bakes. */
const frames = [
  ["desktop", DESKTOP_HELIX.passes] as const,
  ["compact", COMPACT_HELIX.passes] as const,
];

const slotsFor = (brands: number) => LABEL_SLOTS + brands;

/** Which brands land on each half, across the whole strip. */
function halves(passes: readonly (readonly number[])[], brands: number) {
  const slots = slotsFor(brands);
  const near = new Set<number>();
  const far = new Set<number>();
  for (const pass of passes) {
    pass.forEach((brand, position) => {
      (isNearSlot(LABEL_SLOTS + position, slots) ? near : far).add(brand);
    });
  }
  return { near, far };
}

describe("brand ribbon — the near/far window", () => {
  /**
   * The near pass is `cos t > 0`: a half-turn centred on t = 0, which at one
   * run per turn is the first and last quarter of a run. This is the fact the
   * whole module is built on, so it is asserted rather than assumed.
   */
  it("is the first and last quarter of a pass, and nothing else", () => {
    const slots = 20;
    const near = Array.from({ length: slots }, (_, i) => i).filter((i) =>
      isNearSlot(i, slots),
    );
    expect(near).toEqual([0, 1, 2, 3, 4, 15, 16, 17, 18, 19]);
    expect(near).toHaveLength(slots / 2);
  });
});

describe("brand ribbon — the pass order", () => {
  it.each(frames)("%s: every pass carries every brand exactly once", (_n, passes) => {
    const set = ribbonPassOrder({
      brands: BRANDS.length,
      passes,
      labelSlots: LABEL_SLOTS,
    });
    expect(set).toHaveLength(passes);
    for (const pass of set) {
      expect([...pass].sort((a, b) => a - b)).toEqual(
        Array.from({ length: BRANDS.length }, (_, i) => i),
      );
    }
  });

  /**
   * ⚠️ THE CYCLE COUNTS, NOT JUST THE LIST. The strip repeats every `passes`
   * turns, so the last pass sits directly under the first one as well — a set
   * that only checked consecutive entries would let the seam show the defect
   * the owner reported, once per repeat.
   */
  it.each(frames)(
    "%s: no brand is at the same slot on two adjacent turns",
    (_n, passes) => {
      const set = ribbonPassOrder({
        brands: BRANDS.length,
        passes,
        labelSlots: LABEL_SLOTS,
      });
      for (let i = 0; i < set.length; i++) {
        const above = set[i];
        const below = set[(i + 1) % set.length];
        const shared = above.filter((brand, slot) => brand === below[slot]);
        expect(shared).toEqual([]);
      }
    },
  );

  it.each(frames)("%s: the marks do not pair up across a join", (_n, passes) => {
    const set = ribbonPassOrder({
      brands: BRANDS.length,
      passes,
      labelSlots: LABEL_SLOTS,
    });
    for (let i = 0; i < set.length; i++) {
      const pass = set[i];
      const next = set[(i + 1) % set.length];
      expect(pass[pass.length - 1]).not.toBe(next[0]);
    }
  });

  /** The *"only some logos show up in the inner ribbon"* half of the report. */
  it.each(frames)("%s: every brand reaches BOTH halves of the band", (_n, passes) => {
    const set = ribbonPassOrder({
      brands: BRANDS.length,
      passes,
      labelSlots: LABEL_SLOTS,
    });
    const { near, far } = halves(set, BRANDS.length);
    const missingNear = BRANDS.filter((_, i) => !near.has(i)).map((b) => b.label);
    const missingFar = BRANDS.filter((_, i) => !far.has(i)).map((b) => b.label);
    expect(missingNear).toEqual([]);
    expect(missingFar).toEqual([]);
  });

  /**
   * ⛔ THE BUG ITSELF, AS A NUMBER. One tiled run — which is exactly what the
   * band drew before this — leaves NINE of the eighteen marks unable to reach
   * the inner half at any scroll position the content drift can produce. If a
   * future change collapses the strip back to a single pass, this is the
   * assertion that names what it costs.
   */
  it("proves a single tiled run cannot show every brand on the near half", () => {
    const one = ribbonPassOrder({
      brands: BRANDS.length,
      passes: 1,
      labelSlots: LABEL_SLOTS,
    });
    const { near } = halves(one, BRANDS.length);
    expect(BRANDS.length - near.size).toBeGreaterThanOrEqual(9);
  });

  it("is deterministic for a fixed seed, and moves for a different one", () => {
    const args = { brands: BRANDS.length, passes: 4, labelSlots: LABEL_SLOTS };
    expect(ribbonPassOrder(args)).toEqual(ribbonPassOrder(args));
    expect(ribbonPassOrder({ ...args, seed: RIBBON_SEQUENCE_SEED })).toEqual(
      ribbonPassOrder(args),
    );
    expect(ribbonPassOrder({ ...args, seed: 12345 })).not.toEqual(
      ribbonPassOrder(args),
    );
  });

  /**
   * ~2.5 turns are in frame at once on the desktop helix, so a strip that
   * repeated every two turns would put the same picture on screen twice.
   */
  it.each(frames)("%s: bakes more passes than a frame can show at once", (_n, passes) => {
    expect(passes).toBeGreaterThanOrEqual(3);
  });

  it("degrades rather than throwing on a configuration with nothing to arrange", () => {
    expect(ribbonPassOrder({ brands: 0, passes: 4, labelSlots: 3 })).toEqual([]);
    expect(ribbonPassOrder({ brands: 5, passes: 0, labelSlots: 3 })).toEqual([]);
    expect(ribbonPassOrder({ brands: 1, passes: 2, labelSlots: 3 })).toEqual([[0], [0]]);
  });
});
