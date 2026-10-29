/**
 * Guard: every route that renders an invoice PDF ships the five WOFF fonts,
 * and lib/invoice/invoice-fonts.ts finds them where the function ships them.
 *
 * ═══ WHAT BROKE ════════════════════════════════════════════════════════════
 * Same class as the sharp/libvips bug (#1862, sharp-libvips-trace-guard),
 * same build. invoice-fonts.ts resolved each font with
 * `require.resolve(source.module)`. Turbopack cannot trace a variable
 * specifier, so it compiles that call into an unconditional
 *
 *     Cannot find module as expression is too dynamic
 *
 * throw, and it traced none of the fonts. In a Vercel build, every render via
 * /api/admin/invoices/[id]/pdf and /issue therefore threw InvoiceFontError,
 * and nothing local failed: vitest and `next dev` resolve through the full
 * node_modules. Seen in the compiled chunk, not in production logs (no
 * invoice traffic in the window looked at).
 *
 * The fix has two halves and this pins both:
 *   1. invoice-fonts.ts reads `process.cwd()/node_modules/<font>` first, with
 *      `turbopackIgnore` on every cwd-rooted fs call (without it Turbopack
 *      traced the whole project into the function: 298 -> 4,763 files).
 *      Proven here by BEHAVIOUR: with module resolution throwing exactly as
 *      Turbopack's compiled stub does, the fonts still load from the cwd.
 *   2. next.config.ts `outputFileTracingIncludes` names the exact five files
 *      for every route whose import graph reaches invoice-fonts.ts.
 *
 * The sharp entry, the `[id]`-key rule and the lockfile checks belong to
 * __tests__/sharp-libvips-trace-guard.test.ts and are not repeated here.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import ts from "typescript";
import nextConfig from "../next.config";
import { INVOICE_FONT_MODULES } from "@/lib/invoice/invoice-fonts";

const ROOT = process.cwd();
const INVOICE_FONTS_FILE = join(ROOT, "lib/invoice/invoice-fonts.ts");
const includes = (nextConfig.outputFileTracingIncludes ?? {}) as Record<string, string[]>;

/** The matcher Next itself applies to include keys. */
const picomatch = createRequire(import.meta.url)("next/dist/compiled/picomatch") as (
  glob: string,
  options?: { dot?: boolean; contains?: boolean },
) => (input: string) => boolean;

// ── Which routes reach invoice-fonts.ts ─────────────────────────────────────

const EXTS = [".ts", ".tsx", ".js", ".mjs", ".cjs"];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/** Specifiers that survive compilation (type-only imports are erased). */
function runtimeSpecifiers(file: string): string[] {
  const sf = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const specs: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!node.importClause?.isTypeOnly) specs.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!node.isTypeOnly) specs.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specs;
}

function resolveLocal(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = join(dirname(from), spec);
  else return null;
  const candidates = [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => join(base, "index" + e))];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile() && /\.[cm]?[jt]sx?$/.test(c)) ?? null;
}

const edges = new Map<string, string[]>();
function edgesOf(file: string): string[] {
  let out = edges.get(file);
  if (!out) {
    out = runtimeSpecifiers(file).flatMap((s) => resolveLocal(file, s) ?? []);
    edges.set(file, out);
  }
  return out;
}

function reachesInvoiceFonts(entry: string): boolean {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length) {
    const f = stack.pop()!;
    if (f === INVOICE_FONTS_FILE) return true;
    if (seen.has(f)) continue;
    seen.add(f);
    stack.push(...edgesOf(f));
  }
  return false;
}

function routeOf(file: string): string {
  const segments = relative(join(ROOT, "app"), dirname(file))
    .split(sep)
    .filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@"));
  return "/" + segments.join("/");
}

function keysFor(route: string): string[] {
  return Object.keys(includes).filter((key) => picomatch(key, { dot: true, contains: true })(route));
}

const APP_FILES = walk(join(ROOT, "app"));
const ENTRY_FILES = APP_FILES.filter((f) => /(^|\/)(route|page)\.(ts|tsx)$/.test(relative(ROOT, f)));
const LAYOUT_FILES = APP_FILES.filter((f) => /(^|\/)(layout|template|default)\.(ts|tsx)$/.test(relative(ROOT, f)));
const FONT_ROUTES = ENTRY_FILES.filter(reachesInvoiceFonts).map((f) => ({ file: relative(ROOT, f), route: routeOf(f) }));

const EXPECTED_FILES = INVOICE_FONT_MODULES.map((m) => `./node_modules/${m}`);

