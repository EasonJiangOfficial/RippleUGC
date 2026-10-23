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
 *     no brand may sit UNDER ITSELF on the turn below. ⚠️ Which slot that is
 *     depends on `runsPerTurn`, and this suite used to ignore that: it modelled
 *     only `a[i]` vs `b[i]`, which is the desktop, so it stayed green while the
 *     phone (0.9 runs per turn, the pass below slid 2.1 slots) still stacked
 *     Jobright over Jobright. Every case now runs at its frame's real winding
 *     and at the real slot offsets `turnJoins` derives from it.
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
  turnJoins,
} from "../brand-ribbon-sequence";

/** The two shipped frames, with the numbers the atlas actually bakes. */
const frames = [
  ["desktop", DESKTOP_HELIX] as const,
  ["compact", COMPACT_HELIX] as const,
];

/** What `drawRunAtlas` asks for, for a given frame. */
const orderFor = (cfg: (typeof frames)[number][1]) =>
  ribbonPassOrder({
    brands: BRANDS.length,
    passes: cfg.passes,
    labelSlots: LABEL_SLOTS,
    runsPerTurn: cfg.runsPerTurn,
  });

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
  it.each(frames)("%s: every pass carries every brand exactly once", (_n, cfg) => {
    const set = orderFor(cfg);
    expect(set).toHaveLength(cfg.passes);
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
    "%s: no brand is stacked over itself on the turn below",
    (_n, cfg) => {
      const set = orderFor(cfg);
      const joins = turnJoins(cfg.runsPerTurn, slotsFor(BRANDS.length));
      expect(joins.length).toBeGreaterThan(0);
      const stacked: string[] = [];
      for (const { passDelta, offset } of joins) {
        for (let i = 0; i < set.length; i++) {
          const above = set[i];
          const below = set[(i + passDelta) % set.length];
          above.forEach((brand, position) => {
            const under = position + offset;
            if (under >= 0 && under < below.length && below[under] === brand) {
              stacked.push(
                `${BRANDS[brand].label} at pass ${i} slot ${position}, offset ${offset}`,
              );
            }
          });
        }
      }
      expect(stacked).toEqual([]);
    },
  );

  /**
   * ⛔ THE MOBILE DEFECT, AS THE NUMBER THAT LET IT SHIP. The phone's turn-join
   * is not slot i over slot i, so a suite that only checked offset 0 could not
   * see it. If `turnJoins` ever collapses back to `[0]` for a winding that is
   * not 1, this fails before a capture is taken.
   */
  it("derives the phone's turn-join from its winding, not from the desktop's", () => {
    const slots = slotsFor(BRANDS.length);
    expect(turnJoins(DESKTOP_HELIX.runsPerTurn, slots)).toEqual([
      { passDelta: 1, offset: 0 },
    ]);
    // 0.9 runs per turn, 21 slots: the pass below has slid −2.1 slots, so both
    // bounding slots have to be clean.
    expect(turnJoins(COMPACT_HELIX.runsPerTurn, slots)).toEqual([
      { passDelta: 1, offset: -3 },
      { passDelta: 1, offset: -2 },
    ]);
  });

  /**
   * The turn below can also be the SAME pass, slid — 0.9 does not carry the
   * floor every turn. A permutation cannot collide with itself at any shift, so
   * that case is deliberately left unconstrained, and this pins the reasoning.
   */
  it("leaves the same-pass turn unconstrained, because a permutation cannot collide with itself", () => {
    expect(turnJoins(0.9, 21).every((j) => j.passDelta >= 1)).toBe(true);
    for (const pass of orderFor(COMPACT_HELIX)) {
      expect(new Set(pass).size).toBe(pass.length);
    }
  });

  it.each(frames)("%s: the marks do not pair up across a join", (_n, cfg) => {
    const set = orderFor(cfg);
    for (let i = 0; i < set.length; i++) {
      const pass = set[i];
      const next = set[(i + 1) % set.length];
      expect(pass[pass.length - 1]).not.toBe(next[0]);
    }
  });

  /** The *"only some logos show up in the inner ribbon"* half of the report. */
  it.each(frames)("%s: every brand reaches BOTH halves of the band", (_n, cfg) => {
    const set = orderFor(cfg);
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
      runsPerTurn: DESKTOP_HELIX.runsPerTurn,
    });
    const { near } = halves(one, BRANDS.length);
    expect(BRANDS.length - near.size).toBeGreaterThanOrEqual(9);
  });

  it("is deterministic for a fixed seed, and moves for a different one", () => {
    const args = {
      brands: BRANDS.length,
      passes: 4,
      labelSlots: LABEL_SLOTS,
      runsPerTurn: DESKTOP_HELIX.runsPerTurn,
    };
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
  it.each(frames)("%s: bakes more passes than a frame can show at once", (_n, cfg) => {
    expect(cfg.passes).toBeGreaterThanOrEqual(3);
  });

  it("degrades rather than throwing on a configuration with nothing to arrange", () => {
    const base = { labelSlots: 3, runsPerTurn: 1 };
    expect(ribbonPassOrder({ ...base, brands: 0, passes: 4 })).toEqual([]);
    expect(ribbonPassOrder({ ...base, brands: 5, passes: 0 })).toEqual([]);
    expect(ribbonPassOrder({ ...base, brands: 1, passes: 2 })).toEqual([[0], [0]]);
  });

  /**
   * ⚠️ THE LAST RESORT MUST STILL BE `passes` RUNS. It used to return one, and
   * one run is `u_passes = 1` in the shader — the tiled-run bug, back, silently.
   * Two brands over four passes cannot satisfy the adjacency rule at all, so it
   * is the shortest configuration that reaches the fallback.
   */
  it("falls back to several runs, never to one tiled run", () => {
    const set = ribbonPassOrder({
      brands: 2,
      passes: 4,
      labelSlots: 3,
      runsPerTurn: 1,
    });
    expect(set).toHaveLength(4);
    for (const pass of set) expect([...pass].sort()).toEqual([0, 1]);
  });
});
