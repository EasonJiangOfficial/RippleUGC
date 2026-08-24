/**
 * The /inspiration section identities must stay DISTINCT.
 *
 * This guard exists because of a specific, shipped failure. A "palette
 * consolidation" round rewrote `resolveAccent()` in
 * components/inspiration/SectionHeader.tsx so that every decorative accent
 * collapsed onto one entry, and that entry was `--surface-hover`. Four
 * sections each declaring a different identity (`orange`, `blue`, `amber`,
 * `violet`) rendered four byte-identical 5%-black squares — measured live at
 * `rgba(9, 9, 11, 0.05)`, roughly a 2% luminance step on warm paper — while
 * the component's own docblock promised "a distinct identity via a tinted
 * icon chip". Nothing failed. The call sites still compiled, the types still
 * held, and the collapse was invisible to every test in the repo.
 *
 * NOTION-LAYER.md conflict 2 now permits colour on non-action surfaces and
 * names "section panels" explicitly, so the collapse is not just dull, it is
 * wrong. This file is the thing that would have caught it.
 *
 * DISCOVERY, NOT A LIST. Following the model of
 * `accent-cast-contrast.test.ts`: the legal token set is discovered from
 * app/globals.css at run time, and the identities under test are discovered
 * from `SECTION_ACCENT` itself. A hardcoded list of the four hues could only
 * ever guard the hues someone remembered to write down — and the identity
 * most likely to break the rule is a fifth one added later by someone who
 * never read this file.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SECTION_ACCENT,
  type SectionAccent,
} from "@/components/inspiration/SectionHeader";

const CSS = readFileSync(join(__dirname, "..", "..", "app", "globals.css"), "utf8");
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

function block(startMarker: string): Record<string, string> {
  const i = CSS.indexOf(startMarker);
  if (i < 0) throw new Error(`globals.css: cannot find block ${startMarker}`);
  const body = stripComments(CSS.slice(i, CSS.indexOf("\n  }", i)));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const THEMES = [
  ["Day", block("  :root,\n  .light {")],
  ["Night", block("  .dark {")],
] as const;

type RGB = readonly [number, number, number];

function parseHex(hex: string): RGB {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  if (!m) throw new Error(`not a hex value: ${hex}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

const srgb = (c: number) => {
  const x = c / 255;
  return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
};

function lab([r, g, b]: RGB): [number, number, number] {
  const [R, G, B] = [srgb(r), srgb(g), srgb(b)];
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const t = (v: number) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  return [116 * t(Y) - 16, 500 * (t(X) - t(Y)), 200 * (t(Y) - t(Z))];
}

/** CIE76 dE with the L* term dropped — the technique
 *  `accent-cast-contrast.test.ts` uses, and for the same reason. A plain
 *  dE counts lightness, so it scores two hues that read identically once
 *  they sit at similar brightness as comfortably far apart. The a*b* plane
 *  is the axis a hue actually lives on. */
const chromaticDeltaE = (x: RGB, y: RGB): number => {
  const [, a1, b1] = lab(x);
  const [, a2, b2] = lab(y);
  return Math.hypot(a1 - a2, b1 - b2);
};

/**
 * Minimum separation between any two SECTION fills, in the a*b* plane,
 * in either theme.
 *
 * 20 is not reverse-engineered from what currently passes — it is the value
 * `accent-cast-contrast.test.ts` already uses (its CHROMATIC_DE_FLOOR) for
 * "this is still a distinct colour and not the thing behind it". The same
 * question is being asked here about two chips instead of a chip and its
 * ground, so it takes the same answer.
 *
 * WHAT IT COST TO SET IT HONESTLY. All 35 four-subsets of the seven-hue
 * cast were scored on their worst pair across both themes before this
 * number was written down. The first-chosen set — marigold, sky, mocha,
 * midnight — came in at 19.0 (Night marigold #8d5f00 vs Night mocha
 * #8c3e00) and FAILS this floor. It was swapped rather than the floor
 * lowered to fit it. Of the subsets that use no red-family hue, exactly one
 * clears 20:
 *
 *     saffron + sky + midnight + mocha    21.2
 *     marigold + sky + midnight + mocha   19.0
 *     any subset pairing marigold+saffron  4.5
 *
 * The margin is thin on purpose. 22.5 is the hard CEILING for any four of
 * these hues (Day sky vs midnight), so there is no comfortable set to move
 * to; the honest floor sits just under the best available, and this test is
 * what stops a later token tweak from quietly eating the 1.2 that is left.
 */
