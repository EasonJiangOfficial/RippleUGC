import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { cardOrder, fishPosition, morphEase, morphStagger, schoolFlow, shuffledBag } from "../hall-of-fame-order";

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

describe("hall of fame — the school", () => {
  it("a fish starts exactly on the old card and ends exactly on the new one (no snap)", () => {
    for (let seed = 0; seed < 20; seed++) {
      const [x0, y0] = fishPosition(0.2, 0.7, 0.9, 0.1, 0, 0.8, seed / 20);
      const [x1, y1] = fishPosition(0.2, 0.7, 0.9, 0.1, 1, 0.8, seed / 20);
      expect(x0).toBeCloseTo(0.2, 6);
      expect(y0).toBeCloseTo(0.7, 6);
      expect(x1).toBeCloseTo(0.9, 6);
      expect(y1).toBeCloseTo(0.1, 6);
    }
  });

  it("the path bends: mid-morph a fish is off the straight line", () => {
    const [x, y] = fishPosition(0.2, 0.7, 0.9, 0.1, 0.5, 0.8, 0.3);
    const off = Math.hypot(x - 0.55, y - 0.4);
    expect(off).toBeGreaterThan(0.01);
    expect(off).toBeLessThan(0.25);
  });

  it("neighbours share the current, far fish do not", () => {
    const [u, v] = schoolFlow(0.4, 0.5, 0.2);
    const [u1, v1] = schoolFlow(0.41, 0.51, 0.2);
    const [u2, v2] = schoolFlow(0.9, 0.05, 0.2);
    const near = Math.hypot(u - u1, v - v1);
    const far = Math.hypot(u - u2, v - v2);
    expect(near).toBeLessThan(0.15);
    expect(far).toBeGreaterThan(near);
  });

  it("the stagger sweeps across the card along the morph's direction", () => {
    // Same lottery: a fish at the start of the sweep leaves before one at the end.
    expect(morphStagger(0.1, 0.5, 1, 0, 0.5)).toBeLessThan(morphStagger(0.9, 0.5, 1, 0, 0.5));
    for (let i = 0; i < 50; i++) {
      const s = morphStagger(i / 49, 1 - i / 49, 0.6, -0.8, i / 50);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1);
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
      cards: { name: string; handle: string }[];
    };
    const bin = readFileSync(join(dir, "points.bin"));
    expect(bin.length).toBe(m.images * m.points * 5);
    // 2026-09-08 owner cut the public field, put Akira back, then dropped
    // Savarah. 2026-09-18: Akira off the landing page again. 2026-10-09:
    // Katie Chen (@dear.kxtie) off the particle field.
    expect(m.images).toBe(6);
    // 2026-09-04, owner: "for the pixel field there needs to be more pixels ...
    // the images the pixels are creating don't have enough detail" — the budget
    // went 7,000 → 17,000 a card; then "Make the image size literally the
    // entire left-hand side of the screen so you need way more fish pixel
    // things" — 17,000 → 48,000, so the file is cards × 48,000 × 5 B
    // (1,440,000 for the 6 cards still on the public field).
    expect(m.points).toBe(48000);
    expect(bin.length).toBe(m.images * 240_000);
    // 2026-09-04, owner: "did I name the image files? If I did, put the name
    // with text over it" — one name and one @handle per card, in point order.
    expect(m.cards).toHaveLength(m.images);
    expect(m.cards).toEqual([
      { name: "Aman", handle: "@blessedbyaman" },
      { name: "Ami", handle: "@amilocksin" },
      { name: "Spencer", handle: "@beschyphrasing" },
      { name: "", handle: "@trywithbry" },
      { name: "", handle: "@baterinajomar" },
      { name: "", handle: "@hayman.39" },
    ]);
    const handles = m.cards.map((card) => card.handle);
    for (const gone of [
      "@dear.kxtie",
      "@akira.ugc",
      "@wendy.studying",
      "@therichardlin",
      "@sun_nicoco",
      "@sashaondaphone",
      "@studyingwkristen",
      "@henry.liftzz",
      "@fion3r",
      "@babblershii",
      "@andy.learnz",
      "@girlearningtocode",
      "@allegralearns",
      "@alfonsostudy",
      "@moushicastudies",
      "@jordanstudies0",
      "@alexstudymode",
      "@writingwitheason",
      "@savstudies",
    ]) {
      expect(handles).not.toContain(gone);
    }
    for (const c of m.cards) {
      expect((c.name || c.handle).length).toBeGreaterThan(0);
      expect(c.handle).toMatch(/^@[\w.]+$/);
    }
    expect(new Set(m.cards.map((c) => c.handle)).size).toBe(m.images);
    expect(m.aspect).toBeGreaterThan(0.4);
    expect(m.aspect).toBeLessThan(0.8);
    // The owner's photos must not ship: nothing but the two data files here.
    const files = readFileSync(join(dir, "manifest.json")) ? require("node:fs").readdirSync(dir) : [];
    expect(files.filter((f: string) => /\.(png|jpe?g|webp)$/i.test(f))).toEqual([]);
  });
});
