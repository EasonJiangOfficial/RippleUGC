import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { cardOrder, morphEase, shuffledBag } from "../hall-of-fame-order";

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe("hall of fame — the order the cards show in", () => {
  it("shows every card once before any repeats", () => {
    const seen = cardOrder(18, lcg(7));
    for (let round = 0; round < 5; round++) {
      const bag = Array.from({ length: 18 }, () => seen.next().value);
      expect(new Set(bag).size).toBe(18);
    }
  });

  it("never morphs a card into itself across a bag boundary", () => {
    for (let seed = 1; seed < 60; seed++) {
      const seq = cardOrder(18, lcg(seed));
      let last = -1;
      for (let i = 0; i < 18 * 6; i++) {
        const v = seq.next().value;
        expect(v).not.toBe(last);
        last = v;
      }
    }
  });

  it("a one-card bag still terminates", () => {
    expect(shuffledBag(1, lcg(1), 0)).toEqual([0]);
  });

  it("morph ease is clamped, monotonic and staggered", () => {
    expect(morphEase(0, 0)).toBe(0);
    expect(morphEase(1, 1)).toBe(1);
    // A late point has not started when an early one is already moving.
    expect(morphEase(0.2, 1)).toBe(0);
    expect(morphEase(0.2, 0)).toBeGreaterThan(0);
    let prev = 0;
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const v = morphEase(t, 0.5);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});

describe("hall of fame — the shipped point file", () => {
  const dir = join(process.cwd(), "public/landing/hall-of-fame");
  it("packs exactly `images × points` records of 5 bytes, and no photo", () => {
    if (!existsSync(join(dir, "manifest.json"))) return; // not built on this checkout
    const m = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as {
      images: number;
      points: number;
      aspect: number;
    };
    const bin = readFileSync(join(dir, "points.bin"));
    expect(bin.length).toBe(m.images * m.points * 5);
    expect(m.images).toBe(18);
    // 2026-09-04, owner: "for the pixel field there needs to be more pixels ...
    // the images the pixels are creating don't have enough detail" — the budget
    // went 7,000 → 17,000 a card, so the file is 18 × 17,000 × 5 = 1,530,000 B.
    expect(m.points).toBe(17000);
    expect(bin.length).toBe(1_530_000);
    expect(m.aspect).toBeGreaterThan(0.4);
    expect(m.aspect).toBeLessThan(0.8);
    // The owner's photos must not ship: nothing but the two data files here.
    const files = readFileSync(join(dir, "manifest.json")) ? require("node:fs").readdirSync(dir) : [];
    expect(files.filter((f: string) => /\.(png|jpe?g|webp)$/i.test(f))).toEqual([]);
  });
});
