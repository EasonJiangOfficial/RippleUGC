/**
 * Guard: no product surface may render a NATIVE <select>.
 *
 * Owner, 2026-10-29: "the selector ui and the popup for selection is defualt,
 * it hsould look like the other ones across the ui for dropdown", then "the ui
 * need to match". A native <select> opens the browser's own popup, which
 * ignores every theme token we own. The sweep moved every site to
 * `components/ui/SelectField.tsx` (the shadcn/Radix Select the planner and
 * composer use). This tripwire stops the next native one from landing.
 *
 * Allowed, by path rule only:
 *   - app/review/harness/**  (visual-test harness pages, not product UI)
 *   - e2e/**                 (never scanned: outside app/ and components/)
 *   - test files: anything under __tests__/ or named *.test.* / *.spec.*,
 *     which includes the SelectField fixture components/ui/__tests__/SelectField.test.tsx
 *
 * Comments are stripped first (newlines kept, so file:line stays right),
 * because many files explain in prose why they no longer use a <select>.
 * Paths come from import.meta.url, never process.cwd(), so a cross-worktree
 * `vitest --root` run audits THIS tree.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, it, expect } from "vitest";
import { walkFiles } from "./helpers/walk-files";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCAN_ROOTS = ["app", "components"];

function isScanned(rel: string): boolean {
  if (!/\.(ts|tsx)$/.test(rel)) return false;
  if (rel.startsWith("app/review/harness/")) return false;
  if (rel.includes("/__tests__/")) return false;
  if (/\.(test|spec)\.tsx?$/.test(rel)) return false;
  return true;
}

/** Blank out comments but keep every newline, so line numbers survive. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, "");
}

const JSX_SELECT = /<select(?=[\s>/]|$)/;

/** 1-based line numbers of every JSX `<select` in this source. */
function nativeSelectLines(src: string): number[] {
  return stripComments(src)
    .split("\n")
    .flatMap((line, i) => (JSX_SELECT.test(line) ? [i + 1] : []));
}

const files = SCAN_ROOTS.flatMap((r) => walkFiles(join(REPO_ROOT, r)))
  .map((f) => relative(REPO_ROOT, f))
  .filter((f) => !f.includes("node_modules/") && isScanned(f));

describe("no native <select> in product UI", () => {
  it("scans a plausible number of files", () => {
    // A broken walker would make the real check pass vacuously.
    expect(files.length).toBeGreaterThan(500);
    expect(files).toContain("components/ui/SelectField.tsx");
  });

  it("catches every JSX spelling and ignores prose", () => {
    expect(nativeSelectLines(`<select value={x}>`)).toEqual([1]);
    expect(nativeSelectLines(`a\n  <select\n    id="x"\n  >`)).toEqual([2]);
    expect(nativeSelectLines(`<select/>`)).toEqual([1]);
    expect(nativeSelectLines(`/** was a <select> */\n// <select>\n{/* <select> */}`)).toEqual([]);
    expect(nativeSelectLines(`<SelectField value="a" />`)).toEqual([]);
    expect(nativeSelectLines(`<selectedItem />`)).toEqual([]);
  });

  it("applies the allowlist by path rule only", () => {
    expect(isScanned("app/review/harness/x/Page.tsx")).toBe(false);
    expect(isScanned("components/ui/__tests__/SelectField.test.tsx")).toBe(false);
    expect(isScanned("components/x/Thing.test.tsx")).toBe(false);
    expect(isScanned("app/admin/page.tsx")).toBe(true);
    expect(isScanned("components/review/Thing.tsx")).toBe(true);
  });

  it("renders no native <select> outside the allowlist", () => {
    const offenders = files.flatMap((f) =>
      nativeSelectLines(readFileSync(join(REPO_ROOT, f), "utf8")).map((l) => `${f}:${l}`),
    );
    expect(
      offenders,
      `A native <select> opens the browser's own popup and ignores our theme. ` +
        `Use <SelectField> from components/ui/SelectField.tsx.\nOffenders:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });
});
