/**
 * V2.1 palette guard — Wave 0.7.
 *
 * Pins the owner lock on the Day ground and the eight-hue chart ramp.
 * Rejected grounds (#F4F5F7 cool grey, #F8F5F0 bone, #FAF9F7 warm off-white)
 * must never become --background. R>=G>=B is not enough: those three still
 * pass that inequality.
 *
 * Discovered by vitest. No runtime importer.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8");

const REJECTED_GROUNDS = ["#F4F5F7", "#F8F5F0", "#FAF9F7", "#F2F1EE"] as const;
const DAY_CHARTS = [
  "#002FA7",
  "#0F7C86",
  "#D6455C",
  "#B4690E",
  "#3B3FD8",
  "#7C3AED",
  "#0B62C4",
  "#B32E7A",
] as const;

function blockAfter(marker: string): string {
  const i = CSS.indexOf(marker);
  if (i < 0) throw new Error(`missing marker: ${marker}`);
  const from = CSS.indexOf("{", i);
  const to = CSS.indexOf("\n  }", from);
  return CSS.slice(from, to);
}

function token(block: string, name: string): string {
  const m = block.match(new RegExp(`${name}:\\s*([^;]+);`));
  if (!m) throw new Error(`missing token ${name}`);
  return m[1].trim();
}

function parseHex(hex: string): [number, number, number] {
  const n = hex.replace("#", "");
  return [
    parseInt(n.slice(0, 2), 16),
    parseInt(n.slice(2, 4), 16),
    parseInt(n.slice(4, 6), 16),
  ];
}

function hue(hex: string): number {
  const [r0, g0, b0] = parseHex(hex).map((c) => c / 255);
  const max = Math.max(r0, g0, b0);
  const min = Math.min(r0, g0, b0);
  const d = max - min;
  if (d === 0) return 0;
  let h = 0;
  if (max === r0) h = ((g0 - b0) / d) % 6;
  else if (max === g0) h = (b0 - r0) / d + 2;
  else h = (r0 - g0) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return h;
}

function lum(hex: string): number {
  const [r, g, b] = parseHex(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const day = blockAfter(":root,\n  .light");
const night = blockAfter(".dark {");

describe("V2.1 Day ground", () => {
  it("is exactly #FAFAFA — not bone, not cool grey", () => {
    expect(token(day, "--background").toUpperCase()).toBe("#FAFAFA");
  });

  it("is achromatic (R === G === B, chroma 0)", () => {
    const [r, g, b] = parseHex(token(day, "--background"));
    expect(r).toBe(g);
    expect(g).toBe(b);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBe(0);
  });

  it("does not use any owner-rejected ground as --background", () => {
    const bg = token(day, "--background").toUpperCase();
    for (const rejected of REJECTED_GROUNDS) {
      expect(bg).not.toBe(rejected);
    }
  });
});

describe("V2.1 Day charts", () => {
  it("has eight distinct hexes", () => {
    const hexes = DAY_CHARTS.map((_, i) =>
      token(day, `--chart-${i + 1}`).toUpperCase(),
    );
    expect(new Set(hexes).size).toBe(8);
    expect(hexes).toEqual(DAY_CHARTS.map((h) => h.toUpperCase()));
  });

  it("has eight distinct hues at least 10 degrees apart", () => {
    const hues = DAY_CHARTS.map(hue).sort((a, b) => a - b);
    expect(new Set(hues.map((h) => h.toFixed(1))).size).toBe(8);
    for (let i = 0; i < hues.length; i++) {
      const a = hues[i];
      const b = hues[(i + 1) % hues.length];
      const gap = i === hues.length - 1 ? 360 - a + b : b - a;
      expect(gap).toBeGreaterThanOrEqual(10);
    }
  });
});

describe("V2.1 measured Day pairs", () => {
  const bg = "#FAFAFA";
  it("ink / link / ok / warn match the spec tables", () => {
    expect(contrast("#1B2A4A", bg)).toBeCloseTo(13.62, 1);
    expect(contrast("#002FA7", bg)).toBeCloseTo(10.24, 1);
    expect(contrast("#077453", bg)).toBeCloseTo(5.54, 1);
    expect(contrast("#8A5A00", bg)).toBeCloseTo(5.68, 1);
  });
});

describe("V2.1 Night charts", () => {
  it("lifts Klein and indigo so every series is a distinct hex", () => {
    const hexes = Array.from({ length: 8 }, (_, i) =>
      token(night, `--chart-${i + 1}`).toUpperCase(),
    );
    expect(new Set(hexes).size).toBe(8);
    expect(hexes[0]).toBe("#7C96FF");
    expect(hexes[4]).toBe("#5B5FE8");
  });
});
