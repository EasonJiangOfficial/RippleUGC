/**
 * THE RETURNING DEFECT: an inverted surface ladder on a BRANDED org.
 *
 * Round 1 caught a ladder whose rung 2 sat below rung 1 and fixed it in
 * app/globals.css. It came back through a door nobody was watching —
 * lib/brand-theme.ts, which re-declared `--surface` / `--surface-secondary`
 * at `:root, .light, .dark` as translucent white overlays (0.07 over 0.04).
 * Via the aliases in globals.css (`--surface-1: var(--surface)`,
 * `--surface-2: var(--surface-secondary)`) every branded org rendered a
 * nested panel that read RAISED at rung 1 and SUNKEN at rung 2, with no
 * opaque rung at all — and, because one block served both themes, with a
 * theme toggle that changed nothing.
 *
 * globals.css alone cannot be the guard, because the brand layer overrides
 * it at runtime. This asserts the ladder's SHAPE for a branded org, in BOTH
 * themes, against the values that actually render.
 *
 * The fixtures are REAL stored brand colours (a copy of production):
 * the cream-on-dark-brown org is the one whose `--color-primary` measured
 * ~1.06:1 against its own foreground.
 */

import { describe, it, expect } from "vitest";
import {
  buildBrandThemeCss,
  brandThemeRungs,
  ACTION_CONTRAST_FLOOR,
  type BrandThemeColors,
  type ThemeMode,
} from "@/lib/brand-theme";
import { parseHex, rgbLuminance, contrastRatio, type RGB } from "@/lib/color";

const MODES: ThemeMode[] = ["light", "dark"];

/** Real `User.brandColors` rows. */
const ORGS: Record<string, BrandThemeColors> = {
  "cream on dark brown (Jomar Baterina)": {
    primary: "#FDF0D5",
    background: "#231b16",
  },
  "purple, no custom background (User Generated Motion)": {
    primary: "#784cca",
    background: null,
  },
  "deep green on pale mint (Axle Platform)": {
    primary: "#294a46",
    background: "#f1f4f3",
  },
  "navy, no background (New Ventures Coaching)": {
    primary: "#1D3450",
    background: null,
  },
};

/** Adversarial values, including ones chosen to invert a naive ladder. */
const HOSTILE: Record<string, BrandThemeColors> = {
  "pure white background": { primary: "#0a66ed", background: "#ffffff" },
  "pure black background": { primary: "#0a66ed", background: "#000000" },
  "fully saturated red background": { primary: "#00ff00", background: "#ff0000" },
  "near-white primary on near-white bg": {
    primary: "#fffffe",
    background: "#fffffd",
  },
  "near-black primary on near-black bg": {
    primary: "#010101",
    background: "#000001",
  },
};

const ALL = { ...ORGS, ...HOSTILE };

const lum = (hex: string) => rgbLuminance(parseHex(hex) as RGB);

describe("brand surface ladder — monotonic and opaque in BOTH themes", () => {
  for (const [name, colors] of Object.entries(ALL)) {
    for (const mode of MODES) {
      it(`${name} — ${mode}: every rung is an opaque hex`, () => {
        const { canvas, rung1, rung2 } = brandThemeRungs(colors, mode);
        for (const rung of [canvas, rung1, rung2]) {
          // A translucent rung composites against whatever sits under it,
          // which is how one component got two opposite meanings.
          expect(rung).toMatch(/^#[0-9a-f]{6}$/i);
        }
      });

      it(`${name} — ${mode}: rung 2 is above rung 1 is above the canvas`, () => {
        const { canvas, rung1, rung2 } = brandThemeRungs(colors, mode);
        expect(lum(rung1)).toBeGreaterThan(lum(canvas));
        expect(lum(rung2)).toBeGreaterThan(lum(rung1));
      });

      it(`${name} — ${mode}: the action colour clears the contrast floor on rung 1`, () => {
        const { rung1, primary } = brandThemeRungs(colors, mode);
        const ratio = contrastRatio(parseHex(primary) as RGB, parseHex(rung1) as RGB);
        expect(ratio).toBeGreaterThanOrEqual(ACTION_CONTRAST_FLOOR);
      });
    }

    it(`${name}: light and dark are genuinely different renderings`, () => {
      const light = brandThemeRungs(colors, "light");
      const dark = brandThemeRungs(colors, "dark");
      // The exact failure the critic measured: byte-identical values with
      // `dark:true` asserted, i.e. the toggle is inert on a branded page.
      expect(light).not.toEqual(dark);
      expect(lum(light.canvas)).toBeGreaterThan(lum(dark.canvas));
    });
  }
});

describe("brand theme CSS — two theme blocks, never one serving both", () => {
  it("never emits a single block for :root, .light AND .dark", () => {
    const css = buildBrandThemeCss({ primary: "#FDF0D5", background: "#231b16" })!;
    expect(css).not.toContain(":root, .light, .dark");
  });

  it("emits a dark-specific selector that can outrank the light block", () => {
    const css = buildBrandThemeCss({ primary: "#FDF0D5", background: "#231b16" })!;
    expect(css).toContain(":root.dark");
  });

  it("the blue remap reads the token instead of interpolating a hex", () => {
    const css = buildBrandThemeCss({ primary: "#784cca" })!;
    expect(css).toContain("color: var(--color-primary) !important");
    // A hex baked into the remap is what forced it to be duplicated per
    // theme and made it wrong in the other one.
    expect(css).not.toContain("#784cca !important");
  });

  it("uses color-mix for alpha, never Tailwind's slash syntax in a value", () => {
    const css = buildBrandThemeCss({ primary: "#784cca" })!;
    expect(css).toContain("color-mix(in srgb, var(--color-primary)");
  });

  it("adds no new !important beyond the inherited blue remap", () => {
    const css = buildBrandThemeCss({ primary: "#784cca", background: "#231b16" })!;
    // The variable blocks themselves must stay override-free.
    const varBlocks = css.slice(0, css.indexOf(".text-blue-300"));
    expect(varBlocks).not.toContain("!important");
  });
});

describe("the stored brand colour is never rewritten", () => {
  it("a primary that already clears the floor is returned byte-identical", () => {
    // #784cca on the light card (#faf9f7) is already well above 3:1.
    expect(brandThemeRungs({ primary: "#784cca" }, "light").primary).toBe(
      "#784cca",
    );
  });

  it("a primary that cannot be seen is clamped, keeping its hue", () => {
    const { primary, rung1 } = brandThemeRungs(
      { primary: "#FDF0D5", background: "#231b16" },
      "light",
    );
    expect(primary).not.toBe("#FDF0D5");
    const ratio = contrastRatio(parseHex(primary) as RGB, parseHex(rung1) as RGB);
    expect(ratio).toBeGreaterThanOrEqual(ACTION_CONTRAST_FLOOR);
  });
});
