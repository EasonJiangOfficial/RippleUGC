/**
 * Ripple V2 design-language page — palette guard.
 *
 * app/review/harness/design-language/DesignLanguageClient.tsx prints a
 * contrast ratio on each palette swatch and claims, in its own header
 * comment, that "every color pairing below is WCAG-measured; the ratios
 * printed on the swatches are computed, not eyeballed."
 *
 * Nothing computed them. They are hand-typed strings sitting next to
 * hand-typed hex values, so the two drift apart silently the first time
 * anyone nudges a colour: the page then advertises a ratio it does not
 * have, which is worse than printing nothing at all.
 *
 * This test re-derives every printed ratio from the swatch's own hexes and
 * asserts the printed figure is real, and separately asserts an AA floor
 * (4.5:1) on the token pairings the page ACTUALLY renders. Like
 * __tests__/design/palette-contrast.test.ts it is a floor + a derivation,
 * not a snapshot — improving a colour keeps it silent.
 *
 * NB the dark theme deliberately re-fills the danger button
 * (`.dl-root.dark .dl-btn-danger { background: #BE123C; }`) rather than
 * using --dl-danger, because white on the lifted #F26D7E is only 2.89:1.
 * The floor table below pairs --dl-danger-label with the fill that is
 * really painted, and the DARK-OVERRIDE case locks that override in place —
 * dropping it silently reintroduces a sub-AA destructive button.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = readFileSync(
  join(__dirname, "..", "..", "app", "review", "harness", "design-language", "DesignLanguageClient.tsx"),
  "utf8",
);

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

/** Pull one CSS rule body out of the scoped stylesheet template literal. */
function cssBlock(selector: string): Record<string, string> {
  const i = SRC.indexOf(`\n${selector} {`);
  if (i < 0) throw new Error(`DesignLanguageClient: cannot find CSS block ${selector}`);
  const end = SRC.indexOf("\n}", i);
  if (end < 0) throw new Error(`DesignLanguageClient: unterminated CSS block ${selector}`);
  const body = stripComments(SRC.slice(i, end));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const DAY = cssBlock(".dl-root");
// `.dl-root.dark` only OVERRIDES; anything it omits still cascades from
// `.dl-root` on the same element, so resolve the night theme the way the
// browser does rather than treating an unlisted token as missing.
const NIGHT = { ...DAY, ...cssBlock(".dl-root.dark") };

type RGB = readonly [number, number, number];

function parseHex(hex: string): RGB | null {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

/** WCAG 2.x relative luminance. */
function luminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(aHex: string, bHex: string): number {
  const a = parseHex(aHex);
  const b = parseHex(bHex);
  if (!a || !b) throw new Error(`not a hex pair: ${aHex} / ${bHex}`);
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Token value, resolved to a hex; throws if the token vanished or went non-hex. */
function tok(theme: Record<string, string>, name: string, label: string): string {
  const raw = theme[name];
  if (raw === undefined) throw new Error(`${label}: ${name} missing from DesignLanguageClient CSS`);
  if (!parseHex(raw)) throw new Error(`${label}: ${name} is not a plain hex (${raw})`);
  return raw;
}

type Swatch = { hex: string; name: string; fg: string; ratio?: string };

/** Parse a `const NAME: SwatchDef[] = [...]` literal out of the source. */
function swatches(constName: string): Swatch[] {
  const i = SRC.indexOf(`const ${constName}: SwatchDef[] = [`);
  if (i < 0) throw new Error(`DesignLanguageClient: cannot find ${constName}`);
  const end = SRC.indexOf("\n];", i);
  if (end < 0) throw new Error(`DesignLanguageClient: unterminated ${constName}`);
  const out: Swatch[] = [];
  for (const line of SRC.slice(i, end).split("\n")) {
    const hex = /hex:\s*"(#[0-9a-f]{6})"/i.exec(line);
    const name = /name:\s*"([^"]*)"/.exec(line);
    const fg = /fg:\s*"(#[0-9a-f]{6})"/i.exec(line);
    if (!hex || !name || !fg) continue;
    const ratio = /ratio:\s*"([^"]*)"/.exec(line);
    out.push({ hex: hex[1], name: name[1], fg: fg[1], ratio: ratio?.[1] });
  }
  if (out.length === 0) throw new Error(`DesignLanguageClient: ${constName} parsed to zero swatches`);
  return out;
}

const LIGHT = swatches("LIGHT_SWATCHES");
const DARK = swatches("DARK_SWATCHES");

