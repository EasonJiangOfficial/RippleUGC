/**
 * V2.1 ACCENT TOKENS × ORG COLOURS — the guard for the "everything is still
 * trying to be blue" bug.
 *
 * Owner report: "there's a bug in the v2 redesign where if you go onto a
 * community everything is still trying to be blue when it should be the
 * community or brand's set colors." Reproduced on the community whose
 * `User.brandColors.primary` is #FDF0D5: the page GROUND went warm (this
 * module already reached `--background`) but the title word and the active
 * 30D/90D toggle stayed Klein, because the V2 redesign rebound those surfaces
 * onto `--link` / `--accent-fill` / `--focus` and `lib/brand-theme.ts` only
 * overrode `--color-primary`.
 *
 * ── WHY THIS FILE PARSES app/globals.css ──────────────────────────────────
 * Same reason __tests__/design/palette-contrast.test.ts does, and the same
 * technique (comments stripped first, block parsed by marker, ratios
 * RECOMPUTED): the shipped palette is the source of truth, so the DEFAULT
 * grounds and the DEFAULT accent pigment this module derives against are read
 * out of the CSS and compared with the module's own constants. Change
 * `--background` or `--accent-fill` in globals.css without updating
 * lib/brand-theme.ts and this file goes red instead of silently deriving org
 * colours against a ground that no longer exists.
 *
 * That companion file guards the DEFAULT palette and must not be weakened;
 * this one guards what happens when an ORG overrides it. The floors are the
 * same numbers on purpose (4.5 for anything carrying text, 3.0 for a
 * graphic-only edge) — an org theme may not be held to a lower bar than the
 * palette it replaces.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildBrandThemeCss,
  readableOnGround,
  accentFillLabel,
  contrastRatio,
  DEFAULT_DAY_GROUND,
  DEFAULT_NIGHT_GROUND,
  DEFAULT_ACCENT_PIGMENT,
} from "@/lib/brand-theme";

const ROOT = join(__dirname, "..", "..");
const CSS = readFileSync(join(ROOT, "app", "globals.css"), "utf8");

/* Comments are stripped before ANY matching — a comment has outranked real
   code four times in this repo, and globals.css quotes rejected colours in its
   prose. */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

