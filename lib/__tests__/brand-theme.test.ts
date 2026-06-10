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

  it("never references any logo — theme and logo are decoupled by construction", () => {
    const css = buildBrandThemeCss({
      primary: "#ff0066",
      background: "#101820",
    })!;
    expect(css).not.toMatch(/logo/i);
  });
});
