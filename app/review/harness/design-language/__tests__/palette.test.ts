/**
 * The living design-language page cannot hold its own copy of the palette.
 *
 * ── WHAT WENT WRONG ──────────────────────────────────────────────────────
 * /review/harness/design-language is the page a human opens to REVIEW the
 * design language. It carried a scoped `--dl-*` block that restated all 28
 * tokens, two swatch tables with baked hexes, and baked contrast ratios. When
 * V2.2 warmed the ground (#F4F5F7 -> #F8F5F0, night #07090F -> #0B0905) and
 * turned --chart-1..8 from eight steps of one navy into eight real hues, that
 * copy did not move. So the review surface rendered the palette the change had
 * replaced and printed ratios measured against a ground that no longer existed
 * — it lied to the reviewer, in the one place a lie is most expensive.
 *
 * This file is the ratchet that stops it recurring. Two halves:
 *   1. the page's data is RECOMPUTED here, independently, from app/globals.css,
 *      and must match what ./palette.ts hands the render (a hand-edited hex or
 *      ratio in either place goes red);
 *   2. the client component must contain NO authored palette value at all.
 *
 * Comments are stripped before matching. In this repo a comment has outranked
 * real code four times, and DesignLanguageClient.tsx deliberately quotes the
 * retired hexes in its own docblock explaining this rule.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  DAY_MARKER,
  NIGHT_MARKER,
  buildHarnessPalette,
  contrast,
  parseBlock,
  type Swatch,
} from "../palette";

const REPO_ROOT = path.resolve(process.cwd());
const CSS = readFileSync(path.join(REPO_ROOT, "app", "globals.css"), "utf8");
const CLIENT_PATH = path.join(
  REPO_ROOT,
  "app",
  "review",
  "harness",
  "design-language",
  "DesignLanguageClient.tsx",
);
const CLIENT = readFileSync(CLIENT_PATH, "utf8");

const palette = buildHarnessPalette(CSS);
const DAY = parseBlock(CSS, DAY_MARKER);
const NIGHT = parseBlock(CSS, NIGHT_MARKER);

/* ── An INDEPENDENT WCAG implementation. Deliberately not imported from
   palette.ts for the ratio maths: a guard that reuses the code it guards can
   only prove the code is self-consistent. `contrast` is imported only so the
   chip-legibility floor below can be stated in the same units. ── */
