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
  readableOnSurfaces,
  resolveSurfaces,
  accentFillLabel,
  contrastRatio,
  DEFAULT_DAY_GROUND,
  DEFAULT_NIGHT_GROUND,
  DEFAULT_ACCENT_PIGMENT,
  DEFAULT_DAY_SURFACES,
  DEFAULT_NIGHT_SURFACES,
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
/**
 * `backgroundCss`'s own surface overrides, for ONE theme.
 *
 * These used to be a single `:root, .light, .dark` block on the raw stored
 * colour; production split them per theme (`:root` / `:root.dark, .dark`)
 * because one block for both schemes made the theme toggle inert. So this
 * reads the FIRST match — the background block — where `day`/`night` above
 * read the LAST, which is the accent block.
 */
function firstBlock(css: string, selector: string): Record<string, string> {
  const marker = `${selector} {`;
  const i = css.indexOf(marker);
  if (i < 0) throw new Error(`generated css: no \`${selector}\` block`);
  const body = css.slice(i + marker.length, css.indexOf("}", i));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const dayGroundBlock = (css: string) => firstBlock(css, ":root");
const nightGroundBlock = (css: string) => firstBlock(css, ":root.dark, .dark");

/* ── compositing, so a TRANSLUCENT surface is measured as it RENDERS ────────
   `--surface: rgba(255,255,255,0.07)` is not a colour a link lands on; the
   colour it lands on is that white composited over the org's ground. */
type RGB = [number, number, number];
const parseHexRgb = (hex: string): RGB | null => {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  return m ? ([1, 2, 3].map((i) => parseInt(m[i], 16)) as RGB) : null;
};
function compositeOver(value: string, ground: string): string {
  const hex = parseHexRgb(value);
  if (hex) return value;
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(
    value.trim(),
  );
  if (!m) throw new Error(`not a colour: ${value}`);
  const bg = parseHexRgb(ground);
  if (!bg) throw new Error(`ground is not an opaque hex: ${ground}`);
  const a = m[4] === undefined ? 1 : parseFloat(m[4]);
  return `#${[1, 2, 3]
    .map((i) => Math.round(parseInt(m[i], 10) * a + bg[i - 1] * (1 - a))
      .toString(16)
      .padStart(2, "0"))
    .join("")}`;
}
/** WCAG relative luminance — used ONLY for the satisfiability predicate. */
function relLuminance(hex: string): number {
  const rgb = parseHexRgb(hex) as RGB;
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/**
 * Is there ANY colour that clears `floor` against every one of `surfaces`?
 *
 * Derived here from first principles rather than taken from the module, so
 * this cannot agree with a bug in it. A colour clearing the floor everywhere
 * must be darker than all of them or lighter than all of them, so:
 *   a dark answer exists  iff min(luminance) >= floor*0.05 - 0.05
 *   a light answer exists iff max(luminance) <= 1.05/floor - 0.05
 * Mid-luminance grounds satisfy NEITHER — that is a fact about the ground,
 * not a licence for the derivation to stop trying (see the floors asserted
 * for the unsatisfiable case below).
 */
function aaAchievableOnAll(surfaces: readonly string[], floor: number): boolean {
  const lums = surfaces.map(relLuminance);
  return (
    Math.min(...lums) >= floor * 0.05 - 0.05 ||
    Math.max(...lums) <= 1.05 / floor - 0.05
  );
}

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

  /* A link does not only sit on the ground, so the module carries the WHOLE
     surface list per scheme. Every entry is re-read from globals.css here:
     change --surface or --elevated there and this fails instead of deriving
     against a plate that no longer renders. */
  it("every surface in its default lists is the one globals.css declares", () => {
    for (const [themeName, shipped, expected] of [
      ["Day", CSS_DAY, DEFAULT_DAY_SURFACES],
      ["Night", CSS_NIGHT, DEFAULT_NIGHT_SURFACES],
    ] as const) {
      for (const [token, value] of Object.entries(expected)) {
        expect(
          norm(shipped[token]),
          `${themeName} ${token} in globals.css is ${shipped[token]}, module says ${value}`,
        ).toBe(norm(value));
      }
    }
    // Night adds the modal plate; Day's --elevated is dormant, because all
    // three consumers write `dark:bg-[var(--elevated)]`. Pin that asymmetry.
    expect(Object.keys(DEFAULT_DAY_SURFACES)).not.toContain("--elevated");
    expect(Object.keys(DEFAULT_NIGHT_SURFACES)).toContain("--elevated");
    /* Day's --elevated is the TOP RUNG (#ffffff), not Day's ink. It used to
       be the ink under V2's palette, which is what made it unlistable here;
       under production's ladder it is listable and simply redundant, because
       --glass-bg already contributes that exact colour. Pinning it as the
       top rung is what keeps it out of the list for a REASON that survives a
       palette change. */
    expect(norm(CSS_DAY["--elevated"])).toBe(norm(CSS_DAY["--surface-solid"]));
    expect(Object.values(DEFAULT_DAY_SURFACES)).toContain(
      norm(CSS_DAY["--elevated"]),
    );
  });

  it("resolveSurfaces returns exactly those defaults when no ground is set", () => {
    for (const background of [null, undefined, "garbage", "#fff"]) {
      expect(resolveSurfaces("day", background)).toEqual(
        Object.values(DEFAULT_DAY_SURFACES),
      );
      expect(resolveSurfaces("night", background)).toEqual(
        Object.values(DEFAULT_NIGHT_SURFACES),
      );
    }
  });

  it("globals.css keeps --surface-solid OPAQUE and on its own theme's ladder", () => {
    /* This asserted `--surface-solid === --surface` in both themes, which was
       V2's palette (Day #FFFFFF/#FFFFFF, Night #11121A/#11121A). Production's
       ladder is THREE rungs, and it does not put --surface-solid on the same
       one in both themes: Day it is the opaque top (#ffffff, one rung above
       --surface #fbfbfa), Night it is the card rung (#0f1011). So "opaque
       twin" is not a property of the palette that ships.

       What IS the property — and the one the original comment actually cared
       about, a foreign zinc plate next to a ground-tinted card — is that
       --surface-solid is OPAQUE and is one of its OWN theme's rungs. That is
       also the property `resolveSurfaces` depends on: a translucent value
       here means the derivation measures a colour that never renders. */
    for (const [themeName, block] of [
      ["Day", CSS_DAY],
      ["Night", CSS_NIGHT],
    ] as const) {
      const solid = norm(block["--surface-solid"]);
      expect(solid, `${themeName} --surface-solid is not an opaque hex`).toMatch(
        /^#[0-9a-f]{6}$/,
      );
      expect(
        [
          norm(block["--background"]),
          norm(block["--surface"]),
          norm(block["--surface-secondary"]),
        ],
        `${themeName} --surface-solid ${solid} is not a rung of its own ladder`,
      ).toContain(solid);
    }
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

  it("on its own dark ground the org's cream survives BYTE-IDENTICAL in Night", () => {
    /* #FDF0D5 on #231b16 is 15.0:1 — legible, so the derivation must not
       "improve" it. This is what the owner expects to see on that page.

       ⚠️ NIGHT ONLY, and that is production's design rather than a
       regression. This used to assert both schemes, because the old emitter
       painted the stored #231b16 in BOTH — the same single-block behaviour
       whose inert theme toggle production replaced. `ladderFor` clamps Day
       into [0.90, 0.945] lightness, so a Day canvas is ALWAYS light and a
       cream link on it is ~1.1:1. Night's band is [0.02, 0.14], which
       #231b16 already sits inside, so Night paints it untouched and the org
       keeps its exact cream there. */
    const css = buildBrandThemeCss({
      primary: "#FDF0D5",
      background: "#231b16",
    })!;
    const nightGround = resolveSurfaces("night", "#231b16")[0];
    expect(norm(nightGround)).toBe("#231b16");
    expect(contrastRatio("#FDF0D5", nightGround)).toBeGreaterThanOrEqual(4.5);
    for (const token of ["--link", "--focus", "--accent-fill"] as const) {
      expect(norm(night(css)[token])).toBe("#fdf0d5");
    }
    /* Day must NOT keep it: on the light canvas it would be illegible, and
       the fill keeps the exact pigment while the TEXT tokens darken. */
    const dayGround = resolveSurfaces("day", "#231b16")[0];
    expect(contrastRatio("#FDF0D5", dayGround)).toBeLessThan(4.5);
    expect(norm(day(css)["--link"])).not.toBe("#fdf0d5");
    expect(
      contrastRatio(day(css)["--link"], dayGround),
    ).toBeGreaterThanOrEqual(4.5);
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
  /* ⚠️ THE GROUND IS THE ONE THE APP PAINTS, NOT THE ONE THE ORG STORED.
     This table used to restate the stored hex as BOTH schemes' ground. That
     was true of the old emitter, which put one `:root, .light, .dark` block
     on the raw colour — the same emitter whose inert theme toggle production
     replaced with the per-theme, lightness-CLAMPED ladder in `ladderFor`.
     Under that ladder a stored #767676 is never painted: Day lands in the
     [0.90, 0.945] band and Night in [0.02, 0.14], so measuring --link
     against #767676 measures a surface that does not exist, and Day and
     Night no longer share a ground at all.

     `resolveSurfaces(scheme, bg)[0]` IS that painted canvas — the same
     value `backgroundCssFor` emits as --background, pinned by the (b2)
     guard below — so the floors below are now checked against what renders. */
  const GROUNDS = (
    [
      ["default palette", null],
      ["custom dark ground", "#231b16"],
      ["custom light ground", "#fdfbf7"],
      /* The nastiest ground there is: luminance ≈0.179 is the minimax point
         where NEITHER black nor white clears more than 4.58:1. */
      ["custom mid ground", "#767676"],
    ] as ReadonlyArray<readonly [string, string | null]>
  ).map(
    ([label, bg]) =>
      [
        label,
        bg,
        resolveSurfaces("day", bg)[0],
        resolveSurfaces("night", bg)[0],
      ] as const,
  );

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
    // Cream #FDF0D5 is hue ≈40 degrees. Made legible on the paper it must stay
    // a warm gold, not drift blue and not go grey.
    const derived = readableOnGround("#FDF0D5", DEFAULT_DAY_GROUND);
    const rgb = /^#(..)(..)(..)$/.exec(derived)!.slice(1).map((h) => parseInt(h, 16));
    expect(rgb[0], `${derived} lost its warmth`).toBeGreaterThan(rgb[2]);
    expect(rgb[1]).toBeGreaterThan(rgb[2]);
    expect(contrastRatio(derived, DEFAULT_DAY_GROUND)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("(b2) --link is legible on EVERY surface, not just the ground", () => {
  /* THE BUG THIS PINS: `--link` used to be walked until it cleared 4.5:1
     against `--background` ALONE. Links also render inside `.surface-card`
     (--surface), `.glass-panel` (--glass-bg), opaque plates
     (--surface-solid) and Night modals/popovers (--elevated), which are
     DIFFERENT colours. Shipped example: pigment #FDF0D5 on a custom ground
     #6F6F6F derived #FDF2DB — 4.52:1 on the ground but 3.92:1 on the card.
     Button labels were never exposed to this (they are measured against the
     fill); links were. */
  const GROUND_CASES: ReadonlyArray<string | null> = [
    null,
    "#231b16",
    "#fdfbf7",
    "#0e0b08",
    "#6F6F6F", // the reviewer's worked example
    "#767676", // luminance ≈0.179 — the global minimax ground
    "#101820",
    "#f6f1e7",
  ];

  /* The derivation is only worth anything if it measures the surfaces that
     actually RENDER. This re-reads them out of the generated CSS.

     ⚠️ REWRITTEN FOR PRODUCTION'S EMITTER. Every assertion below used to
     describe the one the V2 catch-up merge replaced: a single
     `:root, .light, .dark` block that painted the RAW stored colour and
     dressed it in translucent white plates. Production's `backgroundCssFor`
     paints a per-theme, lightness-CLAMPED, fully OPAQUE ladder instead, so
     the old claims are not weaker guarantees — they are claims about code
     that is gone. What is checked here is the same property under the
     emitter that ships: resolveSurfaces returns exactly what is painted. */
  it("resolveSurfaces is what backgroundCss actually paints — per theme", () => {
    for (const background of GROUND_CASES) {
      if (background === null) continue;
      const css = buildBrandThemeCss({ primary: "#FDF0D5", background })!;
      for (const [scheme, block] of [
        ["day", dayGroundBlock(css)],
        ["night", nightGroundBlock(css)],
      ] as const) {
        const emitted = [
          block["--background"],
          block["--surface"],
          block["--surface-solid"],
          block["--glass-bg"],
        ];
        /* OPAQUE, so nothing has to be composited to know what a link lands
           on. This is the property that replaced the alpha plates, and it is
           what makes the ladder's rung order meaningful. */
        for (const v of emitted) {
          expect(v, `${scheme} rung is not an opaque hex: ${v}`).toMatch(
            /^#[0-9a-f]{6}$/i,
          );
          expect(norm(v)).toBe(norm(compositeOver(v, background)));
        }
        expect(resolveSurfaces(scheme, background).slice(0, 4).map(norm)).toEqual(
          emitted.map(norm),
        );
      }

      /* The ladder ASCENDS: canvas < card < opaque top (by lightness away
         from the ground). A rung 2 darker than rung 1 is the defect that
         made one nested panel read raised and the next sunken. */
      const [dayCanvas, dayRung1, dayRung2] = resolveSurfaces("day", background);
      expect(relLuminance(dayRung1)).toBeGreaterThan(relLuminance(dayCanvas));
      expect(relLuminance(dayRung2)).toBeGreaterThan(relLuminance(dayRung1));

      /* Day and Night no longer share a ground. One block for both schemes
         is exactly what made a branded page byte-identical in either. */
      expect(norm(resolveSurfaces("day", background)[0])).not.toBe(
        norm(resolveSurfaces("night", background)[0]),
      );

      /* --elevated is NOT overridden, and that is correct now rather than the
         hazard the old single block made it. Night's plate is only ever read
         inside the `.dark` block, whose --foreground is #f4f4f5 — 16.33:1 on
         the shipped #161718. The old emitter had to override it because ONE
         block served both schemes, so a light org ground put #111111 ink on
         that same dark plate at 1.41:1. */
      expect(nightGroundBlock(css)["--elevated"]).toBeUndefined();
      expect(norm(resolveSurfaces("night", background)[4])).toBe(
        norm(CSS_NIGHT["--elevated"]),
      );
    }
  });

  for (const background of GROUND_CASES) {
    const groundLabel = background ?? "default palette";
    for (const [label, primary] of ORG_COLOURS) {
      it(`${groundLabel} · ${label} ${primary}: --link holds its floors on every surface`, () => {
        const css = buildBrandThemeCss(
          background ? { primary, background } : { primary },
        )!;
        for (const [scheme, block] of [
          ["day", day(css)],
          ["night", night(css)],
        ] as const) {
          const surfaces = resolveSurfaces(scheme, background);
          const link = block["--link"];
          const ratios = surfaces.map((s) => contrastRatio(link, s));
          const detail = surfaces
            .map((s, i) => `${s} ${ratios[i].toFixed(2)}:1`)
            .join(", ");

          // 1. The ground is never negotiable — this is the old guarantee.
          expect(
            ratios[0],
            `${scheme} --link ${link} on the ground: ${detail}`,
          ).toBeGreaterThanOrEqual(4.5);

          // 2. AA on EVERY surface whenever any colour could be. The
          //    predicate is recomputed from the surfaces, so this cannot
          //    quietly excuse a case it should have caught.
          if (aaAchievableOnAll(surfaces, 4.5)) {
            expect(
              Math.min(...ratios),
              `${scheme} --link ${link} is sub-AA on a surface: ${detail}`,
            ).toBeGreaterThanOrEqual(4.5);
          } else {
            // 3. A mid-luminance ground admits NO colour that is AA on both
            //    itself and its own card (see readableOnSurfaces). The floor
            //    that must still hold is the 3:1 non-text one, and the answer
            //    must be the max-min optimum available at that hue.
            expect(
              Math.min(...ratios),
              `${scheme} --link ${link} is below the 3:1 graphic floor: ${detail}`,
            ).toBeGreaterThanOrEqual(3);
            expect(readableOnSurfaces(primary, surfaces)).toBe(link);
          }
        }
      });
    }
  }

  it("the AA-on-every-surface branch is the common case, not a dead one", () => {
    /* Guards the guard, order-independently: if `aaAchievableOnAll` ever
       returned false everywhere the assertions above would collapse to the
       3:1 floor and pass vacuously. Recomputed here over the same matrix. */
    const verdicts = GROUND_CASES.flatMap((background) =>
      (["day", "night"] as const).map((scheme) =>
        aaAchievableOnAll(resolveSurfaces(scheme, background), 4.5),
      ),
    );
    const satisfiable = verdicts.filter(Boolean).length;
    expect(satisfiable, "no ground admits an AA-everywhere link").toBeGreaterThanOrEqual(
      GROUND_CASES.length,
    );
    /* …and the predicate is not a constant TRUE. It used to be exercised by
       the mid-luminance grounds in the matrix above — but those are exactly
       what `ladderFor`'s clamp now removes: a stored #767676 is painted at
       lightness ~0.92 in Day and ~0.14 in Night, never at the ~0.179 minimax
       point where neither black nor white clears 4.5:1. Every PAINTED ground
       admitting an AA-everywhere link is the benefit the clamp buys, so the
       false branch has to be exercised on an UNCLAMPED surface list. */
    expect(
      aaAchievableOnAll(["#767676", "#ffffff", "#000000"], 4.5),
      "the unsatisfiable branch is never exercised",
    ).toBe(false);
    expect(aaAchievableOnAll(["#767676"], 4.5)).toBe(true);
  });

  it("the ground-only derivation is REJECTED by this guard", () => {
    // The exact regression, stated as arithmetic: the colour the old
    // ground-only walk produced is sub-AA on the surface that ground
    // resolves to, so a revert cannot pass the assertions above.
    /* The worked example moved to NIGHT, and the numbers barely did: the
       reviewer's original was pigment #FDF0D5 on ground #6F6F6F reaching
       3.92:1 on the card. Under production's clamped ladder Day's rungs sit
       within ~2 lightness steps of each other, so a Day ground-only walk is
       no longer beaten — but Night still carries --elevated, the shipped
       #161718 plate that does NOT follow the org's ground, and that is the
       far surface the ground-only walk still misses. Same defect, same 3.92,
       on the surface where it survives. */
    const surfaces = resolveSurfaces("night", "#6F6F6F");
    expect(surfaces).toContain(norm(CSS_NIGHT["--elevated"]));
    const groundOnly = readableOnGround("#3791E3", surfaces[0]);
    expect(contrastRatio(groundOnly, surfaces[0])).toBeGreaterThanOrEqual(4.5);
    const worstGroundOnly = Math.min(
      ...surfaces.map((s) => contrastRatio(groundOnly, s)),
    );
    expect(worstGroundOnly, `ground-only worst surface`).toBeLessThan(4.5);
    expect(worstGroundOnly).toBeCloseTo(3.92, 1);
    // …and the surface-aware answer is strictly better on the worst surface.
    const aware = readableOnSurfaces("#FDF0D5", surfaces);
    const worst = (c: string) =>
      Math.min(...surfaces.map((s) => contrastRatio(c, s)));
    expect(worst(aware)).toBeGreaterThan(worst(groundOnly));
  });

  it("a legible pigment is still returned BYTE-IDENTICAL across all surfaces", () => {
    // The "nearest" property must survive the extra constraints: cream on its
    // own dark-brown ground clears 4.5:1 on every plate that ground resolves
    // to, so it must not be "improved".
    const surfaces = resolveSurfaces("night", "#231b16");
    expect(Math.min(...surfaces.map((s) => contrastRatio("#FDF0D5", s)))).toBeGreaterThanOrEqual(4.5);
    expect(norm(readableOnSurfaces("#FDF0D5", surfaces))).toBe("#fdf0d5");
  });

  it("the derivation still holds HUE once every surface is in play", () => {
    const surfaces = resolveSurfaces("day", null);
    const derived = readableOnSurfaces("#FDF0D5", surfaces);
    const rgb = /^#(..)(..)(..)$/.exec(derived)!.slice(1).map((h) => parseInt(h, 16));
    expect(rgb[0], `${derived} lost its warmth`).toBeGreaterThan(rgb[2]);
    expect(rgb[1]).toBeGreaterThan(rgb[2]);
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

  it("so the default accents stay PRODUCTION's #0a66ed fill / #1350d6 text", () => {
    /* These were V2's sky fill #3791E3 and text #0B62C4. The V2 catch-up
       merge kept PRODUCTION's globals.css, whose accent is --color-primary
       #0a66ed, so those hexes are not in the shipped palette any more. Read
       out of globals.css above — restating them here is only how the failure
       names the colour that moved. */
    expect(norm(CSS_DAY["--link"])).toBe("#1350d6");
    expect(norm(CSS_DAY["--focus"])).toBe("#0a66ed");
    expect(norm(CSS_NIGHT["--link"])).toBe("#4f8ff7");
    expect(norm(CSS_NIGHT["--focus"])).toBe("#0a66ed");
    expect(norm(CSS_DAY["--accent-fill"])).toBe("#0a66ed");
    expect(norm(CSS_NIGHT["--accent-fill"])).toBe("#0a66ed");
    // --accent-fill IS --color-primary written out; that is why it is one hex
    // in both themes, and it is the thing that must not drift.
    expect(norm(CSS_DAY["--accent-fill"])).toBe(norm(CSS_DAY["--color-primary"]));
    expect(norm(CSS_NIGHT["--accent-fill"])).toBe(norm(CSS_NIGHT["--color-primary"]));
  });

  it("a BACKGROUND-only theme still fixes its accents (Klein is 1.86:1 on near-black)", () => {
    // Not a default: the org DID customise. Leaving globals.css's Klein --link
    // on a custom near-black ground is the same unreadable failure.
    expect(contrastRatio("#002FA7", "#0e0b08")).toBeLessThan(4.5);
    const css = buildBrandThemeCss({ background: "#0e0b08" })!;
    /* Measured on the canvas each theme PAINTS for that stored colour, not on
       the stored colour: Night keeps #0e0b08 (already inside the dark band),
       Day clamps it light. Checking both against the raw hex would pass Night
       for the right reason and Day for none at all. */
    for (const [scheme, block] of [
      ["day", day(css)],
      ["night", night(css)],
    ] as const) {
      const ground = resolveSurfaces(scheme, "#0e0b08")[0];
      expect(
        contrastRatio(block["--link"], ground),
        `${scheme} --link ${block["--link"]} on painted ground ${ground}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("(d) brand and community get IDENTICAL treatment", () => {
  /* This used to call the same deterministic function twice with equivalent
     objects and assert the results matched — a tautology that could not fail
     and therefore guarded nothing. What actually has to hold is that there is
     NO CHANNEL by which a workspace could reach the derivation, so that is
     what is asserted: an arity check on the entry point, a behavioural check
     that an extra `workspace` key is inert, and the injector-level check that
     the one prop naming a workspace never touches the theme. */
  it("no workspace can reach the derivation — it takes colours and nothing else", () => {
    expect(
      buildBrandThemeCss.length,
      "buildBrandThemeCss grew a second parameter — a workspace could now branch it",
    ).toBe(1);
    const colors = { primary: "#FDF0D5", background: "#231b16" };
    const asBrand = buildBrandThemeCss({ ...colors, workspace: "brand" } as never);
    const asCommunity = buildBrandThemeCss({
      ...colors,
      workspace: "community",
    } as never);
    expect(asBrand).toBe(asCommunity);
    // …and both are the plain-colours result, so the extra key is ignored
    // rather than quietly making BOTH sides wrong in the same way.
    expect(asBrand).toBe(buildBrandThemeCss(colors));
  });

  it("the injector spends `workspace` on access + endpoint ONLY, never on colour", () => {
    /* The portal-level assertion that does the real work. `workspace` is a
       legitimate prop (it selects the access rule and the settings URL), so
       the guard is not "the word must not appear" — it is that every use of
       it is one of those two, and that the themed render is unconditional. */
    const stripAllComments = (s: string) =>
      stripComments(s).replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    const injector = stripAllComments(
      readFileSync(join(ROOT, "components", "brand", "BrandThemeInjector.tsx"), "utf8"),
    );
    const uses = [...injector.matchAll(/workspace\s*===\s*"[a-z]+"\s*\?([\s\S]*?);/g)].map(
      (m) => m[1],
    );
    expect(uses.length, "no workspace branch found — has the prop been renamed?").toBe(2);
    for (const branch of uses) {
      expect(branch).toMatch(/sessionHas(Community|Brand)Access|\/api\/(community|brand)\/settings/);
      expect(branch, `workspace branch reaches theming: ${branch}`).not.toMatch(
        /color|theme|css|primary|background/i,
      );
    }
    // The themed render itself carries no workspace at all.
    expect(injector).toContain("<BrandThemeStyle colors={colors} />");
    expect(injector.match(/<BrandThemeStyle/g)?.length).toBe(1);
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
    const css = buildBrandThemeCss({ primary: "#0B62C4" })!;
    // Day ground is light -> 0.08; Night is dark -> 0.14. A custom theme
    // tints the derived LINK. The shipped default tints the sky fill
    // (#3791E3) instead — those two are no longer the same hex.
    expect(day(css)["--sel"]).toBe("rgba(11, 98, 196, 0.08)");
    /* The SHIPPED default tints --accent-fill (#0a66ed = rgb(10,102,237)) at
       0.10, not the derived link — production's globals.css writes it as a
       literal rather than deriving it, so it is checked as the literal it is.
       It was V2's rgba(55,145,227,0.08) before the catch-up merge. */
    expect(norm(CSS_DAY["--sel"]).replace(/\s+/g, " ")).toBe(
      "rgba(10, 102, 237, 0.10)",
    );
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
