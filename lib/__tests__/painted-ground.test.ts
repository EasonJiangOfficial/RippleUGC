/**
 * The visual-capture theme gate, finally under test.
 *
 * This predicate decides whether a screenshot counts as EVIDENCE that a theme
 * rendered. It lived in `e2e/visual/capture.ts`, which the vitest config
 * excludes, so it was never covered — and it was wrong three times in a row
 * (see the module docblock). The regressions are pinned here by name.
 */
import { describe, it, expect } from "vitest";
import {
  readPaintedGround,
  DARK_GROUND_MAX_LUMINANCE,
} from "@/lib/design/painted-ground";

// The two real app-shell grounds (app/globals.css `--background`). Named, not
// inlined at each use, so it is obvious when a retune moves them.
const NIGHT = "rgb(7, 9, 16)"; // #070910
const DAY = "rgb(250, 250, 250)"; // #FAFAFA

describe("readPaintedGround refuses anything that is not a painted ground", () => {
  /* REGRESSION (2026-08-14). An unpainted body computes to rgba(0, 0, 0, 0).
     The previous check parsed the first three numbers, measured luminance 0,
     and banked it as a valid DARK capture — while the page painted nothing.
     "Black" and "nothing" are the same three numbers; only alpha separates
     them. */
  it("REFUSES a fully transparent body instead of reading it as black", () => {
    const result = readPaintedGround("rgba(0, 0, 0, 0)");
    expect(result.ok, "a transparent ground must not count as dark").toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/opaque/i);
  });

  it("REFUSES the `transparent` keyword", () => {
    expect(readPaintedGround("transparent").ok).toBe(false);
  });

  it("REFUSES a partly transparent ground — the pixels are not the token", () => {
    // Would otherwise measure as a perfectly good dark ground.
    expect(readPaintedGround("rgba(7, 9, 16, 0.5)").ok).toBe(false);
    expect(readPaintedGround("rgba(7, 9, 16, 0.999)").ok).toBe(false);
  });

  /* REGRESSION (2026-08-14, second pass). The first fix scraped numbers with
     /-?\d+(\.\d+)?/g, which SPLIT scientific notation: the alpha of
     `rgba(0, 0, 0, 1e-7)` became the tokens "1" and "7", so the 4th number
     read as exactly 1, the colour passed as fully opaque, and a transparent
     ground was banked as dark evidence anyway. A regex that scrapes numbers
     cannot tell which number it found. */
  it("REFUSES a transparent ground whose alpha is in scientific notation", () => {
    const result = readPaintedGround("rgba(0, 0, 0, 1e-7)");
    expect(
      result.ok,
      "1e-7 alpha is transparent — a number-scraping parser reads it as alpha 1",
    ).toBe(false);
  });

  /* Same root cause, opposite direction: `color(srgb 1 1 1)` is WHITE, but its
     channels are 0-1 floats. Read as 0-255 they measure luminance ~0.0003 and
     the gate called it dark — the exact light-rendered-as-dark mix-up it
     exists to catch. Colour spaces this parser does not understand are refused
     outright: "cannot verify" must never degrade into "looks dark". */
  it("REFUSES colour syntaxes it cannot parse instead of misreading them", () => {
    for (const exotic of [
      "color(srgb 1 1 1)",
      "color(srgb 0 0 0)",
      "color(srgb 0 0 0 / 0)",
      "hsla(0, 0%, 0%, 0)",
      "lab(0 0 0 / 0)",
      "oklch(0 0 0 / 0)",
      "#00000000",
      "#0000",
    ]) {
      expect(
        readPaintedGround(exotic).ok,
        `"${exotic}" must be refused, not guessed at`,
      ).toBe(false);
    }
  });

  it("ACCEPTS the modern space-separated syntax, alpha and all", () => {
    const opaque = readPaintedGround("rgb(7 9 16)");
    expect(opaque.ok && opaque.isDark).toBe(true);
    expect(readPaintedGround("rgb(7 9 16 / 1)").ok).toBe(true);
    expect(readPaintedGround("rgb(7 9 16 / 0.5)").ok).toBe(false);
    expect(readPaintedGround("rgb(0 0 0 / 0)").ok).toBe(false);
  });

  it("REFUSES junk rather than guessing", () => {
    for (const junk of [
      "",
      "   ",
      "none",
      "rgb(7, 9)",
      "not-a-colour",
      "rgb(7, 9, 16, 1, 1)",
      "rgb(a, b, c)",
      "rgb(7 9 16 / 1 / 1)",
    ]) {
      expect(readPaintedGround(junk).ok, `"${junk}" should be refused`).toBe(false);
    }
  });

  it("ACCEPTS an explicit alpha of exactly 1", () => {
    const result = readPaintedGround("rgba(7, 9, 16, 1)");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.isDark).toBe(true);
  });
});

describe("readPaintedGround separates the two real grounds", () => {
  it("classifies Night as dark and Day as light", () => {
    const night = readPaintedGround(NIGHT);
    const day = readPaintedGround(DAY);
    expect(night.ok && night.isDark, `${NIGHT} should be dark`).toBe(true);
    expect(day.ok && !day.isDark, `${DAY} should be light`).toBe(true);
  });

  /* The whole point of the band replacing a pinned literal is that it must
     survive a retune. It is only worth having if it still catches the mix-up
     it exists for, so assert MARGIN, not just the verdict: a bound that the
     grounds sit near would be one retune away from flapping. */
  it("keeps both grounds far from the bound, so a retune cannot flip them", () => {
    const night = readPaintedGround(NIGHT);
    const day = readPaintedGround(DAY);
    if (!night.ok || !day.ok) throw new Error("both grounds must parse");

    expect(
      DARK_GROUND_MAX_LUMINANCE - night.luminance,
      "Night has drifted close to the dark/light bound",
    ).toBeGreaterThan(0.1);
    expect(
      day.luminance - DARK_GROUND_MAX_LUMINANCE,
      "Day has drifted close to the dark/light bound",
    ).toBeGreaterThan(0.1);
  });

  /* A gate nobody can fail is worse than no gate: this is the exact mix-up
     the check exists for — a "dark" capture that actually rendered light. */
  it("a light ground labelled dark is caught, and the reverse", () => {
    const day = readPaintedGround(DAY);
    const night = readPaintedGround(NIGHT);
    if (!day.ok || !night.ok) throw new Error("both grounds must parse");
    expect(day.isDark, "Day must not satisfy a dark capture").toBe(false);
    expect(night.isDark, "Night must not satisfy a light capture").toBe(true);
  });
});
