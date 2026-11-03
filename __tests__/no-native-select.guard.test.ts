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
 * How: every scanned file is parsed with the TypeScript compiler API, and the
 * syntax tree is walked. Reported, with file:line:
 *   - a JSX opening or self-closing element whose tag name is exactly `select`
 *   - createElement("select"), bare or as a property (React.createElement)
 * A parser knows strings and comments, so accept="video/*" or "https://…"
 * cannot hide real code, and prose in a comment is never reported. (The old
 * regex comment-stripper had both blind spots.)
 *
 * Scanned: app/**, components/**, lib/** — .ts/.tsx/.js/.jsx.
 * Not scanned:
 *   - portfolio-scaffold/: a standalone Astro site the portfolio worker copies
 *     and deploys per creator. It is not the RippleUGC app, it does not load
 *     our theme tokens, and it cannot import SelectField.
 *   - e2e/** (outside the scan roots).
 * Allowed, by path rule only:
 *   - app/review/harness/**  (visual-test harness pages, not product UI)
 *   - test code: anything under __tests__/ or named *.test.* / *.spec.*,
 *     which includes the SelectField fixture components/ui/__tests__/SelectField.test.tsx
 *
 * Out of scope: dynamic tags. `const T = "select"; <T />` or
 * createElement(tag) with a variable cannot be resolved statically, so this
 * guard does not catch them. Code review must.
 *
 * Paths come from import.meta.url, never process.cwd(), so a cross-worktree
 * `vitest --root` run audits THIS tree.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, it, expect } from "vitest";
import { walkFiles } from "./helpers/walk-files";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCAN_ROOTS = ["app", "components", "lib"];
const SELECT_FIELD_FIXTURE = "components/ui/__tests__/SelectField.test.tsx";

function isScanned(rel: string): boolean {
  if (!/\.(ts|tsx|js|jsx)$/.test(rel)) return false;
  if (rel.endsWith(".d.ts")) return false;
  if (rel === SELECT_FIELD_FIXTURE) return false;
  if (rel.startsWith("app/review/harness/")) return false;
  if (rel.includes("/__tests__/")) return false;
  if (/\.(test|spec)\.[jt]sx?$/.test(rel)) return false;
  return true;
}

function scriptKind(fileName: string): ts.ScriptKind {
  if (fileName.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (fileName.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (fileName.endsWith(".js")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function isCreateElementSelect(node: ts.CallExpression): boolean {
  const callee = node.expression;
  const name = ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : null;
  const first = node.arguments[0];
  return (
    name === "createElement" &&
    first !== undefined &&
    ts.isStringLiteralLike(first) &&
    first.text === "select"
  );
}

/** 1-based line numbers of every native select this source renders. */
function nativeSelectLines(src: string, fileName = "x.tsx"): number[] {
  const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true, scriptKind(fileName));
  const lines: number[] = [];
  const visit = (node: ts.Node) => {
    const hit =
      ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        ts.isIdentifier(node.tagName) &&
        node.tagName.text === "select") ||
      (ts.isCallExpression(node) && isCreateElementSelect(node));
    if (hit) lines.push(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return lines;
}

const files = SCAN_ROOTS.flatMap((r) => walkFiles(join(REPO_ROOT, r)))
  .map((f) => relative(REPO_ROOT, f))
  .filter((f) => !f.includes("node_modules/") && isScanned(f));

describe("no native <select> in product UI", () => {
  it("scans a plausible number of files", () => {
    // A broken walker would make the real check pass vacuously.
    expect(files.length).toBeGreaterThan(500);
    expect(files).toContain("components/ui/SelectField.tsx");
    expect(files.some((f) => f.startsWith("lib/"))).toBe(true);
  });

  it("catches every JSX spelling and ignores prose", () => {
    expect(nativeSelectLines(`const a = <select value={x}></select>;`)).toEqual([1]);
    expect(nativeSelectLines(`const a = 1;\nconst b = (\n  <select\n    id="x"\n  ></select>\n);`)).toEqual([3]);
    expect(nativeSelectLines(`const a = <select />;`)).toEqual([1]);
    expect(
      nativeSelectLines(`/** was a <select> */\n// <select>\nconst a = <div>{/* <select> */}</div>;`),
    ).toEqual([]);
    expect(nativeSelectLines(`const a = <SelectField value="a" />;`)).toEqual([]);
    expect(nativeSelectLines(`const a = <selectedItem />;`)).toEqual([]);
    expect(nativeSelectLines(`const s = "<select>";`)).toEqual([]);
  });

  it("closes the old regex blind spots", () => {
    // A glob inside a string opened a fake /* comment and blanked the rest.
    expect(
      nativeSelectLines(
        `const a = (\n  <div>\n    <input accept="video/*" />\n    <select value={v}></select>\n  </div>\n);\nconst z = 1; /* real */`,
      ),
    ).toEqual([4]);
    // "//" inside a URL string blanked the rest of the line.
    expect(nativeSelectLines(`const a = <a href="https://x.y"><select value={v} /></a>;`)).toEqual([1]);
    expect(nativeSelectLines(`React.createElement("select", { value: v });`)).toEqual([1]);
    expect(nativeSelectLines(`createElement('select');`)).toEqual([1]);
    expect(nativeSelectLines(`React.createElement("div", null, "select");`)).toEqual([]);
    expect(nativeSelectLines(`export const A = () => <select />;`, "x.jsx")).toEqual([1]);
    expect(nativeSelectLines(`export const A = () => <select />;`, "x.js")).toEqual([1]);
    // A real comment that mentions the tag is not code.
    expect(nativeSelectLines(`/* the old <select value={v}> */\nconst a = 1;`)).toEqual([]);
  });

  it("applies the allowlist by path rule only", () => {
    expect(isScanned("app/review/harness/x/Page.tsx")).toBe(false);
    expect(isScanned(SELECT_FIELD_FIXTURE)).toBe(false);
    expect(isScanned("components/x/Thing.test.tsx")).toBe(false);
    expect(isScanned("lib/x/thing.spec.js")).toBe(false);
    expect(isScanned("lib/__tests__/x.ts")).toBe(false);
    expect(isScanned("app/admin/page.tsx")).toBe(true);
    expect(isScanned("components/review/Thing.tsx")).toBe(true);
    expect(isScanned("components/review/Thing.jsx")).toBe(true);
    expect(isScanned("lib/x/thing.js")).toBe(true);
  });

  it("renders no native <select> outside the allowlist", () => {
    const offenders = files.flatMap((f) =>
      nativeSelectLines(readFileSync(join(REPO_ROOT, f), "utf8"), f).map((l) => `${f}:${l}`),
    );
    expect(
      offenders,
      `A native <select> opens the browser's own popup and ignores our theme. ` +
        `Use <SelectField> from components/ui/SelectField.tsx.\nOffenders:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });
});
