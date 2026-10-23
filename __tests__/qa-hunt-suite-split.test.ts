/**
 * The hunt suite and the gate suite must stay apart.
 *
 * `__tests__/qa/**` holds the QA campaign's hunt tests, and a hunt test is RED
 * on purpose until its finding is fixed. If the default config ever collects
 * them again the branch is permanently red and the local gate stops carrying
 * information — the failure mode `scripts/main-canary.sh` was written to end.
 *
 * Measured, at the time this was added, with a throwaway
 * `__tests__/qa/_probe/red.test.ts` that always fails:
 *   npx vitest run -c vitest.qa.config.ts   -> `Tests  1 failed (1)`
 *   npx vitest run __tests__                -> the probe is NOT collected
 *
 * This test is the thing that keeps that true, because the two facts live in
 * two files that nothing else ties together.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");
const defaultConfig = readFileSync(path.join(root, "vitest.config.ts"), "utf8");
const qaConfig = readFileSync(path.join(root, "vitest.qa.config.ts"), "utf8");

describe("the QA hunt suite runs apart from the gate suite", () => {
  it("the DEFAULT config excludes __tests__/qa/**", () => {
    expect(defaultConfig).toMatch(/exclude:[\s\S]*'__tests__\/qa\/\*\*'/);
  });

  it("the QA config includes ONLY __tests__/qa/**", () => {
    const include = qaConfig.match(/include:\s*\[([\s\S]*?)\]/);
    expect(include).not.toBeNull();
    const globs = [...include![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(globs.length).toBeGreaterThan(0);
    for (const g of globs) expect(g.startsWith("__tests__/qa/")).toBe(true);
  });

  it("both configs install the same setup file, so the egress guard is in both", () => {
    expect(defaultConfig).toMatch(/setupFiles:\s*\['\.\/vitest\.setup\.ts'\]/);
    expect(qaConfig).toMatch(/setupFiles:\s*\['\.\/vitest\.setup\.ts'\]/);
  });

  it("the QA config does not widen the default config's excludes", () => {
    // LINE BY LINE, skipping comment lines. Both files EXPLAIN their excludes
    // at length, and a `//` comment may carry an apostrophe — while a glob like
    // 'e2e/**' contains the characters that open a block comment, so any
    // comment-stripping regex eats the very values being read.
    const excludesOf = (src: string) => {
      const lines = src.split("\n");
      const start = lines.findIndex((l) => /exclude:\s*\[/.test(l));
      const found = new Set<string>();
      for (const line of lines.slice(start + 1)) {
        if (/^\s*\],?\s*$/.test(line)) break;
        const t = line.trim();
        if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) continue;
        for (const m of line.matchAll(/'([^']+)'/g)) found.add(m[1]);
      }
      return found;
    };
    const base = excludesOf(defaultConfig);
    expect(base.size).toBeGreaterThan(3);
    base.delete("__tests__/qa/**"); // the one deliberate difference
    for (const e of base) expect(excludesOf(qaConfig).has(e)).toBe(true);
  });
});
