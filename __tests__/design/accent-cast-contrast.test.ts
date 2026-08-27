/**
 * The accent cast — legibility guard for BOTH themes.
 *
 * docs/design/NOTION-LAYER.md adds nine hues (marigold, coral, saffron,
 * vermillion, signal, sky, sky-tint, midnight, mocha) whose job is SURFACES
 * AND PILLS, never actions. The reference supplies LIGHT values only and
 * states plainly that the dark counterparts must be derived and verified.
 * This file is that verification, re-derived from app/globals.css at run
 * time so it cannot go stale against the tokens it guards.
 *
 * Every assertion is a FLOOR, never a snapshot: pushing a hue further from
 * its ground, or its ink further from the fill, stays legal and silent.
 * Only regression turns this red.
 *
 * WHY THE LIGHTNESS TERM IS REMOVED FROM THE PAIRWISE MEASUREMENT
 *
 * A contrast ratio answers "is this panel visible against the page". It
 * does NOT answer "does this panel still read as a colour", and those come
 * apart in exactly the case this cast is most exposed to. #02093a is a fine
 * midnight-navy panel on paper (17.04:1) and is invisible on the near-black
 * dark canvas (1.10:1) — a plain ratio catches that one. But the mirror
 * failure is silent: lift a hue's lightness until it clears any ratio you
 * like and you can take all of its chroma away doing it, and the panel that
 * results is grey. CIE76 dE counts lightness, so it scores that grey as
 * "far from the ground" for the same reason the ratio does — they are
 * measuring the same axis twice.
 *
 * Dropping the L* term leaves the a*b* plane, which is the axis a hue
 * actually lives on. That is the check that says a marigold panel is still
 * MARIGOLD and not a beige rectangle, and it is the one that fails when a
 * derivation goes wrong. It is the same technique
 * __tests__/design/palette-contrast.test.ts uses on the categorical chart
 * series, applied to the problem it was invented for.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const CSS = readFileSync(join(__dirname, "..", "..", "app", "globals.css"), "utf8");
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

function block(startMarker: string): Record<string, string> {
  const i = CSS.indexOf(startMarker);
  if (i < 0) throw new Error(`globals.css: cannot find block ${startMarker}`);
  const end = CSS.indexOf("\n  }", i);
  const body = stripComments(CSS.slice(i, end));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const DAY = block("  :root,\n  .light {");
const NIGHT = block("  .dark {");

type RGB = readonly [number, number, number];

function parseHex(hex: string): RGB | null {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

const srgb = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};

function luminance([r, g, b]: RGB): number {
  return 0.2126 * srgb(r) + 0.7152 * srgb(g) + 0.0722 * srgb(b);
}

function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function lab([r, g, b]: RGB): [number, number, number] {
  const [R, G, B] = [srgb(r), srgb(g), srgb(b)];
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const t = (v: number) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  return [116 * t(Y) - 16, 500 * (t(X) - t(Y)), 200 * (t(Y) - t(Z))];
}

/** C*ab — how much colour there is, independent of how light it is. */
const chroma = (c: RGB): number => {
  const [, a, b] = lab(c);
  return Math.hypot(a, b);
};

/** CIE76 dE with the L* term dropped. See the header. */
const chromaticDeltaE = (x: RGB, y: RGB): number => {
  const [, a1, b1] = lab(x);
  const [, a2, b2] = lab(y);
  return Math.hypot(a1 - a2, b1 - b2);
};

/** Hue angle in degrees. Used only to prove the dark cast was DERIVED from
 *  the light one rather than picked afresh. */
const hueAngle = (c: RGB): number => {
  const [, a, b] = lab(c);
  return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
};

function hex(theme: Record<string, string>, token: string, label: string): RGB {
  const raw = theme[token];
  if (raw === undefined) throw new Error(`${label}: token ${token} missing from globals.css`);
  const rgb = parseHex(raw);
  if (!rgb) throw new Error(`${label}: token ${token} is not a hex value (${raw})`);
  return rgb;
}

/** Text on an accent surface, WCAG AA for normal-size text. */
const INK_FLOOR = 4.5;
/** An accent panel must have a body of its own against the ground it sits
 *  on. Deliberately well under WCAG 1.4.11's 3:1 — a full-bleed coloured
 *  panel with a hairline is not a 3px-wide UI component, and the reference's
 *  own marigold is 1.63:1 on paper. This floor catches "the panel and the
 *  page are now the same value", nothing subtler. */