const THEMES = [
  { label: "Day", tokens: DAY, list: LIGHT, ground: "#F4F5F7" },
  { label: "Night", tokens: NIGHT, list: DARK, ground: "#07090F" },
] as const;

describe("design-language palette — the printed ratios are real", () => {
  // Fail-closed: a regex that silently stops matching would turn every
  // assertion below into a vacuous pass.
  it("parsed both swatch tables and both CSS themes", () => {
    expect(LIGHT.length).toBeGreaterThanOrEqual(8);
    expect(DARK.length).toBeGreaterThanOrEqual(8);
    expect(Object.keys(DAY).length).toBeGreaterThanOrEqual(20);
    expect(Object.keys(cssBlock(".dl-root.dark")).length).toBeGreaterThanOrEqual(20);
  });

  for (const { label, list, ground } of THEMES) {
    for (const s of list) {
      if (!s.ratio) continue;
      const ratio = s.ratio;

      it(`${label} · ${s.name}: every printed figure is the measured ratio`, () => {
        // "9.80:1 · lbl 10.69:1" -> the bare figure is the swatch colour read
        // against the theme ground (how it reads AS ink); "lbl N:1" is the
        // label painted ON the swatch.
        const onGround = contrast(s.hex, ground);
        const onSelf = contrast(s.hex, s.fg);

        const printed = [...ratio.matchAll(/(lbl\s+)?(\d+\.\d\d):1/g)];
        expect(printed.length).toBeGreaterThan(0);

        for (const [, isLabel, figure] of printed) {
          if (isLabel) {
            expect(`${s.name} lbl ${figure}`).toBe(`${s.name} lbl ${onSelf.toFixed(2)}`);
          } else {
            // Ink-role swatches quote themselves against the ground; the two
            // surface swatches (display, dark ink) quote their label instead.
            const options = [onGround.toFixed(2), onSelf.toFixed(2)];
            expect(options).toContain(figure);
          }
        }
      });

      it(`${label} · ${s.name}: printed figures all clear AA (4.5:1)`, () => {
        for (const [, , figure] of ratio.matchAll(/(lbl\s+)?(\d+\.\d\d):1/g)) {
          expect(Number(figure)).toBeGreaterThanOrEqual(4.5);
        }
      });
    }
  }

  it("swatch hexes agree with the CSS tokens they name", () => {
    const bindings: Array<[string, Record<string, string>, Swatch[], string, string]> = [
      ["Day", DAY, LIGHT, "klein", "--dl-accent"],
      ["Day", DAY, LIGHT, "ink", "--dl-text"],
      ["Day", DAY, LIGHT, "ink-muted", "--dl-muted"],
      ["Day", DAY, LIGHT, "ink-faint", "--dl-faint"],
      ["Day", DAY, LIGHT, "ok", "--dl-ok"],
      ["Day", DAY, LIGHT, "warn", "--dl-warn"],
      ["Day", DAY, LIGHT, "danger", "--dl-danger"],
      ["Day", DAY, LIGHT, "display", "--dl-loud"],
      ["Night", NIGHT, DARK, "chalk", "--dl-text"],
      ["Night", NIGHT, DARK, "chalk-muted", "--dl-muted"],
      ["Night", NIGHT, DARK, "klein-lift", "--dl-link"],
      ["Night", NIGHT, DARK, "klein", "--dl-accent"],
      ["Night", NIGHT, DARK, "ok", "--dl-ok"],
      ["Night", NIGHT, DARK, "danger", "--dl-danger"],
      ["Night", NIGHT, DARK, "night", "--dl-bg"],
      ["Night", NIGHT, DARK, "night-raised", "--dl-raised"],
    ];
    for (const [label, tokens, list, name, token] of bindings) {
      const s = list.find((x) => x.name === name);
      if (!s) throw new Error(`${label}: swatch "${name}" disappeared`);
      expect(`${label}/${name}=${s.hex.toUpperCase()}`).toBe(
        `${label}/${name}=${tok(tokens, token, label).toUpperCase()}`,
      );
    }
  });
});

