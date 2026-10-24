/**
 * Copy guard: nothing a user reads still refers to the earnings questionnaire.
 *
 * Owner, 2026-10-23: *"remove the typeform from everywhere"*. /pricing/decide
 * used to print "Based on the numbers you gave us on <date>. Update them" over
 * the cards, and "You've answered these before..." over the re-asked form. The
 * questionnaire is unmounted, so those sentences must not survive anywhere.
 *
 * Source is parsed with the TypeScript compiler and only string literals,
 * template text and JSX text are read, so comments and docblocks that explain
 * the history are out of scope. Tests and the dev-only review harness are out.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it, expect } from "vitest";
import ts from "typescript";

const ROOT = process.cwd();
const BANNED = [/numbers you gave us/i, /answered these before/i];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = relative(ROOT, full).split(sep).join("/");
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      if (rel === "app/review/harness") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function visibleText(file: string): string[] {
  const src = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const texts: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      texts.push(node.text);
    } else if (ts.isJsxText(node)) {
      texts.push(node.getText());
    } else if (ts.isJsxElement(node)) {
      // Adjacent JSX text split by an expression ("Based on {x}") is still one
      // sentence to the reader, so the element's own text runs are joined too.
      texts.push(
        node.children
          .filter(ts.isJsxText)
          .map((c) => c.getText())
          .join(" "),
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return texts.map((t) => t.replace(/\s+/g, " "));
}

describe("no questionnaire copy is left on any user-facing surface", () => {
  const files = ["app", "components", "lib"].flatMap((d) => walk(join(ROOT, d)));

  it("scans a real tree", () => {
    expect(files.length).toBeGreaterThan(500);
  });

  it('"Based on the numbers you gave us" and "You\'ve answered these before" are gone', () => {
    const hits: string[] = [];
    for (const file of files) {
      for (const text of visibleText(file)) {
        if (BANNED.some((re) => re.test(text))) {
          hits.push(`${relative(ROOT, file)}: ${text.trim().slice(0, 100)}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