const BODY_FLOOR = 1.5;
/** It has to still be a COLOUR. Below this it is a grey with a hint. */
const CHROMA_FLOOR = 20;
/** Separation from the ground in the a*b* plane ONLY. The real guard. */
const CHROMATIC_DE_FLOOR = 20;
/** A wash is SUPPOSED to be almost the canvas, so it is exempt from the
 *  body and chroma floors and held to a weaker chromatic separation: it is
 *  allowed to have no value step, but not to become the canvas. */
const WASH_CHROMATIC_DE_FLOOR = 6;
/** Light-to-dark hue drift. The dark cast is a re-lightening of the light
 *  cast, so a member that wandered off its hue was not derived. */
const HUE_DRIFT_CEILING = 12;
/** Minimum separation between any cast hue and the ACTION blue, in the
 *  a*b* plane. See the describe block at the bottom for how 38 was chosen. */
const ACTION_SEPARATION_FLOOR = 38;

/** The grounds an accent surface actually lands on: the page canvas and a
 *  card. Both are checked, because a panel that works on one and vanishes
 *  on the other is still broken. */
const GROUNDS = ["--background", "--surface"] as const;

/** The solid cast: every --accent-NAME that is not the wash and not an ink
 *  companion. */
const CAST = [
  "marigold",
  "coral",
  "saffron",
  "vermillion",
  "sky",
  "midnight",
  "mocha",
] as const;

/**
 * Every --accent-NAME token actually DEFINED in a theme block, discovered
 * rather than listed.
 *
 * The list above is hand-written, which is fine for the per-hue cases —
 * they need to know which token carries an ink companion and which is the
 * wash. It is NOT fine for the action-blue rule at the bottom of this file:
 * a hardcoded list can only guard hues someone remembered to add to it, so
 * the one hue most likely to break the rule (a new one, added later, by
 * someone who did not read this file) is exactly the one it would miss.
 * Verified the hard way — re-adding --accent-signal to globals.css left the
 * separation floor silent, because "signal" was no longer in the array.
 *
 * Excludes the -ink companions (they are deliberately black or white) and
 * shadcn's own `--accent`, which is its hover SURFACE and unrelated to this
 * cast.
 *
 * ⚠️ ALSO EXCLUDES `--accent-fill*` (2026-08-26). Those three are the primary
 * BUTTON's fill/label/border pair — the action colour itself, written out —
 * and this file's whole subject is the decorative cast that must never be
 * MISTAKEN for the action colour. Discovering them here made the rule
 * self-contradictory: the "no cast hue reads as the action blue" case would
 * measure the action blue against itself and demand it be 38 degrees away
 * from its own hue. They are named `--accent-fill` rather than something else
 * because ~55 components already spend them under that name; the prefix
 * collision is a naming accident, not a member of the cast.
 */
const CAST_PREFIX_EXCEPTIONS = ["--accent-fill", "--accent-fill-label", "--accent-fill-border"];

function discoverCast(theme: Record<string, string>): string[] {
  return Object.keys(theme)
    .filter(
      (k) =>
        k.startsWith("--accent-") &&
        !k.endsWith("-ink") &&
        !CAST_PREFIX_EXCEPTIONS.includes(k),
    )
    .sort();
}

const THEMES = [
  ["Day", DAY],
  ["Night", NIGHT],
] as const;

