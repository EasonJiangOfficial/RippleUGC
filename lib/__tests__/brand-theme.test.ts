/**
 * Unit tests for `lib/brand-theme.ts` — the PURE theme module shared by the
 * brand/community login injector (`BrandThemeInjector`) and the creator-facing
 * brand surfaces (`BrandThemeStyle` on the sponsored campaign page + community
 * member view).
 *
 * Pins:
 *  - boundary validation of the raw `User.brandColors` JSON (only valid hex
 *    survives; garbage → null, never half-applied),
 *  - the generated CSS (design-system vars + Tailwind blue remaps) including
 *    dark/light parity and the readable-foreground luminance switch,
 *  - "no theme → no CSS" (regression pin for unthemed brands).
 */
import { describe, it, expect } from "vitest";
import {
  parseBrandThemeColors,
  buildBrandThemeCss,
  isValidHex,
  readableForeground,
  readableForegroundForGradient,
} from "@/lib/brand-theme";

describe("isValidHex", () => {
  it("accepts 6-digit hex with or without #", () => {
    expect(isValidHex("#ff0066")).toBe(true);
    expect(isValidHex("FF0066")).toBe(true);
    expect(isValidHex(" #abcdef ")).toBe(true);
  });

  it("rejects everything else", () => {
    expect(isValidHex("#fff")).toBe(false); // 3-digit not supported
    expect(isValidHex("red")).toBe(false);
    expect(isValidHex("#ff00zz")).toBe(false);
    expect(isValidHex("")).toBe(false);
    expect(isValidHex(null)).toBe(false);
    expect(isValidHex(undefined)).toBe(false);
  });
});

describe("parseBrandThemeColors", () => {
  it("keeps valid primary + background", () => {
    expect(
      parseBrandThemeColors({ primary: "#ff0066", background: "#101820" }),
    ).toEqual({ primary: "#ff0066", background: "#101820" });
  });

  it("drops an invalid primary but keeps a valid background (and vice versa)", () => {
    expect(
      parseBrandThemeColors({ primary: "garbage", background: "#101820" }),
    ).toEqual({ primary: undefined, background: "#101820" });
    expect(
      parseBrandThemeColors({ primary: "#ff0066", background: "nope" }),
    ).toEqual({ primary: "#ff0066", background: undefined });
  });

  it("returns null when nothing usable remains (no half-applied theme)", () => {
    expect(parseBrandThemeColors({ primary: "bad", background: "worse" })).toBe(
      null,
    );
    // secondary alone drives no CSS — not a usable theme.
    expect(parseBrandThemeColors({ secondary: "#00ff00" })).toBe(null);
    // background: null means "use the default theme bg".
    expect(parseBrandThemeColors({ background: null })).toBe(null);
    expect(parseBrandThemeColors({})).toBe(null);
  });

  it("returns null for non-object JSON (null, arrays, strings, numbers)", () => {
    expect(parseBrandThemeColors(null)).toBe(null);
    expect(parseBrandThemeColors(undefined)).toBe(null);
    expect(parseBrandThemeColors(["#ff0066"])).toBe(null);
    expect(parseBrandThemeColors("#ff0066")).toBe(null);
    expect(parseBrandThemeColors(42)).toBe(null);
  });

  it("ignores non-string color values (injection-shaped JSON)", () => {
    expect(
      parseBrandThemeColors({
        primary: { evil: true },
        background: ["#101820"],
      }),
    ).toBe(null);
  });
});

describe("buildBrandThemeCss", () => {
  it("emits the design-system primary variables for a primary color", () => {
    const css = buildBrandThemeCss({ primary: "#ff0066" });
    expect(css).toBeTruthy();
    expect(css).toContain("--color-primary: #ff0066");
    expect(css).toContain("--color-primary-hover:");
    expect(css).toContain("--color-primary-foreground:");
    // Tailwind blue remaps come along.
    expect(css).toContain(".bg-blue-500");
    expect(css).toContain(".text-blue-300");
  });

  it("has dark/light parity — selectors target :root AND .dark (and .light for backgrounds)", () => {
    const css = buildBrandThemeCss({
      primary: "#ff0066",
      background: "#101820",
    });
    expect(css).toContain(":root, .dark:root, .dark");
    expect(css).toContain(":root, .light, .dark");
  });

  it("picks readable foregrounds: white on a dark primary, dark ink on a light one", () => {
    expect(buildBrandThemeCss({ primary: "#111111" })).toContain(
      "--color-primary-foreground: #ffffff",
    );
    expect(buildBrandThemeCss({ primary: "#f5f0e6" })).toContain(
      "--color-primary-foreground: #1a1a1a",
    );
  });

  it("emits readable surface variables for dark vs light backgrounds", () => {
    const dark = buildBrandThemeCss({ background: "#101820" })!;
    expect(dark).toContain("--background: #101820");
    expect(dark).toContain("--foreground: #f4f4f5"); // light text on dark bg

    const light = buildBrandThemeCss({ background: "#fdfbf7" })!;
    expect(light).toContain("--background: #fdfbf7");
    expect(light).toContain("--foreground: #111111"); // dark text on light bg
  });

  it("returns null when there is nothing valid to inject", () => {
    expect(buildBrandThemeCss({})).toBe(null);
    expect(buildBrandThemeCss({ primary: "garbage" })).toBe(null);
    expect(buildBrandThemeCss({ background: null })).toBe(null);
    expect(buildBrandThemeCss({ secondary: "#00ff00" })).toBe(null);
  });

  it("never references the BRAND logo — theme and logo swap stay decoupled", () => {
    const css = buildBrandThemeCss({
      primary: "#ff0066",
      background: "#101820",
    })!;
    // The CSS may pick WHICH Ripple wordmark variant is visible
    // (data-logo-variant — readable on the themed background), but it must
    // never reference the brand's own logo asset/endpoint: creator surfaces
    // keep the Ripple logo by construction.
    expect(css).not.toContain("/api/brand/logo");
    expect(css).not.toMatch(/brandLogo/i);
  });
});


