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
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it, expect } from "vitest";
import ts from "typescript";

const ROOT = process.cwd();
const EM_DASH = "—";

/** JSX attribute names whose string value is rendered to, or read out to, a user. */
const COPY_PROPS = new Set([
  "title", "label", "placeholder", "alt", "aria-label", "aria-description",
  "description", "sub", "hint", "note", "body", "caption", "emptyText",
  "actionLabel", "subtitle", "summary", "helperText", "tooltip",
]);

/**
 * Plain object-literal property keys (NOT JSX attributes) recognized as
 * user-facing copy. Added 2026-08-15 for the LIB-MODULE GAP below.
 *
 * Deliberately a SEPARATE, much narrower set than `COPY_PROPS`, and NOT just
 * `COPY_PROPS` reused for object literals: a JSX attribute name is a strong
 * signal (it is a prop on a rendered element), but a plain object's key is a
 * much weaker one — nearly every common English word (`title`, `label`,
 * `note`, `body`, `description`) is ALSO a completely unrelated field name
 * somewhere in this codebase's business logic (a Zod schema field, a
 * pricing-plan label, a Google-Sheets cell note, an error payload). Reusing
 * COPY_PROPS wholesale here was tried first and immediately flagged over a
 * dozen unrelated pre-existing strings across `app/api/**` route Zod schemas
 * and internal `lib/` utilities — exactly the "noisy guard" trap the E-3
 * follow-up asked to avoid. `explainer` is the one name that is, in
 * practice, used ONLY for rendered copy (checked with `git grep`
 * `explainer:` across the whole repo at the time this was written).
 */