const SECTION_SEPARATION_FLOOR = 20;

/** Every identity in the map. `red` is the SEMANTIC danger slot, not a
 *  member of the decorative cast, so it is excluded from the distinctness
 *  and cast-membership rules — but not from the "token must exist" rule. */
const IDENTITIES = Object.keys(SECTION_ACCENT) as SectionAccent[];
const DECORATIVE = IDENTITIES.filter((k) => k !== "red");

/** The accent cast, discovered from globals.css rather than listed. */
function discoverCast(theme: Record<string, string>): string[] {
  return Object.keys(theme).filter(
    (k) => k.startsWith("--accent-") && !k.endsWith("-ink"),
  );
}

describe("every /inspiration section carries its own identity", () => {
  it("has more than one decorative identity to distinguish", () => {
    /* If this ever drops to 1 the distinctness case below passes vacuously,
       which is exactly how the original collapse would have slipped past. */
    expect(DECORATIVE.length).toBeGreaterThan(1);
  });

  it("no two decorative identities resolve to the same fill", () => {
    const fills = DECORATIVE.map((k) => SECTION_ACCENT[k].fill);
    expect(new Set(fills).size, `collapsed fills: ${fills.join(", ")}`).toBe(
      fills.length,
    );
  });

  it("no decorative identity falls back to a neutral surface token", () => {
    for (const k of DECORATIVE) {
      /* `--surface-hover` was the exact value the collapse landed on. Any
         neutral would be the same bug. */
      expect(SECTION_ACCENT[k].fill, `${k}`).toMatch(/^--accent-/);
    }
  });

  for (const [themeName, theme] of THEMES) {
    it(`${themeName}: every decorative fill is a real member of the discovered cast`, () => {
      const cast = discoverCast(theme);
      expect(cast.length, `${themeName}: discovered no accent tokens`).toBeGreaterThan(0);
      for (const k of DECORATIVE) {
        expect(cast, `${themeName} ${k}`).toContain(SECTION_ACCENT[k].fill);
      }
    });

    it(`${themeName}: every token named by the map is actually defined`, () => {
      for (const k of IDENTITIES) {
        const { fill, ink } = SECTION_ACCENT[k];
        expect(theme[fill], `${themeName} ${k} fill ${fill}`).toBeDefined();
        if (ink) expect(theme[ink], `${themeName} ${k} ink ${ink}`).toBeDefined();
      }
    });

    it(`${themeName}: a solid chip draws its icon in its OWN measured ink`, () => {
      /* The -ink companions are measured against their own fill by
         accent-cast-contrast.test.ts. That guarantee only transfers here if
         the chip pairs a fill with the ink belonging to THAT fill — pairing
         marigold's fill with sky's ink would be legible nowhere. */
      for (const k of IDENTITIES) {
        const { fill, ink } = SECTION_ACCENT[k];
        if (ink) expect(ink, `${k}`).toBe(`${fill}-ink`);
      }
    });
  }

  for (const [themeName, theme] of THEMES) {
    it(`${themeName}: no two section fills read as the same colour (>= ${SECTION_SEPARATION_FLOOR} in hue alone)`, () => {
      /* The distinctness case above only proves the fills are different
         TOKENS. Two different tokens can still be the same colour on
         screen — which is the failure this catches, and the one that was
         actually present: dark marigold and dark mocha are two different
         tokens and 19.0 apart, i.e. two amber squares. */
      const fills = DECORATIVE.map((k) => SECTION_ACCENT[k].fill);
      for (let i = 0; i < fills.length; i++) {
        for (let j = i + 1; j < fills.length; j++) {
          const a = theme[fills[i]];
          const b = theme[fills[j]];
          expect(a, `${themeName} ${fills[i]}`).toBeDefined();
          expect(b, `${themeName} ${fills[j]}`).toBeDefined();
          expect(
            chromaticDeltaE(parseHex(a), parseHex(b)),
            `${themeName} ${fills[i]} vs ${fills[j]}`
          ).toBeGreaterThanOrEqual(SECTION_SEPARATION_FLOOR);
        }
      }
    });
  }

  it("never paints a section identity in the ACTION blue", () => {
    /* NOTION-LAYER.md rule 1: the cast is for surfaces, blue means action.
       `--accent-sky` is a legal cast member and is NOT --color-primary; this
       catches someone reaching for the primary token directly. */
    for (const k of DECORATIVE) {
      expect(SECTION_ACCENT[k].fill).not.toBe("--color-primary");
    }
  });
});
