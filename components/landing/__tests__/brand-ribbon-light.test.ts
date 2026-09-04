import { describe, expect, it } from "vitest";

import { ribbonDepthMix } from "../brand-ribbon-depth";
import {
  BUBBLE_COUNT,
  CAUSTIC_PEAK,
  LIGHT_FADE_IN,
  LIGHT_FADE_OUT,
  PARTICLE_COUNT,
  SHAFTS,
  SHAFT_PEAK,
  VIGNETTE_PEAK,
  buildParticles,
  causticIntensity,
  layerScale,
  lightDepth,
  lightEnvelope,
  moteBrightness,
  particleParallax,
  shaftIntensity,
  shaftReach,
} from "../brand-ribbon-light";

/**
 * Owner, 2026-09-04, choosing the option: *"Light from above. Soft light
 * shafts fall from the top and fade as you go deeper... The 3D phone then sits
 * in a space with scale and air, and the ribbon reads as wrapping through real
 * water."*
 *
 * The two things this file exists to hold are the SEAMS and the DEPTH. The
 * ribbon frame is handed flat Klein at the top of its track and must hand back
 * flat `--landing-deep` at the bottom, so the layer's opacity has to be
 * exactly zero at both ends. And "light from above" is only true if every
 * scale falls monotonically as the water gets deeper.
 */
describe("lightEnvelope", () => {
  it("is exactly zero at both seams, not merely small", () => {
    expect(lightEnvelope(0)).toBe(0);
    expect(lightEnvelope(1)).toBe(0);
  });

  it("clamps outside the track instead of coming back on", () => {
    expect(lightEnvelope(-0.4)).toBe(0);
    expect(lightEnvelope(1.7)).toBe(0);
  });

  it("is fully up once past the fade-in window and still up before the out", () => {
    expect(lightEnvelope(LIGHT_FADE_IN)).toBeCloseTo(1, 5);
    expect(lightEnvelope(1 - LIGHT_FADE_OUT)).toBeCloseTo(1, 5);
    expect(lightEnvelope(0.5)).toBeCloseTo(1, 5);
  });

  it("rises across the fade-in window and falls across the fade-out one", () => {
    let last = -1;
    for (let i = 0; i <= 20; i++) {
      const v = lightEnvelope((i / 20) * LIGHT_FADE_IN);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
    expect(lightEnvelope(0.99)).toBeLessThan(lightEnvelope(0.96));
  });

  it("is still under one level of 8-bit white one frame before the seam", () => {
    // A step at the hand-off is the failure mode; 1/255 is the threshold.
    expect(lightEnvelope(0.999) * SHAFT_PEAK).toBeLessThan(1 / 255);
    expect(lightEnvelope(0.001) * SHAFT_PEAK).toBeLessThan(1 / 255);
  });
});

describe("depth scaling", () => {
  it("reads the same depth the frame's colour mixes on", () => {
    for (const p of [0, 0.13, 0.5, 0.77, 1]) {
      expect(lightDepth(p)).toBe(ribbonDepthMix(p));
    }
  });

  it("never brightens as the water gets deeper", () => {
    const curves = [shaftReach, shaftIntensity, causticIntensity, moteBrightness];
    for (const f of curves) {
      let last = Number.POSITIVE_INFINITY;
      for (let i = 0; i <= 100; i++) {
        const v = f(i / 100);
        expect(v).toBeLessThan(last);
        last = v;
      }
    }
  });

  it("holds the brief's endpoints: full light at the surface, dim at the floor", () => {
    expect(shaftReach(0)).toBe(1);
    expect(shaftIntensity(0)).toBe(1);
    expect(causticIntensity(0)).toBe(1);
    expect(moteBrightness(0)).toBe(1);
    // ~40% of the length and about half the intensity at the bottom.
    expect(shaftReach(1)).toBeCloseTo(0.4, 5);
    expect(shaftIntensity(1)).toBeCloseTo(0.5, 5);
    // Caustics are a surface effect and are all but gone.
    expect(causticIntensity(1)).toBeLessThan(0.1);
    expect(moteBrightness(1)).toBeCloseTo(0.5, 5);
  });

  it("clamps rather than inverting outside the track", () => {
    expect(shaftReach(-1)).toBe(1);
    expect(shaftIntensity(2)).toBe(shaftIntensity(1));
  });
});

describe("particles", () => {
  it("moves nearer particles further with the scroll than far ones", () => {
    expect(particleParallax(0)).toBeCloseTo(0.15, 5);
    expect(particleParallax(1)).toBeCloseTo(0.35, 5);
    expect(particleParallax(0.5)).toBeGreaterThan(particleParallax(0.2));
  });

  it("keeps the parallax inside the brief's 0.15 to 0.35 band", () => {
    for (let i = 0; i <= 20; i++) {
      const v = particleParallax(i / 20);
      expect(v).toBeGreaterThanOrEqual(0.15);
      expect(v).toBeLessThanOrEqual(0.35);
    }
  });

  it("makes nearer particles larger and brighter", () => {
    expect(layerScale(1)).toBeGreaterThan(layerScale(0));
    expect(layerScale(0)).toBeGreaterThan(0);
  });

  it("builds a deterministic buffer inside the brief's counts and sizes", () => {
    expect(PARTICLE_COUNT).toBeGreaterThanOrEqual(60);
    expect(PARTICLE_COUNT).toBeLessThanOrEqual(110);
    expect(BUBBLE_COUNT).toBeGreaterThanOrEqual(8);
    expect(BUBBLE_COUNT).toBeLessThanOrEqual(16);

    const a = buildParticles();
    const b = buildParticles();
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(a.length).toBe(PARTICLE_COUNT * 5);

    let bubbles = 0;
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const [x, y, layer, size, kind] = [a[i * 5], a[i * 5 + 1], a[i * 5 + 2], a[i * 5 + 3], a[i * 5 + 4]];
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(1);
      expect(layer).toBeGreaterThanOrEqual(0);
      expect(layer).toBeLessThan(1);
      if (kind === 1) {
        bubbles++;
        expect(size).toBeGreaterThanOrEqual(4);
        expect(size).toBeLessThanOrEqual(8);
      } else {
        expect(kind).toBe(0);
        expect(size).toBeGreaterThanOrEqual(1);
        expect(size).toBeLessThanOrEqual(3);
      }
    }
    expect(bubbles).toBe(BUBBLE_COUNT);
  });
});