describe("every route that renders an invoice ships the fonts", () => {
  it("found both invoice PDF routes through the import graph (guards the guard)", () => {
    expect(ENTRY_FILES.length).toBeGreaterThan(300);
    expect(INVOICE_FONT_MODULES).toHaveLength(5);
    expect(FONT_ROUTES).toEqual(
      expect.arrayContaining([
        { file: "app/api/admin/invoices/[id]/pdf/route.ts", route: "/api/admin/invoices/[id]/pdf" },
        { file: "app/api/admin/invoices/[id]/issue/route.ts", route: "/api/admin/invoices/[id]/issue" },
      ]),
    );
  });

  it.each(FONT_ROUTES)("$route ($file) includes exactly the five fonts invoice-fonts.ts reads", ({ route }) => {
    const keys = keysFor(route);
    expect(
      keys,
      `${route} reaches lib/invoice/invoice-fonts.ts but no outputFileTracingIncludes key matches it, ` +
        `so its function ships without the fonts and throws InvoiceFontError on Vercel only. ` +
        `Write [id] segments as *.`,
    ).not.toEqual([]);
    const shipped = new Set(keys.flatMap((k) => includes[k]));
    for (const f of EXPECTED_FILES) expect([...shipped], `${route} must include ${f}`).toContain(f);
  });

  it("every font include is an exact file that exists (no glob: Turbopack matches unanchored)", () => {
    const fontValues = Object.values(includes)
      .flat()
      .filter((v) => v.includes("@fontsource/"));
    expect(fontValues.length).toBeGreaterThan(0);
    for (const v of fontValues) {
      expect(v).not.toMatch(/[*?[\]{}!]/);
      expect(EXPECTED_FILES).toContain(v);
      expect(existsSync(join(ROOT, v)), `${v} is not installed`).toBe(true);
    }
  });

  it("no layout reaches invoice-fonts.ts (a per-route key would not cover its subtree)", () => {
    expect(LAYOUT_FILES.filter(reachesInvoiceFonts).map((f) => relative(ROOT, f))).toEqual([]);
  });
});

describe("invoice-fonts.ts finds the fonts where the function ships them", () => {
  it("hides every cwd-rooted fs call from Turbopack (else the whole project is traced)", () => {
    const src = readFileSync(INVOICE_FONTS_FILE, "utf8");
    expect(src).toContain('path.join(/*turbopackIgnore: true*/ process.cwd(), "node_modules", moduleId)');
    expect(src).toContain("stat(/*turbopackIgnore: true*/ shipped)");
    expect(src).toContain("readFile(/*turbopackIgnore: true*/ woffPath)");
  });

  describe("with module resolution failing the way Turbopack's compiled stub fails", () => {
    let scratch: string | null = null;
    afterEach(() => {
      vi.doUnmock("node:module");
      vi.restoreAllMocks();
      vi.resetModules();
      if (scratch) rmSync(scratch, { recursive: true, force: true });
      scratch = null;
    });

    it("loads all five fonts from process.cwd()/node_modules", async () => {
      // A function root holding ONLY the traced fonts, like /var/task on Vercel.
      scratch = mkdtempSync(join(tmpdir(), "invoice-fonts-root-"));
      for (const m of INVOICE_FONT_MODULES) {
        const dest = join(scratch, "node_modules", m);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(join(ROOT, "node_modules", m), dest);
      }
      const root = scratch;
      vi.spyOn(process, "cwd").mockReturnValue(root);
      const resolveCalls: string[] = [];
      vi.doMock("node:module", async (importOriginal) => {
        const real = await importOriginal<typeof import("node:module")>();
        const createRequireStub = ((url: string | URL) => {
          const r = real.createRequire(url);
          const resolve: NodeJS.RequireResolve = Object.assign(
            (id: string): never => {
              resolveCalls.push(id);
              throw new Error("Cannot find module as expression is too dynamic");
            },
            { paths: () => null },
          );
          return Object.assign(r, { resolve });
        }) as typeof real.createRequire;
        return { ...real, default: { ...real, createRequire: createRequireStub }, createRequire: createRequireStub };
      });
      vi.resetModules();
      const mod = await import("@/lib/invoice/invoice-fonts");
      const files = await mod.loadInvoiceFontFiles();
      expect(files).toHaveLength(5);
      for (const f of files) expect(existsSync(f)).toBe(true);
      expect(resolveCalls, "the shipped copy must be tried before module resolution").toEqual([]);
    });
  });
});
