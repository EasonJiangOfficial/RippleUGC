/**
 * THE STATEMENT SECTION — owner, 2026-09-03: *"Put a new section in between
 * the hero and the second section. The background should be completely
 * white. with textured waves in the background, And large text on screen ...
 * 'you handle the filming, we handle the' ... the word 'film' should be blue
 * and should be in the Sloop BD font"*.
 *
 * Source-level, because the section is a pure render of catalogue strings and
 * static assets: what can drift is the mount ORDER, a locale missing a key,
 * a sticker file going missing, or the script face being dropped from the
 * accent. Each of those is a one-line check here.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");

const KEYS = [
  "statement.heading",
  "statement.l1",
  "statement.accent",
  "statement.l2",
  "statement.l3",
];

describe("StatementWaves", () => {
  const component = read("components/landing/StatementWaves.tsx");

  it("mounts between the hero and the word stack, in that order", () => {
    const page = read("app/LandingClient.tsx");
    const hero = page.indexOf("<HeroRivers />");
    const statement = page.indexOf("<StatementWaves />");
    const stack = page.indexOf("<WordStack />");
    expect(hero).toBeGreaterThan(-1);
    expect(statement).toBeGreaterThan(hero);
    expect(stack).toBeGreaterThan(statement);
  });

  it("reads every piece of the sentence from the catalogue, in all five locales", () => {
    for (const key of KEYS) expect(component).toContain(`t("${key}")`);
    const files = [
      "lib/i18n/en/landing/page.ts",
      "lib/i18n/hi/landing.ts",
      "lib/i18n/id/landing.ts",
      "lib/i18n/tl/landing.ts",
      "lib/i18n/ur/landing.ts",
    ];
    for (const f of files) {
      const src = read(f);
      for (const key of KEYS) expect(src, `${f} lacks ${key}`).toContain(`"${key}":`);
    }
  });

  it("sets the accent word in the script face, Klein blue, and nothing else in it", () => {
    expect(component.match(/font-script/g)?.length).toBe(1);
    expect(component).toContain("--landing-blue");
    expect(read("app/layout.tsx")).toContain('variable: "--font-script"');
    expect(read("tailwind.config.ts")).toMatch(/script:\s*\[\s*'var\(--font-script\)'/);
  });

  it("ships the four stickers it references", () => {
    for (const file of ["instagram.webp", "phone-model.png", "coin.webp", "dollar.webp"]) {
      expect(component).toContain(file);
      expect(existsSync(join(root, `public/landing/stickers/${file}`))).toBe(true);
    }
    expect(component).not.toContain('file: "phone.webp"');
  });

  it("publishes the hand-off contract for the 3D phone layer", () => {
    expect(component).toContain("data-phone-sticker");
    expect(component).toContain("data-rotate");
    expect(component).toContain('data-statement-progress="0"');
    expect(component).toContain("export const STATEMENT_TRACK_HEIGHT");
    // The wave is the word stack's own crest, imported — one geometry.
    expect(component).toMatch(/import \{[^}]*floodEdgePath[^}]*\} from "\.\/word-stack-motion"/);
  });

  it("paints a white ground and moves stickers with transform only", () => {
    expect(component).toContain('const PAPER = "#FFFFFF"');
    expect(component).not.toMatch(/whileHover=\{[^}]*(top|left|width|height|margin)/);
  });
});