function cssBlock(startMarker: string): Record<string, string> {
  const i = CSS.indexOf(startMarker);
  if (i < 0) throw new Error(`globals.css: cannot find block ${startMarker}`);
  const body = stripComments(CSS.slice(i, CSS.indexOf("\n  }", i)));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const CSS_DAY = cssBlock("  :root,\n  .light {");
const CSS_NIGHT = cssBlock("  .dark {");

/* ── reading the GENERATED css ───────────────────────────────────────────
   The generated theme emits `:root, .light { … }` then `.dark { … }`. Both are
   injected UNLAYERED and `:root` matches the same <html> element that carries
   the `dark` class, so source order is the only tiebreak — which is why the
   night block must be the LAST one and why this parser reads the LAST match
   for the night scheme. */
function generatedBlock(css: string, selector: string): Record<string, string> {
  const marker = `${selector} {`;
  const i = css.lastIndexOf(marker);
  if (i < 0) throw new Error(`generated css: no \`${selector}\` block`);
  const body = css.slice(i + marker.length, css.indexOf("}", i));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const day = (css: string) => generatedBlock(css, ":root, .light");
const night = (css: string) => generatedBlock(css, ".dark");

/** The six tokens the V2 redesign rebound accents onto. */
const ACCENT_TOKENS = [
  "--link",
  "--focus",
  "--sel",
  "--accent-fill",
  "--accent-fill-label",
  "--accent-fill-border",
] as const;

const norm = (v: string | undefined) => (v ?? "").trim().toLowerCase();

/* A deliberately awkward spread of org colours. Near-white and near-black are
   the two cases a naive "just assign the primary" implementation ships broken;
   the saturated mid-tones are the cases a naive white-label assumption ships
   broken. */
const ORG_COLOURS: ReadonlyArray<readonly [string, string]> = [
  ["near-white cream (the reported org)", "#FDF0D5"],
  ["pure white", "#FFFFFF"],
  ["pale mint", "#E8FBF0"],
  ["near-black", "#111111"],
  ["pure black", "#000000"],
  ["saturated mid-tone magenta", "#E1306C"],
  ["saturated mid-tone violet", "#8866BB"],
  ["saturated mid-tone teal", "#0EA5B7"],
  ["vivid green", "#00FF00"],
  ["vivid yellow", "#FFFF00"],
  ["Klein itself", "#002FA7"],
  ["mid grey", "#808080"],
];

describe("accent tokens — the module derives against the SHIPPED palette", () => {
  it("its default grounds and pigment are the ones globals.css actually ships", () => {
    expect(norm(CSS_DAY["--background"])).toBe(norm(DEFAULT_DAY_GROUND));
    expect(norm(CSS_NIGHT["--background"])).toBe(norm(DEFAULT_NIGHT_GROUND));
    expect(norm(CSS_DAY["--accent-fill"])).toBe(norm(DEFAULT_ACCENT_PIGMENT));
  });

  it("globals.css really does declare all six accent tokens in both schemes", () => {
    // If the redesign renames a token this file must fail loudly rather than
    // guard a set that no longer exists.
    for (const token of ACCENT_TOKENS) {
      expect(CSS_DAY[token], `Day ${token} missing from globals.css`).toBeDefined();
      expect(CSS_NIGHT[token], `Night ${token} missing from globals.css`).toBeDefined();
    }
  });
});

describe("(a) a custom org colour actually REACHES the V2 accent tokens", () => {
  for (const [label, primary] of ORG_COLOURS) {
    it(`${label} ${primary}: every accent token is overridden in both schemes`, () => {
      const css = buildBrandThemeCss({ primary })!;
      expect(css).toBeTruthy();
      for (const scheme of [day(css), night(css)]) {
        for (const token of ACCENT_TOKENS) {
          expect(scheme[token], `${token} not emitted`).toBeDefined();
        }
      }
    });
  }

  it("the reported org's cream is NOT left as Klein blue anywhere accents are bound", () => {
    // The bug, stated as a test: with a custom primary, no accent token may
    // still be carrying the app's default Klein pigment.
    const css = buildBrandThemeCss({
      primary: "#FDF0D5",
      background: "#231b16",
    })!;
    for (const scheme of [day(css), night(css)]) {
      for (const token of ACCENT_TOKENS) {
        expect(
          scheme[token].toLowerCase(),
          `${token} is still the default Klein — this IS the reported bug`,
        ).not.toContain("002fa7");
        expect(scheme[token].toLowerCase()).not.toContain("7c96ff");
        expect(scheme[token].toLowerCase()).not.toContain("0, 47, 167");
      }
    }
  });

  it("on its own dark ground the org's cream survives BYTE-IDENTICAL", () => {
    // #FDF0D5 on #231b16 is 15.0:1 — legible, so the derivation must not
    // "improve" it. This is what the owner expects to see on that page.
    const css = buildBrandThemeCss({
      primary: "#FDF0D5",
      background: "#231b16",
    })!;
    for (const scheme of [day(css), night(css)]) {
      expect(norm(scheme["--link"])).toBe("#fdf0d5");
      expect(norm(scheme["--focus"])).toBe("#fdf0d5");
      expect(norm(scheme["--accent-fill"])).toBe("#fdf0d5");
    }
  });

  it("the fill always keeps the org's EXACT pigment — a cream org gets a cream button", () => {
    for (const [, primary] of ORG_COLOURS) {
      const css = buildBrandThemeCss({ primary })!;
      expect(norm(day(css)["--accent-fill"])).toBe(norm(primary));
      expect(norm(night(css)["--accent-fill"])).toBe(norm(primary));
    }
  });
});

describe("(b) the derived tokens hold their contrast floors", () => {
  const GROUNDS: ReadonlyArray<readonly [string, string | null, string, string]> = [
    ["default palette", null, DEFAULT_DAY_GROUND, DEFAULT_NIGHT_GROUND],
    ["custom dark ground", "#231b16", "#231b16", "#231b16"],
    ["custom light ground", "#fdfbf7", "#fdfbf7", "#fdfbf7"],
    /* The nastiest ground there is: luminance ≈0.179 is the minimax point
       where NEITHER black nor white clears more than 4.58:1. */
    ["custom mid ground", "#767676", "#767676", "#767676"],
  ];

  for (const [groundLabel, background, dayGround, nightGround] of GROUNDS) {
    for (const [label, primary] of ORG_COLOURS) {
      it(`${groundLabel} · ${label} ${primary}: --link clears 4.5:1 in both schemes`, () => {
        const css = buildBrandThemeCss(
          background ? { primary, background } : { primary },
        )!;
        for (const [scheme, ground] of [
          [day(css), dayGround],
          [night(css), nightGround],
        ] as const) {
          const ratio = contrastRatio(scheme["--link"], ground);
          expect(
            ratio,
            `--link ${scheme["--link"]} on ${ground} = ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(4.5);
          // --focus tracks --link exactly, as globals.css does.
          expect(norm(scheme["--focus"])).toBe(norm(scheme["--link"]));
        }
      });

      it(`${groundLabel} · ${label} ${primary}: the fill's LABEL clears 4.5:1 on the fill`, () => {
        const css = buildBrandThemeCss(
          background ? { primary, background } : { primary },
        )!;
        for (const scheme of [day(css), night(css)]) {
          const fill = scheme["--accent-fill"];
          const ratio = contrastRatio(scheme["--accent-fill-label"], fill);
          expect(
            ratio,
            `label ${scheme["--accent-fill-label"]} on fill ${fill} = ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      });

      it(`${groundLabel} · ${label} ${primary}: the button's EDGE clears 3:1 on the ground`, () => {
        const css = buildBrandThemeCss(
          background ? { primary, background } : { primary },
        )!;
        for (const [scheme, ground] of [
          [day(css), dayGround],
          [night(css), nightGround],
        ] as const) {
          const fill = scheme["--accent-fill"];
          const border = scheme["--accent-fill-border"];
          // Either the fill itself defines the shape, or a border must.
          const shape =
            border === "transparent"
              ? contrastRatio(fill, ground)
              : Math.max(contrastRatio(border, ground), contrastRatio(fill, ground));
          expect(
            shape,
            `fill ${fill} + border ${border} on ${ground} = ${shape.toFixed(2)}:1 — the button has no visible shape`,
          ).toBeGreaterThanOrEqual(3);
          // `transparent` is only allowed when the FILL alone is visible.
          if (border === "transparent") {
            expect(contrastRatio(fill, ground)).toBeGreaterThanOrEqual(3);
          }
        }
      });
    }
  }

  it("a white label is NOT assumed: a saturated mid-tone gets the measured answer", () => {
    // #E1306C: white is only 4.34:1 on it, so the 0.6-luminance house rule
    // alone would ship a sub-AA label here. This pins the escalation.
    expect(contrastRatio("#ffffff", "#E1306C")).toBeLessThan(4.5);
    expect(accentFillLabel("#E1306C")).toBe("#000000");
    // …while the house rule is still preferred whenever it measures fine.
    expect(accentFillLabel("#FDF0D5")).toBe("#1a1a1a");
    expect(accentFillLabel("#002FA7")).toBe("#ffffff");
  });

  it("accentFillLabel clears AA for a dense sweep of fills, not just the listed ones", () => {
    let worst = { fill: "", ratio: Infinity };
    for (let r = 0; r < 256; r += 15) {
      for (let g = 0; g < 256; g += 15) {
        for (let b = 0; b < 256; b += 15) {
          const fill = `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
          const ratio = contrastRatio(accentFillLabel(fill), fill);
          if (ratio < worst.ratio) worst = { fill, ratio };
        }
      }
    }
    expect(
      worst.ratio,
      `worst fill ${worst.fill} labels at ${worst.ratio.toFixed(3)}:1`,
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("NIGHT still lifts: a dark org pigment is lightened, never left in the dark", () => {
    // globals.css lifts Klein #002FA7 -> #7C96FF at night. The derivation is
    // ground-driven, so the same lift must fall out for an org's dark pigment.
    const lifted = readableOnGround("#002FA7", DEFAULT_NIGHT_GROUND);
    expect(norm(lifted)).not.toBe("#002fa7");
    expect(contrastRatio(lifted, DEFAULT_NIGHT_GROUND)).toBeGreaterThanOrEqual(4.5);
    // Lifted, i.e. LIGHTER than the pigment — not darkened into the ground.
    expect(contrastRatio(lifted, "#000000")).toBeGreaterThan(
      contrastRatio("#002FA7", "#000000"),
    );
    // …and Day leaves that same pigment alone, because it already reads there.
    expect(norm(readableOnGround("#002FA7", DEFAULT_DAY_GROUND))).toBe("#002fa7");
  });

  it("the derivation holds HUE — the org still recognises its own colour", () => {
    // Cream #FDF0D5 is hue ≈40 degrees. Made legible on bone paper it must stay
    // a warm gold, not drift blue and not go grey.
    const derived = readableOnGround("#FDF0D5", DEFAULT_DAY_GROUND);
    const rgb = /^#(..)(..)(..)$/.exec(derived)!.slice(1).map((h) => parseInt(h, 16));
    expect(rgb[0], `${derived} lost its warmth`).toBeGreaterThan(rgb[2]);
    expect(rgb[1]).toBeGreaterThan(rgb[2]);
    expect(contrastRatio(derived, DEFAULT_DAY_GROUND)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("(c) an org with NO custom colour is byte-identical to today", () => {
  it("emits no CSS at all, so the shipped globals.css palette renders", () => {
    expect(buildBrandThemeCss({})).toBe(null);
    expect(buildBrandThemeCss({ primary: "garbage" })).toBe(null);
    expect(buildBrandThemeCss({ background: null })).toBe(null);
    expect(buildBrandThemeCss({ secondary: "#00ff00" })).toBe(null);
    expect(buildBrandThemeCss({ primary: undefined, background: undefined })).toBe(null);
  });

  it("so the default accents stay Klein #002FA7 day / #7C96FF night", () => {
    // Recomputed from globals.css, not restated here: if the untheme path ever
    // starts emitting something, the assertion above fails first; this pins
    // that the values it falls through to are still the Klein pair.
    expect(norm(CSS_DAY["--link"])).toBe("#002fa7");
    expect(norm(CSS_DAY["--focus"])).toBe("#002fa7");
    expect(norm(CSS_NIGHT["--link"])).toBe("#7c96ff");
    expect(norm(CSS_NIGHT["--focus"])).toBe("#7c96ff");
    expect(norm(CSS_DAY["--accent-fill"])).toBe("#002fa7");
    expect(norm(CSS_NIGHT["--accent-fill"])).toBe("#002fa7");
  });

  it("a BACKGROUND-only theme still fixes its accents (Klein is 1.86:1 on near-black)", () => {
    // Not a default: the org DID customise. Leaving globals.css's Klein --link
    // on a custom near-black ground is the same unreadable failure.
    expect(contrastRatio("#002FA7", "#0e0b08")).toBeLessThan(4.5);
    const css = buildBrandThemeCss({ background: "#0e0b08" })!;
    for (const scheme of [day(css), night(css)]) {
      expect(contrastRatio(scheme["--link"], "#0e0b08")).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("(d) brand and community get IDENTICAL treatment", () => {
  it("the derivation is workspace-agnostic — same colours in, same CSS out", () => {
    const colors = { primary: "#FDF0D5", background: "#231b16" };
    expect(buildBrandThemeCss(colors)).toBe(buildBrandThemeCss({ ...colors }));
  });

  it("lib/brand-theme.ts contains no brand/community branch at all", () => {
    /* LINE comments are stripped too (`//` not preceded by `:`, so URLs
       survive) — this module's prose legitimately says "brand/community", and
       a comment must never be able to fail OR to satisfy a source guard. */
    const stripAllComments = (s: string) =>
      stripComments(s).replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    const module = stripAllComments(
      readFileSync(join(ROOT, "lib", "brand-theme.ts"), "utf8"),
    );
    expect(module).not.toMatch(/\bcommunity\b/i);
    expect(module).not.toMatch(/workspace/i);
    // The stripper must actually be doing something, or this guard is vacuous.
    expect(stripAllComments("const a = 1; // community workspace")).not.toMatch(
      /community/i,
    );
    expect(stripAllComments('const u = "https://x.dev";')).toContain("https://x.dev");
  });

  it("both portals mount the SAME injector over that one module", () => {
    const brandLayout = readFileSync(join(ROOT, "app", "brand", "layout.tsx"), "utf8");
    const communityLayout = readFileSync(join(ROOT, "app", "community", "layout.tsx"), "utf8");
    expect(brandLayout).toContain('<BrandThemeInjector workspace="brand" />');
    expect(communityLayout).toContain('<BrandThemeInjector workspace="community" />');
    // …and the injector's only theming path is the shared pure module.
    const injector = readFileSync(
      join(ROOT, "components", "brand", "BrandThemeInjector.tsx"),
      "utf8",
    );
    expect(injector).toContain("BrandThemeStyle");
    const style = readFileSync(
      join(ROOT, "components", "brand", "BrandThemeStyle.tsx"),
      "utf8",
    );
    expect(style).toContain("buildBrandThemeCss");
  });
});

describe("the generated CSS is well-formed and correctly ordered", () => {
  it("the .dark block is emitted AFTER the :root block, or night loses to day", () => {
    const css = buildBrandThemeCss({ primary: "#FDF0D5" })!;
    expect(css.lastIndexOf(".dark {")).toBeGreaterThan(css.lastIndexOf(":root, .light {"));
  });

  it("both blocks carry the FULL token set — a partial .dark block would leak day values", () => {
    const css = buildBrandThemeCss({ primary: "#FDF0D5" })!;
    expect(Object.keys(day(css)).sort()).toEqual([...ACCENT_TOKENS].sort());
    expect(Object.keys(night(css)).sort()).toEqual([...ACCENT_TOKENS].sort());
  });

  it("--sel is a tint of the derived link, alpha keyed off the ground", () => {
    const css = buildBrandThemeCss({ primary: "#002FA7" })!;
    // Day ground is light -> 0.08, exactly what globals.css ships; Night is
    // dark -> 0.14. The rule reproduces the default by derivation.
    expect(day(css)["--sel"]).toBe("rgba(0, 47, 167, 0.08)");
    expect(day(css)["--sel"]).toBe(norm(CSS_DAY["--sel"]).replace(/\s+/g, " "));
    expect(night(css)["--sel"]).toMatch(/, 0\.14\)$/);
  });

  it("never emits NaN, undefined or an unparseable colour", () => {
    for (const [, primary] of ORG_COLOURS) {
      for (const background of [null, "#231b16", "#fdfbf7"]) {
        const css = buildBrandThemeCss({ primary, background })!;
        expect(css).not.toMatch(/NaN|undefined|null/);
        for (const scheme of [day(css), night(css)]) {
          for (const token of ACCENT_TOKENS) {
            expect(
              scheme[token],
              `${token} = ${scheme[token]} is not a colour`,
            ).toMatch(/^(#[0-9a-f]{6}|rgba\(\d+, \d+, \d+, [\d.]+\)|transparent)$/i);
          }
        }
      }
    }
  });
});
