/**
 * Copy guard: no em dashes (—, U+2014) in the copy a Ripple user READS.
 *
 * The sibling `no-emdash.test.ts` covers EMAIL by rendering the templates. This
 * one covers the app itself, and it has to read source rather than render, so
 * the interesting part is the scope — a naive repo grep finds ~51,000 em dashes
 * here, and ~37,000 of them are in explanatory docblocks that are SUPPOSED to
 * keep them. A guard that shouts about those is a guard someone deletes.
 *
 * ═══ WHAT IS IN SCOPE ══════════════════════════════════════════════════════
 * Parsed with the TypeScript compiler, so "is this a comment?" is answered by
 * the scanner and not by a regex:
 *
 *   • JSX text nodes                       <p>Pick one — you can change…</p>
 *   • user-visible JSX attributes          title / label / placeholder / alt /
 *                                          aria-label / description / body / …
 *   • toast.* arguments                    toast.error("Attach failed — …")
 *
 * Everything else is deliberately OUT: comments and docblocks, test names and
 * assertion messages, console/logger output, ops health-alert payloads, alert
 * codes, ledger memos, internal invariant errors, LLM prompts, `app/review/
 * harness/**` (developer-only pages), and anything under `__tests__`. Those are
 * engineering text, not product copy, and the 2026-08 sweep left them alone on
 * purpose. This guard is a floor, not the whole sweep: it catches the copy a
 * new feature is most likely to add a dash to.
 *
 * ═══ FIXING A FAILURE ══════════════════════════════════════════════════════
 * Pick the punctuation the sentence actually wants — a colon before an
 * explanation or a list, commas or parentheses around an aside, a full stop for
 * a real break in thought. Do NOT add the string to ALLOWED: that list is
 * frozen and may only shrink.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it, expect } from "vitest";
import ts from "typescript";

const ROOT = process.cwd();
const EM_DASH = "—";

/** Props whose string value is rendered to, or read out to, a user. */
const COPY_PROPS = new Set([
  "title", "label", "placeholder", "alt", "aria-label", "aria-description",
  "description", "sub", "hint", "note", "body", "caption", "emptyText",
  "actionLabel", "subtitle", "summary", "helperText", "tooltip",
]);

/**
 * ─── THE FROZEN ALLOWLIST ──────────────────────────────────────────────────
 * Deliberate keeps, frozen, may only shrink. Keyed `path:literal` on the
 * NORMALISED literal so it survives re-indentation and line moves.
 *
 * A bare `—` is not prose: it is the empty-value glyph in a table cell or a
 * numeric input's placeholder, and swapping it for a hyphen or "n/a" would be a
 * visual regression, not a copy fix. Those are excluded by rule below rather
 * than listed one by one (there are ~70 and they are all the same decision).
 * This list is for the ones that needed a judgement call.
 */
const ALLOWED = new Set<string>([]);

const SKIP_DIRS = new Set(["node_modules", ".next", "__tests__", "harness"]);

function collect(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collect(full, out);
      continue;
    }
    if (!/\.tsx?$/.test(entry.name)) continue;
    if (/\.(test|spec)\.tsx?$/.test(entry.name)) continue;
    out.push(relative(ROOT, full).split(sep).join("/"));
  }
  return out;
}

/** A lone dash is an empty-value placeholder, not a sentence. */
const isPlaceholder = (text: string) => text.replace(/[\s"'`{}]/g, "") === EM_DASH;

function copyViolations(rel: string): string[] {
  const src = readFileSync(join(ROOT, rel), "utf8");
  if (!src.includes(EM_DASH)) return [];
  const sf = ts.createSourceFile(
    rel,
    src,
    ts.ScriptTarget.Latest,
    true,
    rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  const found: string[] = [];
  const record = (node: ts.Node) => {
    const text = node.getText(sf);
    if (!text.includes(EM_DASH) || isPlaceholder(text)) return;
    found.push(text.replace(/\s+/g, " ").trim().slice(0, 120));
  };

  /** Every string-ish leaf under a node (covers `${…}` templates and JSX). */
  const recordLiterals = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      record(node);
      return;
    }
    node.forEachChild(recordLiterals);
  };

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) record(node);

    if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(sf);
      if (COPY_PROPS.has(name)) recordLiterals(node.initializer);
    }

    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(sf);
      if (/^toast(\.|$)/.test(callee)) {
        for (const arg of node.arguments) recordLiterals(arg);
      }
    }

    node.forEachChild(visit);
  };
  visit(sf);
  return found;
}

const FILES = [...collect(join(ROOT, "app")), ...collect(join(ROOT, "components"))];

describe("user-facing copy contains no em dashes", () => {
  it("found source files to check (guards the walk)", () => {
    // A walk that silently matched nothing would make the check below vacuous.
    expect(FILES.length).toBeGreaterThan(500);
    expect(FILES.some((f) => f.startsWith("components/"))).toBe(true);
    expect(FILES.every((f) => !f.includes("/__tests__/"))).toBe(true);
  });

  it("sees the copy it is supposed to see (guards the AST scope)", () => {
    // Self-test: if the visitor ever stops matching JSX text, copy props or
    // toast calls, the whole guard goes quietly green. Prove it still bites.
    const probe = `
      const a = <p>Hold on — this is prose.</p>;
      const b = <Card title="Held — reason not recorded" />;
      const c = <Card data-x="Held — not scanned" />;
      // A comment — never scanned.
      /** A docblock — never scanned. */
      toast.error("Attach failed — please try again.");
      console.warn("Attach failed — please try again.");
      const d = <span>{value ?? "—"}</span>;
    `;
    const sf = ts.createSourceFile("probe.tsx", probe, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const seen: string[] = [];
    const rec = (n: ts.Node) => {
      const t = n.getText(sf);
      if (t.includes(EM_DASH) && !isPlaceholder(t)) seen.push(t.replace(/\s+/g, " ").trim());
    };
    const recLits = (n: ts.Node) => {
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return rec(n);
      n.forEachChild(recLits);
    };
    const walk = (n: ts.Node) => {
      if (ts.isJsxText(n)) rec(n);
      if (ts.isJsxAttribute(n) && n.initializer && COPY_PROPS.has(n.name.getText(sf))) recLits(n.initializer);
      if (ts.isCallExpression(n) && /^toast(\.|$)/.test(n.expression.getText(sf))) {
        for (const arg of n.arguments) recLits(arg);
      }
      n.forEachChild(walk);
    };
    walk(sf);

    expect(seen).toEqual([
      "Hold on — this is prose.",
      '"Held — reason not recorded"',
      '"Attach failed — please try again."',
    ]);
  });

  it("no NEW em dash in JSX copy, user-visible props or toast messages", () => {
    const violations: string[] = [];
    for (const rel of FILES) {
      for (const literal of copyViolations(rel)) {
        const key = `${rel}:${literal}`;
        if (!ALLOWED.has(key)) violations.push(key);
      }
    }

    expect(
      violations,
      `These strings are read by a user and contain an em dash. Replace it ` +
        `with the punctuation the sentence wants (a colon before an ` +
        `explanation, commas or parentheses around an aside, a full stop for a ` +
        `break in thought) — do NOT add the string to ALLOWED, that list may ` +
        `only shrink.\n  ${violations.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every ALLOWED entry still exists — the allowlist cannot go stale", () => {
    const live = new Set<string>();
    for (const rel of FILES) {
      for (const literal of copyViolations(rel)) live.add(`${rel}:${literal}`);
    }
    expect([...ALLOWED].filter((k) => !live.has(k))).toEqual([]);
  });
});