describe("the shafts", () => {
  it("is five to seven beams, all leaning the same way", () => {
    expect(SHAFTS.length).toBeGreaterThanOrEqual(5);
    expect(SHAFTS.length).toBeLessThanOrEqual(7);
    for (const s of SHAFTS) expect(s.leanDeg).toBeGreaterThan(0);
  });

  it("varies width, lean, reach and sway inside the brief's ranges", () => {
    for (const s of SHAFTS) {
      expect(s.leanDeg).toBeGreaterThanOrEqual(4);
      expect(s.leanDeg).toBeLessThanOrEqual(12);
      expect(s.widthPx).toBeGreaterThanOrEqual(90);
      expect(s.widthPx).toBeLessThanOrEqual(260);
      expect(s.end).toBeGreaterThanOrEqual(0.55);
      expect(s.end).toBeLessThanOrEqual(0.7);
      expect(s.swayPeriod).toBeGreaterThanOrEqual(9);
      expect(s.swayPeriod).toBeLessThanOrEqual(14);
    }
    // Varied, not a generated comb: no two beams share a width or a phase.
    expect(new Set(SHAFTS.map((s) => s.widthPx)).size).toBe(SHAFTS.length);
    expect(new Set(SHAFTS.map((s) => s.phase)).size).toBe(SHAFTS.length);
  });

  it("keeps the peaks pale enough to read as light and not as paint", () => {
    expect(SHAFT_PEAK).toBeLessThanOrEqual(0.14);
    expect(CAUSTIC_PEAK).toBeLessThanOrEqual(0.06);
    expect(VIGNETTE_PEAK).toBeGreaterThanOrEqual(0.06);
    expect(VIGNETTE_PEAK).toBeLessThanOrEqual(0.1);
  });
});