describe("the accent cast is legible on the surface it sits on, in both themes", () => {
  for (const [themeName, theme] of THEMES) {
    for (const name of CAST) {
      const token = `--accent-${name}`;
      const inkToken = `${token}-ink`;

      it(`${themeName} ${token} carries ink at ${INK_FLOOR}:1`, () => {
        const fill = hex(theme, token, `${themeName} ${token}`);
        const ink = hex(theme, inkToken, `${themeName} ${inkToken}`);
        expect(contrast(ink, fill)).toBeGreaterThanOrEqual(INK_FLOOR);
      });

      it(`${themeName} ${token} has a body on every ground (>= ${BODY_FLOOR}:1)`, () => {
        const fill = hex(theme, token, `${themeName} ${token}`);
        for (const ground of GROUNDS) {
          const bg = hex(theme, ground, `${themeName} ${ground}`);
          expect(contrast(fill, bg), `${themeName} ${token} on ${ground}`)
            .toBeGreaterThanOrEqual(BODY_FLOOR);
        }
      });

      it(`${themeName} ${token} is still a colour (C* >= ${CHROMA_FLOOR})`, () => {
        expect(chroma(hex(theme, token, `${themeName} ${token}`)))
          .toBeGreaterThanOrEqual(CHROMA_FLOOR);
      });

      it(`${themeName} ${token} separates from every ground in HUE alone (>= ${CHROMATIC_DE_FLOOR})`, () => {
        const fill = hex(theme, token, `${themeName} ${token}`);
        for (const ground of GROUNDS) {
          const bg = hex(theme, ground, `${themeName} ${ground}`);
          expect(chromaticDeltaE(fill, bg), `${themeName} ${token} vs ${ground}`)
            .toBeGreaterThanOrEqual(CHROMATIC_DE_FLOOR);
        }
      });
    }

    /* The wash has no ink token by design — it carries ordinary body text. */
    it(`${themeName} --accent-sky-tint carries --foreground at ${INK_FLOOR}:1`, () => {
      const wash = hex(theme, "--accent-sky-tint", `${themeName} wash`);
      const ink = hex(theme, "--foreground", `${themeName} --foreground`);
      expect(contrast(ink, wash)).toBeGreaterThanOrEqual(INK_FLOOR);
    });

    it(`${themeName} --accent-sky-tint stays distinct from every ground (>= ${WASH_CHROMATIC_DE_FLOOR})`, () => {
      const wash = hex(theme, "--accent-sky-tint", `${themeName} wash`);
      for (const ground of GROUNDS) {
        const bg = hex(theme, ground, `${themeName} ${ground}`);
        expect(chromaticDeltaE(wash, bg), `${themeName} wash vs ${ground}`)
          .toBeGreaterThanOrEqual(WASH_CHROMATIC_DE_FLOOR);
      }
    });
  }

  /* The dark cast was derived from the light one by holding the hue angle
     and re-targeting lightness. This is what says so, and it is what turns
     red if someone "fixes" a dark value by eye into a different colour. */
  for (const name of [...CAST, "sky-tint"]) {
    it(`--accent-${name} keeps its hue across the theme flip (<= ${HUE_DRIFT_CEILING} deg)`, () => {
      const token = `--accent-${name}`;
      const day = hueAngle(hex(DAY, token, `Day ${token}`));
      const night = hueAngle(hex(NIGHT, token, `Night ${token}`));
      const drift = Math.abs(day - night);
      expect(Math.min(drift, 360 - drift)).toBeLessThanOrEqual(HUE_DRIFT_CEILING);
    });
  }
});

/**
 * The cast is for SURFACES. Blue is still the only ACTION accent
 * (NOTION-LAYER.md conflict 2), and that rule is the one the whole system
 * rests on: a user learns "blue means click here" in the first minute and
 * then trusts it everywhere.
 *
 * Equality is the trivial half of this and is checked first. The half that
 * actually bites is a hue that is not the action blue but reads as it. The
 * reference's own --accent-signal #097fe8 was exactly that — rendered as a
 * panel it looked like a giant primary button — and it was originally kept
 * with a comment telling authors to avoid it near an action. That is not a
 * safeguard. This project has already shipped the "colour meant the wrong
 * thing" defect once (gauntlet round 8: primary actions wearing --secondary
 * while toggles wore blue), which is what a documented-but-unenforced rule
 * buys you.
 *
 * So signal was removed and this floor put in its place. Measured with the
 * LIGHTNESS TERM REMOVED, because "does this read as the action colour" is
 * a question about hue, not about how light the panel is — a pale blue and
 * a deep blue still both say "blue" (that is the whole reason the ink token
 * for dark sky is black and nobody notices).
 *
 * Distance from --color-primary #0a66ed, both themes:
 *
 *     signal (REMOVED)   light 22.2   dark 31.8
 *     midnight           light 44.7   dark 42.9   <- nearest survivor
 *     sky                light 47.4   dark 44.9
 *     sky-tint           light 74.1   dark 72.7
 *     mocha and warmer   light 98.1+  dark 116.3+
 *
 * 38 sits in the gap: above signal's worst case (31.8) by 6.2, below the
 * nearest survivor (42.9) by 4.9. It is deliberately nearer the survivors,
 * because the risk this guards is a hue added LATER, not the seven already
 * measured — and sky and midnight are fixed values that will not drift into
 * it on their own.
 */
