/**
 * Admin → Inspiration → "To review" count badge: legibility guard.
 *
 * The defect (owner, 2026-08-20: "the badge is barely visible"): the badge
 * rendered `bg-[var(--color-warning)]` with `text-black`. The LIGHT theme's
 * --color-warning is #984608 — a dark brown, chosen by
 * __tests__/design/palette-contrast.test.ts to be readable AS INK on a light
 * ground. Used as a PLATE with black ink on top it measures 2.42:1, far under
 * the 4.5:1 AA floor for 10px bold text, which is exactly what "barely
 * visible" describes.
 *
 * NOTE for whoever reads the original brief: this badge is NOT driven by an
 * org's brand colour. --color-warning is a fixed app token and
 * lib/brand-theme.ts never overrides it, so the badge renders identically
 * under every brand. The org-colour-on-small-text problem is real but lives on
 * --color-primary; see __tests__/design/brand-primary-text-contrast.test.ts.
 *
 * This test re-derives the ratio from the ACTUAL className in
 * AdminInspirationTab.tsx plus the ACTUAL token values in globals.css, so it
 * fails if either the component or the palette regresses. It is a floor test:
 * a future badge that clears 4.5:1 some other way stays green.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const CSS = readFileSync(join(ROOT, "app", "globals.css"), "utf8");
const TAB = readFileSync(
  join(ROOT, "app", "admin", "components", "AdminInspirationTab.tsx"),
  "utf8",
);

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

function block(startMarker: string): Record<string, string> {
  const i = CSS.indexOf(startMarker);
  if (i < 0) throw new Error(`globals.css: cannot find block ${startMarker}`);
  const body = stripComments(CSS.slice(i, CSS.indexOf("\n  }", i)));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

type RGB = readonly [number, number, number];

function parseHex(hex: string): RGB {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  if (!m) throw new Error(`not a hex colour: ${hex}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

function luminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function blend(fg: RGB, bg: RGB, alpha: number): RGB {
  return [0, 1, 2].map((i) => fg[i] * alpha + bg[i] * (1 - alpha)) as unknown as RGB;
}

/** The badge's className, pulled out of the component source. */
function badgeClass(): string {
  // The badge is the only element in the file carrying this aria-label shape.
  const anchor = TAB.indexOf("creators waiting for review");
  expect(anchor, 'the "To review" badge is gone from AdminInspirationTab').toBeGreaterThan(-1);
  const before = TAB.slice(Math.max(0, anchor - 900), anchor);
  const m = [...before.matchAll(/className="([^"]+)"/g)].pop();
  if (!m) throw new Error("could not find the review badge className");
  return m[1];
}

/** AA for normal text. The badge is 10px bold — NOT large text, so 4.5 it is. */
const TEXT_FLOOR = 4.5;

const THEMES = [
  ["Day", block("  :root,\n  .light {")],
  ["Night", block("  .dark {")],
] as const;

describe('admin "To review" count badge', () => {
  it("paints its ink and its plate from tokens, never a literal black/white", () => {
    const cls = badgeClass();
    // `text-black` on a --color-warning plate is the exact regression this
    // guard exists to stop; a literal ink colour cannot follow the theme.
    expect(cls).not.toMatch(/\btext-(black|white)\b/);
    expect(cls).toMatch(/--color-warning/);
  });

  for (const [name, theme] of THEMES) {
    it(`is legible in ${name}: ink over its own plate clears ${TEXT_FLOOR}:1`, () => {
      const cls = badgeClass();
      const surface = parseHex(theme["--surface"]);
      const warning = parseHex(theme["--color-warning"]);

      // The plate: `bg-[color-mix(in_srgb,var(--color-warning)_NN%,transparent)]`
      // over --surface. A solid `bg-[var(--color-warning)]` reads as 100%.
      const tint = /bg-\[color-mix\(in_srgb,var\(--color-warning\)_(\d+)%/.exec(cls);
      const solid = /bg-\[var\(--color-warning\)\]/.test(cls);
      expect(
        tint || solid,
        "badge background is not derived from --color-warning",
      ).toBeTruthy();
      const alpha = tint ? Number(tint[1]) / 100 : 1;
      const plate = blend(warning, surface, alpha);

      // The ink.
      const ink = /text-\[var\(--color-warning\)\]/.test(cls)
        ? warning
        : /\btext-black\b/.test(cls)
          ? ([0, 0, 0] as RGB)
          : /\btext-white\b/.test(cls)
            ? ([255, 255, 255] as RGB)
            : null;
      expect(ink, "badge ink colour is not one this guard can measure").not.toBeNull();

      const ratio = contrast(ink as RGB, plate);
      expect(
        Number(ratio.toFixed(2)),
        `${name}: badge ink over its plate is ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(TEXT_FLOOR);
    });
  }
});
