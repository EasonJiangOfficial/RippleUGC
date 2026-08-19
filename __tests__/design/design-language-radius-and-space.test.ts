/**
 * Ripple V2 design-language page — section 03 states two numeric laws, and
 * then renders a specimen claiming to obey them.
 *
 *   "4px base. Radius is 0; 2px only on elements under 24px tall
 *    (tags, checks)."
 *
 * Both are printed as fact beside the thing they describe, which is what
 * makes them dangerous: a reviewer reads the note, glances at the eight bars,
 * and files the law as verified. Neither half is checked anywhere. The
 * typography test re-derives the printed type spec from the cascade and the
 * tokens test re-derives the printed contrast ratios from the hexes — this is
 * the same drift hazard on the third and last set of numbers the page prints
 * about itself, and it is the one nobody floored.
 *
 * Concretely, what goes wrong with no guard:
 *
 *  - RADIUS. "Radius is 0" is the loudest thing in this language — section 10
 *    lists "pills, glass, blur" under Killed, and every button, input, card,
 *    table and modal declares `border-radius: 0` by hand. One rounded corner
 *    added later reads as a bug in the screenshot and as nothing at all in
 *    the diff. The 2px exemption is narrow and named: things under 24px tall.
 *  - THE SPACE SCALE. The eight bars are the visual proof of "4px base" and
 *    they are a bare array literal — a typo'd 30 renders a bar of a plausible
 *    height that quietly disproves the caption above it. The values are also
 *    the React keys of the map that renders them, so a duplicate silently
 *    drops a bar from the specimen.
 *
 * Asserted against the REAL source file: the scoped stylesheet AND the inline
 * styles in the markup, because the specimen boxes set their radius inline
 * where no CSS rule can be read.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const CLIENT = readFileSync(
  join(__dirname, "..", "..", "app", "review", "harness", "design-language", "DesignLanguageClient.tsx"),
  "utf8",
);

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

/** The scoped stylesheet's rules, flat. Nested at-rules declare no radius. */
function rules(): Array<{ selector: string; decls: Record<string, string> }> {
  const out: Array<{ selector: string; decls: Record<string, string> }> = [];
  for (const m of stripComments(CLIENT).matchAll(/(^|\n)([.@:][^{}\n]*?)\s*\{([^{}]*)\}/g)) {
    const decls: Record<string, string> = {};
    for (const d of m[3].matchAll(/([a-z-]+)\s*:\s*([^;]+)/g)) decls[d[1]] = d[2].trim();
    out.push({ selector: m[2].trim(), decls });
  }
  if (out.length === 0) throw new Error("DesignLanguageClient: parsed zero CSS rules");
  return out;
}

const RULES = rules();

/** A CSS length in px, or null if it is not a plain px/unitless-zero value. */
function px(value: string | undefined): number | null {
  if (value === undefined) return null;
  const m = /^(-?[\d.]+)(px)?$/.exec(value.trim());
  if (!m) return null;
  if (!m[2] && Number(m[1]) !== 0) return null; // a bare non-zero number is not a length
  return Number(m[1]);
}

/** Every radius the page sets: from the sheet, and from the markup's inline styles. */
const SHEET_RADII = RULES.filter((r) => r.decls["border-radius"] !== undefined).map((r) => ({
  where: r.selector,
  radius: r.decls["border-radius"],
  height: r.decls["height"],
}));

// React renders a unitless number on a length property as px, so `borderRadius: 2`
// is 2px on the wire. Normalise it to the CSS spelling so both sources compare alike.
const INLINE_RADII = [...stripComments(CLIENT).matchAll(/borderRadius:\s*([\d.]+)/g)].map((m) => ({
  where: "inline style",
  radius: `${m[1]}px`,
  height: undefined as string | undefined,
}));

const RADII = [...SHEET_RADII, ...INLINE_RADII];

const FLAT_ONLY_AT = 24; // the exemption's own ceiling, quoted from the note

describe("design-language — radius is 0, and 2px only where the note allows it", () => {
  it("finds radii at all — a sheet that declared none would pass vacuously", () => {
    // Radius 0 is declared by hand on buttons, inputs/selects, the checkbox,
    // the tag and the two grid specimen boxes. Far fewer than this means the
    // parser stopped matching, not that the page stopped rounding corners.
    expect(RADII.length).toBeGreaterThanOrEqual(6);
    expect(INLINE_RADII.length).toBeGreaterThanOrEqual(2);
  });

  it("never rounds past 2px — a pill or a circle is on the Killed list", () => {
    const loud = RADII.filter((r) => {
      const v = px(r.radius);
      return v === null || v > 2;
    });
    expect(loud.map((r) => `${r.where}: ${r.radius}`), "radius above the 2px ceiling").toEqual([]);
  });

  it("keeps anything 24px or taller perfectly square, which is the actual law", () => {
    // The exemption is for small chrome only. A 36px button that took the
    // tags' 2px would break the hard-edged silhouette the whole language is
    // built on, and every check above would still pass.
    const tall = SHEET_RADII.filter((r) => {
      const h = px(r.height);
      return h !== null && h >= FLAT_ONLY_AT;
    });
    expect(tall.length, "no rule declares a height at or above the ceiling").toBeGreaterThanOrEqual(2);
    const rounded = tall.filter((r) => px(r.radius) !== 0);
    expect(rounded.map((r) => `${r.where}: ${r.height} tall, radius ${r.radius}`)).toEqual([]);
  });

  it("takes the exemption only where the note says — under 24px tall", () => {
    const exempt = SHEET_RADII.filter((r) => (px(r.radius) ?? 0) > 0 && r.height !== undefined);
    const wrong = exempt.filter((r) => (px(r.height) ?? Infinity) >= FLAT_ONLY_AT);
    expect(wrong.map((r) => `${r.where}: ${r.height} tall`)).toEqual([]);
  });
});

/** The eight bars of the spacing specimen, read out of the map that renders them. */
function spaceScale(): number[] {
  const m = /\{\s*\[([\d,\s]+)\]\.map\(\(s\)/.exec(stripComments(CLIENT));
  if (!m) throw new Error("DesignLanguageClient: cannot find the spacing specimen array");
  return m[1]
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => !Number.isNaN(n));
}

const SPACE = spaceScale();

describe("design-language — the spacing specimen proves the 4px base it prints", () => {
  it("parsed the scale at all — an empty array would pass every check below vacuously", () => {
    expect(SPACE.length).toBeGreaterThanOrEqual(6);
  });

  it("puts every step on the 4px base, which is the claim the note makes", () => {
    const off = SPACE.filter((s) => s <= 0 || s % 4 !== 0);
    expect(off, "steps that are not a positive multiple of 4").toEqual([]);
  });

  it("ascends strictly, so the specimen reads as a scale rather than a bag of bars", () => {
    expect(SPACE).toEqual([...SPACE].sort((a, b) => a - b));
  });

  it("repeats no step — each value is the React key of the bar it draws", () => {
    // `key={s}`: a duplicated step does not render twice, it renders once and
    // silently loses a bar, so the specimen under-states the scale it proves.
    expect(new Set(SPACE).size).toBe(SPACE.length);
  });
});
