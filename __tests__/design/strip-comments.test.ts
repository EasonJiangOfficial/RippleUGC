/**
 * The SHARED comment stripper, pinned on synthetic fixtures.
 *
 * WHY THIS FILE EXISTS. Design/source guards in this repo grep product source,
 * and comments have outranked real code here more than once — a class name
 * mentioned in prose satisfying a guard that greps for it. So every such guard
 * strips comments first, and they now all strip them the SAME way, through
 * `__tests__/design/strip-comments.ts`.
 *
 * The naive two-pass regex everyone reaches for first —
 *
 *     src.replace(/\/\*[\s\S]*?\*\/ /g, "").replace(/\/\/.*$/gm, "")
 *
 * — is wrong, and wrong in the worst possible direction: it fails SILENTLY AND
 * OPEN. The block pass runs FIRST over the whole file, so a `//` LINE comment
 * whose prose merely contains the characters of a block-comment opener is read
 * as a real opener, and everything up to the next `*` + `/` is deleted —
 * REAL CODE INCLUDED. The guard then reports a clean scan on a file that is a
 * live offender, and nobody finds out.
 *
 * The shared stripper walks left-to-right and is quote-aware, so whichever
 * opener actually comes first wins. The fixtures below are synthetic ON PURPOSE
 * (not "some file in the tree that currently trips it"): a guard whose fixture
 * is a moving target stops being able to fail the day someone edits that file.
 */
import { describe, it, expect } from "vitest";
import { stripComments } from "@/__tests__/design/strip-comments";

/** The wrong implementation, kept here so the difference is demonstrable
 *  rather than merely asserted. */
function naiveStrip(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("stripComments · blanks comments", () => {
  it("blanks a line comment but keeps the code around it", () => {
    const out = stripComments(`const a = 1; // hello\nconst b = 2;\n`);
    expect(out).toContain("const a = 1;");
    expect(out).toContain("const b = 2;");
    expect(out).not.toContain("hello");
  });

  it("blanks a block comment, including a multi-line one", () => {
    const out = stripComments(`/**\n * secret\n */\nconst a = 1;\n`);
    expect(out).not.toContain("secret");
    expect(out).toContain("const a = 1;");
  });

  it("PRESERVES offsets and line count, so a match still maps to its line", () => {
    const src = `/** a\n * b\n */\nconst a = 1; // c\n`;
    const out = stripComments(src);
    expect(out).toHaveLength(src.length);
    expect(out.split("\n")).toHaveLength(src.split("\n").length);
  });
});

describe("stripComments · does NOT eat code (the reason it is shared)", () => {
  it("survives a `//` comment whose PROSE contains a block-comment opener", () => {
    // This is the exact defect, reduced: the `//` line mentions a glob path
    // that reads as `/*`, and the naive block pass swallows from there to the
    // next `*/` — taking the function below with it.
    const src = [
      "// see components/leaderboard/* for the other copies",
      "function RankBadge() { return null; }",
      "const x = 1; /* real block */",
      "function After() { return null; }",
    ].join("\n");

    // …the bug:
    expect(naiveStrip(src)).not.toMatch(/function\s+RankBadge\b/);
    // …and the fix:
    expect(stripComments(src)).toMatch(/function\s+RankBadge\b/);
    expect(stripComments(src)).toMatch(/function\s+After\b/);
    // The real block comment IS still removed — this is not "strip nothing".
    expect(stripComments(src)).not.toContain("real block");
  });

  it("does not treat a comment opener INSIDE a string literal as a comment", () => {
    const src = `const glob = "components/**/*.tsx";\nfunction Kept() {}\n`;
    const out = stripComments(src);
    expect(out).toContain('"components/**/*.tsx"');
    expect(out).toMatch(/function\s+Kept\b/);
  });

  it("does not treat `//` inside a string or a URL as a line comment", () => {
    const src = `const url = "https://example.com/x";\nfunction Kept() {}\n`;
    const out = stripComments(src);
    expect(out).toContain("https://example.com/x");
    expect(out).toMatch(/function\s+Kept\b/);
  });

  it("handles a template literal containing comment-looking text", () => {
    const src = "const t = `a /* b */ c // d`;\nfunction Kept() {}\n";
    const out = stripComments(src);
    expect(out).toContain("/* b */");
    expect(out).toMatch(/function\s+Kept\b/);
  });

  it("handles an escaped quote inside a string without losing the rest of the file", () => {
    const src = `const s = "he said \\"hi\\"";\nfunction Kept() {}\n`;
    const out = stripComments(src);
    expect(out).toMatch(/function\s+Kept\b/);
  });

  it("tolerates an UNTERMINATED block comment without throwing or hanging", () => {
    const out = stripComments("const a = 1;\n/* never closed\nconst b = 2;");
    expect(out).toContain("const a = 1;");
    expect(out).not.toContain("never closed");
  });
});