const PLAIN_OBJECT_COPY_PROPS = new Set(["explainer"]);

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

  /**
   * The DIRECT string/template value of an expression only — deliberately
   * NOT recursive into a call chain the way `recordLiterals` is. Used for
   * `PLAIN_OBJECT_COPY_PROPS`, where the key's initializer can legitimately
   * be an arbitrary expression whose name coincides with a copy-shaped key
   * for reasons that have nothing to do with rendering (e.g. a Zod
   * `.refine(fn, { message: "…" })` call sitting under an outer `title:`
   * field name) — `recordLiterals` walking all the way into that call's
   * arguments is exactly how the first version of this widening produced a
   * dozen false positives. A plain-object key is only trusted at its OWN
   * literal value.
   */
  const recordDirectLiteral = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      record(node);
    } else if (ts.isTemplateExpression(node)) {
      record(node.head);
      for (const span of node.templateSpans) record(span.literal);
    }
  };

  /**
   * A TRANSLATION CATALOGUE IS ALL COPY. `lib/i18n/en/**` holds nothing but
   * namespace objects whose every value is a sentence a user reads, so there
   * is no key or prop allowlist to apply and no false-positive class to dodge:
   * scan every string literal in the file and stop. See CATALOGUE_FILES.
   */
  if (rel.startsWith("lib/i18n/en/")) {
    recordLiterals(sf);
    return found;
  }

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) record(node);

    if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(sf);
      if (COPY_PROPS.has(name)) recordLiterals(node.initializer);
    }

    // A PLAIN object-literal property whose key is copy-shaped — e.g.
    // `{ explainer: "..." }` in lib/discord/support-link.ts, which has no
    // JSX at all. Narrower key set AND a non-recursive value check — see
    // `PLAIN_OBJECT_COPY_PROPS` and `recordDirectLiteral` above for why.
    if (ts.isPropertyAssignment(node)) {
      const keyText = node.name.getText(sf).replace(/^["']|["']$/g, "");
      if (PLAIN_OBJECT_COPY_PROPS.has(keyText)) recordDirectLiteral(node.initializer);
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

/**
 * ─── THE LIB-MODULE GAP THIS CLOSES (2026-08-15) ──────────────────────────
 * This guard only ever walked `app/` and `components/`, and only ever read
 * JSX. `lib/discord/support-link.ts` is a plain `.ts` module — no JSX
 * anywhere — whose `resolveSupportDestination()` returns plain objects that
 * `app/support/page.tsx` renders directly. Two em dashes sat in its
 * `explainer` fields, unseen, because nothing here ever looked past a
 * component file's own text.
 *
 * The fix is narrow and deliberate, not a blanket "scan every `.ts` file"
 * (that would light up log lines, error `message`/`code` payloads and
 * internal identifiers across the whole `lib/` tree — a guard that noisy
 * gets disabled the first time it cries wolf). A first version reused the
 * full `COPY_PROPS` set for plain object literals and immediately flagged a
 * dozen unrelated pre-existing strings — a Zod `.refine()` error `message`
 * sitting under an outer `title:` schema field, a Google-Sheets cell `note`,
 * a pricing-plan `label` — none of them rendered copy, all of them a common
 * English word coincidentally used as a business-logic key. So the actual
 * shape shipped is much narrower:
 *
 *   - a `.ts`/`.tsx` module under `lib/` is included ONLY when a file
 *     already in FILES (i.e. under `app/` or `components/`) imports it via
 *     a `@/lib/...` specifier — ONE hop, so it is provably "imported by
 *     rendering code" rather than an arbitrary lib file.
 *   - even then, only a `PropertyAssignment` whose key is in the SEPARATE,
 *     much narrower `PLAIN_OBJECT_COPY_PROPS` set (currently just
 *     `"explainer"` — checked with `git grep` across the whole repo to be a
 *     name used only for rendered copy) is read, and only its OWN direct
 *     literal value (`recordDirectLiteral`, not the JSX path's recursive
 *     `recordLiterals`) — so a copy-shaped key sitting above an unrelated
 *     call chain is not walked into.
 *
 * STILL OUT OF SCOPE, ON PURPOSE:
 *   - anything reached only THROUGH another lib module (no transitive
 *     import-graph walk — one hop only, so an engineering-only module
 *     re-exported by an unrelated lib file is not dragged in).
 *   - every OTHER `COPY_PROPS` name (`title`, `label`, `note`, `body`,
 *     `description`, …) on a plain object literal anywhere outside JSX —
 *     deliberately not extended to plain objects, for exactly the noise
 *     reason above. `lib/support/faqs.ts`'s `answer: [...]` arrays are
 *     user-facing copy too (and DO contain em dashes today), and
 *     `app/retry-result/page.tsx`'s `body: "…"` toast-payload object is
 *     another example — neither is caught here. Both are real, separate
 *     gaps, deliberately left for their own fix rather than bundled into
 *     this one, which is scoped to the ONE gap that was actually reported.
 *   - `worker/**`, `scripts/**`, and any lib module not reached from `app/`
 *     or `components/` at all.
 */
function importedLibModules(files: readonly string[]): string[] {
  const found = new Set<string>();
  for (const rel of files) {
    const src = readFileSync(join(ROOT, rel), "utf8");
    for (const m of src.matchAll(/from\s+["']@\/lib\/([^"']+)["']/g)) {
      for (const ext of [".ts", ".tsx"]) {
        const candidate = `lib/${m[1]}${ext}`;
        if (existsSync(join(ROOT, candidate))) {
          found.add(candidate);
          break;
        }
      }
    }
  }
  return [...found];
}

const FILES = [...collect(join(ROOT, "app")), ...collect(join(ROOT, "components"))];
const LIB_FILES = importedLibModules(FILES);

/**
 * ═══ THE TRANSLATION CATALOGUES (2026-08-27) ═══════════════════════════════
 * `lib/i18n/en/**` is where the editor surface's copy MOVES TO as it is
 * extracted for translation. That move takes every one of those strings OUT of
 * this guard's reach in two ways at once, which is exactly the kind of silent
 * coverage loss the docblock above is written against:
 *
 *   · they stop being JSX text, so the AST visitor no longer sees them;
 *   · `importedLibModules` follows only a DIRECT `@/lib/x` import from an
 *     app/components file, and a namespace file is reached transitively
 *     (`@/lib/i18n/useEditorLocale` → `./catalogue` → `./en` → `./jobs`), so
 *     the one-hop walk never lands on it either.
 *
 * A catalogue needs no key allowlist and no prop allowlist: EVERY string value
 * in one is, by construction, a sentence a user reads. That makes it the
 * strictest and simplest file class this guard has. Scanned in full.
 */
const CATALOGUE_DIR = join(ROOT, "lib", "i18n", "en");
const CATALOGUE_FILES = existsSync(CATALOGUE_DIR) ? collect(CATALOGUE_DIR) : [];

const ALL_FILES = [...FILES, ...LIB_FILES, ...CATALOGUE_FILES];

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

  it("resolves the lib modules the em-dash-in-a-.ts-file gap needs (guards the import walk)", () => {
    // A resolution walk that silently matched nothing would make the whole
    // LIB-MODULE widening vacuous — this is its own regression test.
    expect(LIB_FILES).toContain("lib/discord/support-link.ts");
  });

  it("no NEW em dash in JSX copy, user-visible props, toast messages, or an imported lib module's copy-shaped fields", () => {
    const violations: string[] = [];
    for (const rel of ALL_FILES) {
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
    for (const rel of ALL_FILES) {
      for (const literal of copyViolations(rel)) live.add(`${rel}:${literal}`);
    }
    expect([...ALLOWED].filter((k) => !live.has(k))).toEqual([]);
  });
});