type RGB = [number, number, number];
const hex = (v: string): RGB | null => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
};
const rgba = (v: string): { rgb: RGB; a: number } | null => {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(v.trim());
  return m
    ? { rgb: [+m[1], +m[2], +m[3]], a: m[4] === undefined ? 1 : parseFloat(m[4]) }
    : null;
};
function ratioOf(a: RGB, b: RGB): number {
  const rel = ([r, g, bb]: RGB) => {
    const f = (c: number) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bb);
  };
  const la = rel(a);
  const lb = rel(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function solid(theme: Record<string, string>, token: string, bgToken: string): RGB {
  const raw = theme[token];
  const h = hex(raw);
  if (h) return h;
  const t = rgba(raw)!;
  const bg = hex(theme[bgToken])!;
  return [0, 1, 2].map((i) => Math.round(t.rgb[i] * t.a + bg[i] * (1 - t.a))) as RGB;
}

/** The pairing each printed swatch claims, restated here on purpose. */
const CLAIMS: Record<string, { theme: "day" | "night"; token: string; against?: string; label?: [string, string] }> = {
  "day:ground": { theme: "day", token: "--background" },
  "day:surface": { theme: "day", token: "--surface", against: "--foreground" },
  "day:ink": { theme: "day", token: "--foreground", against: "--background" },
  "day:ink-muted": { theme: "day", token: "--glass-text-muted", against: "--background" },
  "day:ink-faint": { theme: "day", token: "--glass-text-dim", against: "--background" },
  "day:klein": { theme: "day", token: "--accent-fill", against: "--background", label: ["--accent-fill-label", "--accent-fill"] },
  "day:display": { theme: "day", token: "--loud", against: "--loud-text" },
  "day:ok": { theme: "day", token: "--color-success", against: "--background" },
  "day:warn": { theme: "day", token: "--color-warning", against: "--background" },
  "day:danger": { theme: "day", token: "--color-danger", against: "--background", label: ["--danger-fill-label", "--danger-fill"] },
  "night:night": { theme: "night", token: "--background" },
  "night:night-raised": { theme: "night", token: "--surface", against: "--foreground" },
  "night:elevated": { theme: "night", token: "--elevated", against: "--foreground" },
  "night:chalk": { theme: "night", token: "--foreground", against: "--background" },
  "night:chalk-muted": { theme: "night", token: "--glass-text-muted", against: "--background" },
  "night:chalk-faint": { theme: "night", token: "--glass-text-dim", against: "--background" },
  "night:klein-lift": { theme: "night", token: "--link", against: "--background" },
  "night:klein": { theme: "night", token: "--accent-fill", label: ["--accent-fill-label", "--accent-fill"] },
  "night:ok": { theme: "night", token: "--color-success", against: "--background" },
  "night:warn": { theme: "night", token: "--color-warning", against: "--background" },
  "night:danger": { theme: "night", token: "--color-danger", against: "--background" },
};

const blockOf = (t: "day" | "night") => (t === "day" ? DAY : NIGHT);

describe("design-language harness — the palette it renders is the palette in globals.css", () => {
  it("parses a real globals.css (the guard cannot pass vacuously)", () => {
    expect(Object.keys(DAY).length).toBeGreaterThan(40);
    expect(Object.keys(NIGHT).length).toBeGreaterThan(40);
    expect(DAY["--background"]).not.toBe(NIGHT["--background"]);
    expect(palette.light.length).toBeGreaterThanOrEqual(10);
    expect(palette.dark.length).toBeGreaterThanOrEqual(10);
    expect(palette.chartsLight).toHaveLength(8);
    expect(palette.chartsDark).toHaveLength(8);
  });

  it("every named swatch is accounted for by a claim (no unmeasured chip)", () => {
    const rendered = [
      ...palette.light.map((s) => `day:${s.name}`),
      ...palette.dark.map((s) => `night:${s.name}`),
    ].sort();
    expect(rendered).toEqual(Object.keys(CLAIMS).sort());
  });

  const named: Array<[string, Swatch]> = [
    ...palette.light.map((s) => [`day:${s.name}`, s] as [string, Swatch]),
    ...palette.dark.map((s) => [`night:${s.name}`, s] as [string, Swatch]),
  ];

  it.each(named)("%s shows the token's real value", (key, s) => {
    const c = CLAIMS[key];
    expect(s.hex).toBe(blockOf(c.theme)[c.token]);
  });

  it.each(named)("%s prints the ratio it actually measures", (key, s) => {
    const c = CLAIMS[key];
    const theme = blockOf(c.theme);
    const parts: string[] = [];
    if (c.against) {
      parts.push(
        `${ratioOf(
          solid(theme, c.token, c.against),
          solid(theme, c.against, c.token),
        ).toFixed(2)}:1`,
      );
    }
    if (c.label) {
      parts.push(
        `lbl ${ratioOf(
          solid(theme, c.label[0], c.label[1]),
          solid(theme, c.label[1], c.label[0]),
        ).toFixed(2)}:1`,
      );
    }
    expect(s.ratio).toBe(parts.length ? parts.join(" · ") : undefined);
  });

  it.each([
    ["day", palette.chartsLight, DAY] as const,
    ["night", palette.chartsDark, NIGHT] as const,
  ])("%s chart ramp prints real values and real ratios", (_name, ramp, theme) => {
    ramp.forEach((s, i) => {
      const token = `--chart-${i + 1}`;
      expect(s.name).toBe(`chart-${i + 1}`);
      expect(s.hex).toBe(theme[token]);
      const measured = ratioOf(solid(theme, token, "--background"), solid(theme, "--background", token));
      expect(s.ratio).toBe(`${measured.toFixed(2)}:1`);
      // "graphic only" is DERIVED, so it cannot disagree with the number beside it.
      expect(s.role.includes("graphic only")).toBe(measured < 4.5);
    });
  });

  /**
   * The reviewer-visible half of the owner's complaint: eight lightness steps
   * of one navy is what "unsaturated" meant. If the ramp ever collapses back
   * into one hue family, this page must be the place it shows.
   */
  it.each([
    ["day", palette.chartsLight] as const,
    ["night", palette.chartsDark] as const,
  ])("%s chart ramp the page renders is polychrome", (_name, ramp) => {
    const buckets = new Set(
      ramp.map((s) => {
        const [r, g, b] = hex(s.hex)!;
        const mx = Math.max(r, g, b);
        const mn = Math.min(r, g, b);
        const d = mx - mn;
        if (d === 0) return -1;
        const h =
          mx === r ? 60 * (((g - b) / d + 6) % 6) : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
        return Math.floor(h / 30);
      }),
    );
    expect(buckets.size).toBeGreaterThanOrEqual(6);
  });

  /**
   * The chip prints its own hex and ratio INSIDE the chip, so that label has to
   * be readable on it. The label set is two theme-stable tokens (white and the
   * display near-black) and the chip picks the better one.
   *
   * The floor is 4.3, not 4.5, and that is a measured statement rather than a
   * fudge: the binding cases are the two mid-tone slots (Day coral --chart-3 at
   * 4.32 on white, Day amber --chart-4 at 4.33 on the near-black). No two-value
   * label set reaches 4.5 on a mid-tone chip. Those two slots are exactly the
   * ones the palette marks GRAPHIC ONLY. Anything genuinely illegible — a label
   * a reviewer cannot read at all — is still caught here.
   */
  it.each([
    ["day", [...palette.light, ...palette.chartsLight], DAY] as const,
    ["night", [...palette.dark, ...palette.chartsDark], NIGHT] as const,
  ])("%s chip labels are legible on their own chip", (name, swatches, theme) => {
    for (const s of swatches) {
      const chip = hex(s.hex) ?? solid(theme, "--background", "--background");
      const label = hex(s.fg);
      expect(label, `${name} ${s.name}: chip label ${s.fg} is not an opaque hex`).not.toBeNull();
      const r = contrast(chip, label as RGB);
      expect(r, `${name} ${s.name}: label ${s.fg} on ${s.hex} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.3);
    }
  });
});

describe("design-language harness — the client component authors no palette value", () => {
  /**
   * Historical hexes the PROSE is allowed to name, because naming them is the
   * point: they are the colours the language rejected or retired, and neither
   * is a token, so neither can go stale.
   *   #2B2BE8 — the bright gradient blue V2 chose true Klein over.
   *   #4AE8C8 — the V1 teal, listed under "Killed".
   * This list is a CEILING. An entry may come off; one may never be added to
   * make a red test green. A new hex here is a new copy of the palette, which
   * is the exact defect this file exists to prevent.
   */
  const HISTORICAL = ["#2B2BE8", "#4AE8C8"];

  /** Crude on purpose: block + line comments. A colour cannot hide in one. */
  const codeOnly = (s: string) =>
    s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

  it("is the file we think it is (precondition — no vacuous pass)", () => {
    expect(CLIENT.length).toBeGreaterThan(20_000);
    // It binds to real tokens rather than restating them...
    expect(CLIENT).toMatch(/--dl-bg:\s*var\(--background\)/);
    expect(CLIENT).toMatch(/--dl-text:\s*var\(--foreground\)/);
    // ...and it takes its swatches from the server-parsed palette.
    expect(CLIENT).toMatch(/palette\.light\.map/);
    expect(CLIENT).toMatch(/palette\.dark\.map/);
  });

  it("declares no palette hex outside the historical prose allowlist", () => {
    const found = [...codeOnly(CLIENT).matchAll(/#[0-9a-fA-F]{6}\b/g)]
      .map((m) => m[0].toUpperCase())
      .filter((h) => !HISTORICAL.includes(h));
    expect([...new Set(found)].sort()).toEqual([]);
  });

  it("declares no raw rgba() tint (those are tokens too)", () => {
    const found = [...codeOnly(CLIENT).matchAll(/rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+/g)].map((m) => m[0]);
    expect(found).toEqual([]);
  });

  /**
   * The scoped stylesheet is injected verbatim, so a hex in there is a live
   * palette copy, not prose. Checked separately from the file-wide scan so the
   * failure message says which half broke.
   */
  it("the scoped stylesheet is entirely var()-bound", () => {
    const open = CLIENT.indexOf("const CSS = `");
    expect(open).toBeGreaterThan(-1);
    const css = CLIENT.slice(open + "const CSS = `".length, CLIENT.indexOf("\n`;", open));
    expect(css.length).toBeGreaterThan(4_000);
    const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(body.match(/#[0-9a-fA-F]{6}\b/g) ?? []).toEqual([]);
    expect(body.match(/rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+/g) ?? []).toEqual([]);
    // ...and it really is bound to the app tokens, not just hex-free.
    expect(body.match(/var\(--/g)?.length ?? 0).toBeGreaterThan(30);
  });

  /**
   * The theme scope is the app's own class, which is what makes globals.css
   * apply its real token block to this subtree. Without it the harness would
   * inherit whatever theme the surrounding document is in and the two
   * side-by-side panels could not both be right at once.
   */
  it("opens the app's theme scope rather than inventing one", () => {
    expect(CLIENT).toMatch(/dl-root dl-tokens \$\{theme === "dark" \? "dark" : "light"\}/);
    expect(CLIENT).toMatch(/dl-theme-panel dl-tokens light/);
    expect(CLIENT).toMatch(/dl-theme-panel dl-tokens dark/);
  });
});