describe("design-language palette — AA floor on the pairings actually rendered", () => {
  const AA = 4.5;

  for (const { label, tokens } of THEMES) {
    const bg = () => tok(tokens, "--dl-bg", label);
    const raised = () => tok(tokens, "--dl-raised", label);

    // Body copy, secondary copy, captions and links all render on BOTH the
    // page ground and the raised card/table surface.
    for (const ink of ["--dl-text", "--dl-muted", "--dl-faint", "--dl-link", "--dl-ok", "--dl-warn", "--dl-danger"]) {
      it(`${label}: ${ink} clears AA on ground and on raised`, () => {
        expect(contrast(tok(tokens, ink, label), bg())).toBeGreaterThanOrEqual(AA);
        expect(contrast(tok(tokens, ink, label), raised())).toBeGreaterThanOrEqual(AA);
      });
    }

    it(`${label}: the loud (display) panel's own type clears AA`, () => {
      const loud = tok(tokens, "--dl-loud", label);
      expect(contrast(tok(tokens, "--dl-loud-text", label), loud)).toBeGreaterThanOrEqual(AA);
      expect(contrast(tok(tokens, "--dl-loud-muted", label), loud)).toBeGreaterThanOrEqual(AA);
    });

    it(`${label}: the primary button label clears AA on the Klein fill`, () => {
      expect(
        contrast(tok(tokens, "--dl-accent-label", label), tok(tokens, "--dl-accent", label)),
      ).toBeGreaterThanOrEqual(AA);
    });
  }

  it("Day: the danger button label clears AA on --dl-danger", () => {
    expect(contrast(tok(DAY, "--dl-danger-label", "Day"), tok(DAY, "--dl-danger", "Day"))).toBeGreaterThanOrEqual(AA);
  });

  it("Night: .dl-btn-danger is re-filled, because the label fails AA on --dl-danger", () => {
    // Guard, not decoration: white on the lifted night danger is 2.89:1, so
    // the dark theme MUST keep its explicit darker fill for the button.
    const label = tok(NIGHT, "--dl-danger-label", "Night");
    expect(contrast(label, tok(NIGHT, "--dl-danger", "Night"))).toBeLessThan(AA);

    const override = /\.dl-root\.dark \.dl-btn-danger \{[^}]*background:\s*(#[0-9a-f]{6})/i.exec(SRC);
    if (!override) throw new Error("dark .dl-btn-danger fill override is gone — the label is now sub-AA");
    expect(contrast(label, override[1])).toBeGreaterThanOrEqual(AA);
  });
});

/* ------------------------------------------------------------------ */
/* The Day/Night toggle paints its own label, in literals              */
/* ------------------------------------------------------------------ */

/**
 * The masthead toggle does not use --dl-accent-label. It hard-codes the
 * active label ("#FFFFFF") in an inline style and fills behind it with
 * var(--dl-accent) — so it is a literal-vs-TOKEN pair, which falls through
 * every sweep on this page: the token floor above only walks token pairs,
 * and the component test's literal sweep only walks literal-vs-literal.
 *
 * That gap matters because the dark theme lifts Klein everywhere else
 * (--dl-link becomes #7C96FF so links stay legible on night). Re-pointing
 * --dl-accent the same way is the obvious next edit, and it would drop the
 * active toggle to white-on-#7C96FF — 2.31:1 — while every existing test
 * stayed green, because --dl-accent-label would have been lifted with it.
 */
describe("design-language — the theme toggle's own label clears AA", () => {
  const AA = 4.5;

  // Read the literals out of the toggle itself: hard-coding "#FFFFFF" here
  // would keep passing after someone changed the button.
  const toggle = /aria-label="Theme"[\s\S]{0,1200}?\{t === "light" \? "Day" : "Night"\}/.exec(SRC);
  const fill = toggle && /background:\s*theme === t \? "var\((--dl-[a-z0-9-]+)\)"/.exec(toggle[0]);
  const label = toggle && /color:\s*theme === t \? "(#[0-9a-fA-F]{6})"/.exec(toggle[0]);

  it("found the toggle's painted pair at all — an unparsed toggle would pass vacuously", () => {
    if (!toggle) throw new Error("DesignLanguageClient: cannot find the Theme toggle group");
    if (!fill) throw new Error("DesignLanguageClient: the toggle's active fill is no longer a --dl- token");
    if (!label) throw new Error("DesignLanguageClient: the toggle's active label is no longer a literal hex");
    expect(fill[1]).toMatch(/^--dl-/);
  });

  for (const { label: theme, tokens } of THEMES) {
    it(`${theme}: the active toggle label clears AA on its own fill`, () => {
      if (!fill || !label) throw new Error("toggle pair unparsed");
      expect(contrast(label[1], tok(tokens, fill[1], theme))).toBeGreaterThanOrEqual(AA);
    });
  }
});