describe("buildBrandThemeCss — logo variant follows the THEMED background", () => {
  it("a dark background forces the LIGHT wordmark (and hides the dark one)", () => {
    const css = buildBrandThemeCss({ background: "#1f1b16" })!;
    expect(css).toContain(
      'img[data-logo-variant="dark"] { display: none !important; }',
    );
    expect(css).toContain(
      'img[data-logo-variant="light"] { display: block !important; }',
    );
  });

  it("a light background forces the DARK wordmark (covers dark-mode users)", () => {
    const css = buildBrandThemeCss({ background: "#f6f1e7" })!;
    expect(css).toContain(
      'img[data-logo-variant="dark"] { display: block !important; }',
    );
    expect(css).toContain(
      'img[data-logo-variant="light"] { display: none !important; }',
    );
  });

  it("a primary-only theme (no background) emits NO logo rules", () => {
    const css = buildBrandThemeCss({ primary: "#ff5500", background: null })!;
    expect(css).not.toContain("data-logo-variant");
  });
});

/**
 * `readableForeground` / `readableForegroundForGradient` — the exported
 * helpers used by raw-hex `style={{}}` sites (InviteLandingCard, the
 * campaigns[id] header monogram, BrandSidebar gradient tiles) that sit
 * OUTSIDE the CSS-var theme and therefore never picked up
 * `--color-primary-foreground`. These pin the SAME 0.6-luminance threshold
 * as `buildBrandThemeCss`'s `--color-primary-foreground` above — one source
 * of truth, two call paths (CSS var vs. inline style).
 */
describe("readableForeground", () => {
  it("returns dark ink for a light hex", () => {
    expect(readableForeground("#f5f0e6")).toBe("#1a1a1a");
    expect(readableForeground("#ffffff")).toBe("#1a1a1a");
  });

  it("returns white for a dark hex", () => {
    expect(readableForeground("#111111")).toBe("#ffffff");
    expect(readableForeground("#000000")).toBe("#ffffff");
  });

  it("boundary: crosses from white to dark ink exactly at the 0.6 luminance threshold", () => {
    // #cbcbcb ≈ 0.5972 luminance (below 0.6) → white.
    expect(readableForeground("#cbcbcb")).toBe("#ffffff");
    // #cccccc ≈ 0.6038 luminance (above 0.6) → dark ink. One RGB step apart —
    // pins the threshold isn't off-by-a-shade.
    expect(readableForeground("#cccccc")).toBe("#1a1a1a");
  });

  it("falls back to white for invalid/unparseable hex (matches the historical default)", () => {
    expect(readableForeground("not-a-color")).toBe("#ffffff");
    expect(readableForeground("")).toBe("#ffffff");
    expect(readableForeground("#zzz")).toBe("#ffffff");
    expect(readableForeground("#fff")).toBe("#ffffff"); // 3-digit unsupported, same as isValidHex
  });
});

describe("readableForegroundForGradient", () => {
  it("returns dark ink when both gradient stops are light", () => {
    expect(readableForegroundForGradient("#f5f0e6", "#ffffff")).toBe("#1a1a1a");
  });

  it("returns white when both gradient stops are dark", () => {
    expect(readableForegroundForGradient("#111111", "#000000")).toBe("#ffffff");
  });

  it("uses the AVERAGE of the two stops, not either stop alone", () => {
    // #cacaca ≈ 0.5906 luminance — ALONE this is below 0.6 → white.
    // #e0e0e0 ≈ 0.7454 luminance — ALONE this is above 0.6 → dark ink.
    // Averaged: ≈ 0.668 → above 0.6 → dark ink. If the implementation
    // regressed to reading only the first stop, this would wrongly return
    // white instead.
    expect(readableForeground("#cacaca")).toBe("#ffffff");
    expect(readableForeground("#e0e0e0")).toBe("#1a1a1a");
    expect(readableForegroundForGradient("#cacaca", "#e0e0e0")).toBe("#1a1a1a");
  });

  it("a light+dark mix averaging below 0.6 returns white", () => {
    // avg(#f5f0e6, #111111) ≈ 0.44 — below 0.6.
    expect(readableForegroundForGradient("#f5f0e6", "#111111")).toBe("#ffffff");
  });

  it("falls back to white only when BOTH stops are unparseable", () => {
    expect(readableForegroundForGradient("garbage", "also-garbage")).toBe("#ffffff");
  });

  it("treats an unparseable stop as light (matches luminance()'s own fallback), still averaging with the valid stop", () => {
    // One valid dark stop (#111111, lum ≈ 0.0056) + one unparseable stop
    // (falls back to luminance 1, per `luminance()`'s own contract) →
    // avg ≈ 0.503 — below 0.6 → white.
    expect(readableForegroundForGradient("#111111", "garbage")).toBe("#ffffff");
  });
});