describe("the accent cast never becomes, or impersonates, the action colour", () => {
  for (const [themeName, theme] of THEMES) {
    it(`${themeName} the discovered cast is exactly the cast this file guards`, () => {
      expect(discoverCast(theme)).toEqual(
        [...CAST, "sky-tint"].map((n) => `--accent-${n}`).sort()
      );
    });

    it(`${themeName} no accent-cast hue equals --color-primary`, () => {
      const primary = theme["--color-primary"];
      for (const token of discoverCast(theme)) {
        expect(theme[token], `${themeName} ${token}`).not.toBe(primary);
      }
    });

    it(`${themeName} no accent-cast hue reads as the action blue (>= ${ACTION_SEPARATION_FLOOR} in hue alone)`, () => {
      const action = hex(theme, "--color-primary", `${themeName} --color-primary`);
      const cast = discoverCast(theme);
      expect(cast.length, `${themeName}: discovered no accent tokens at all`).toBeGreaterThan(0);
      for (const token of cast) {
        const fill = hex(theme, token, `${themeName} ${token}`);
        expect(
          chromaticDeltaE(fill, action),
          `${themeName} ${token} vs the action blue`
        ).toBeGreaterThanOrEqual(ACTION_SEPARATION_FLOOR);
      }
    });
  }

  /* The specific hue this rule exists to keep out. If a later pass re-adds
     it from the reference, the case above fails — this one says why. */
  it("does not define --accent-signal at all", () => {
    for (const [themeName, theme] of THEMES) {
      expect(theme["--accent-signal"], `${themeName} --accent-signal`).toBeUndefined();
    }
  });
});

/**
 * The light ladder warmed toward paper and MUST NOT restructure while doing
 * it (NOTION-LAYER.md conflict 3). Three things are asserted, all of which
 * a temperature change could plausibly break:
 *   - white is still the TOP rung, with the canvas below it;
 *   - the canvas is not pure white;
 *   - each rung is warm (R >= B), which is what "paper rather than grey"
 *     means numerically. The old cool ladder had B > R at every rung and
 *     would fail this.
 */
describe("the light ladder reads as paper, and keeps its shape", () => {
  const RUNGS = ["--background", "--surface", "--surface-secondary"] as const;

  it("climbs: canvas < card < white, with white on top", () => {
    const ls = RUNGS.map((r) => luminance(hex(DAY, r, `Day ${r}`)));
    expect(ls[0]).toBeLessThan(ls[1]);
    expect(ls[1]).toBeLessThan(ls[2]);
    expect(DAY["--surface-secondary"]).toBe("#ffffff");
  });

  it("does not put pure white on the page background", () => {
    expect(DAY["--background"]).not.toBe("#ffffff");
  });

  for (const rung of RUNGS) {
    it(`${rung} is warm, not cool (red channel >= blue channel)`, () => {
      const [r, , b] = hex(DAY, rung, `Day ${rung}`);
      expect(r).toBeGreaterThanOrEqual(b);
    });
  }

  /* Warm paper under cool blue-grey type is the pairing that reads dirty.
     These three tiers were re-cast warm along with the ground. */
  for (const t of ["--text-body", "--glass-text-muted", "--glass-text-dim"]) {
    it(`${t} is warm too, so it does not fight the paper`, () => {
      const [r, , b] = hex(DAY, t, `Day ${t}`);
      expect(r).toBeGreaterThanOrEqual(b);
    });
  }
});

/**
 * The dark substrate stays Linear's near-black and is NOT warmed toward
 * paper (NOTION-LAYER.md conflict 4: a warm dark canvas reads muddy and the
 * reference gives no support for it).
 */
describe("the dark substrate stays near-black and cool", () => {
  it("keeps Linear's canvas", () => {
    expect(NIGHT["--background"]).toBe("#08090a");
  });

  for (const rung of ["--background", "--surface", "--surface-secondary"] as const) {
    it(`${rung} was not warmed toward paper`, () => {
      const [r, , b] = hex(NIGHT, rung, `Night ${rung}`);
      expect(r).toBeLessThanOrEqual(b);
    });
  }
});
