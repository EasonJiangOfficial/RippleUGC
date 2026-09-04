import { describe, expect, it } from "vitest";

import {
  RIBBON_WATER,
  RIBBON_WATER_REDUCED,
  ribbonDepthMix,
} from "../brand-ribbon-depth";

/**
 * Owner, 2026-09-04: *"for the ribon section as you scroll down it gets darker
 * as if you're going deeper and deeper into the sea"*.
 *
 * The two endpoints are the whole contract: the word stack hands over Klein at
 * the top of the track and `CheckerFlip` opens on `--landing-deep` at the
 * bottom, so an endpoint that only gets close is a full-width step at a
 * hand-off.
 */
describe("ribbonDepthMix", () => {
  it("is exactly Klein at the top and exactly the deep at the bottom", () => {
    expect(ribbonDepthMix(0)).toBe(0);
    expect(ribbonDepthMix(1)).toBe(1);
  });

  it("clamps outside the track rather than overshooting either colour", () => {
    expect(ribbonDepthMix(-0.5)).toBe(0);
    expect(ribbonDepthMix(2)).toBe(1);
  });

  it("never lightens on the way down", () => {
    let last = -1;
    for (let i = 0; i <= 100; i++) {
      const v = ribbonDepthMix(i / 100);
      expect(v).toBeGreaterThan(last);
      last = v;
    }
  });

  /**
   * A plain smoothstep parks the first tenth of the track at 3% of the mix and
   * dumps the whole descent into the last third. Half-easing keeps the early
   * travel visible, which is what "deeper and deeper" means.
   */
  it("darkens perceptibly early instead of all at the end", () => {
    expect(ribbonDepthMix(0.1)).toBeGreaterThan(0.05);
    expect(ribbonDepthMix(0.5)).toBeCloseTo(0.5, 5);
  });

  it("mixes the two tokens, and reduced motion stands still between them", () => {
    expect(RIBBON_WATER).toContain("--landing-blue");
    expect(RIBBON_WATER).toContain("--landing-deep");
    expect(RIBBON_WATER).toContain("--ribbon-depth");
    expect(RIBBON_WATER_REDUCED).toContain("linear-gradient");
    expect(RIBBON_WATER_REDUCED.indexOf("--landing-blue")).toBeLessThan(
      RIBBON_WATER_REDUCED.indexOf("--landing-deep"),
    );
  });
});
