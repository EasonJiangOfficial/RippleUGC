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

  it("never paints a section identity in the ACTION blue", () => {
    /* NOTION-LAYER.md rule 1: the cast is for surfaces, blue means action.
       `--accent-sky` is a legal cast member and is NOT --color-primary; this
       catches someone reaching for the primary token directly. */
    for (const k of DECORATIVE) {
      expect(SECTION_ACCENT[k].fill).not.toBe("--color-primary");
    }
  });
});
