/**
 * Guard: every route that loads sharp ships sharp's libvips shared object.
 *
 * ═══ WHAT BROKE ════════════════════════════════════════════════════════════
 * From 2026-09-07 to 2026-10-25 every request to /api/videos/[id]/cover in
 * production died at module load, before the handler ran (744 errors from 32
 * users in Vercel's report of 2026-10-25):
 *
 *     Failed to load external module sharp-20c6a5da84e2135f:
 *     Could not load the "sharp" module using the linux-x64 runtime
 *     ERR_DLOPEN_FAILED: libvips-cpp.so.8.18.3: cannot open shared object file
 *
 * sharp 0.35 loads `@img/sharp-linux-x64/lib/sharp-linux-x64-<v>.node`, and
 * that binary links `libvips-cpp.so.<v>` out of the SIBLING package
 * `@img/sharp-libvips-linux-x64/lib/` through its ELF RPATH
 * (`$ORIGIN/../../sharp-libvips-linux-x64/lib`). Nothing `require`s the .so,
 * so the build's file trace never copies it into the function. Measured in a
 * local `next build`: the route's .nft.json listed 390 files, including the
 * .node and the libvips package's index.js and package.json, and not the
 * library. Copying exactly those 390 files into an empty directory and
 * requiring sharp there reproduces the production message word for word.
 *
 * The fix is `outputFileTracingIncludes` in next.config.ts. It is keyed by
 * ROUTE, so it only protects the routes it names: a second route that reaches
 * sharp tomorrow would ship without libvips and fail the same way, in
 * production only, because `next dev` and local tests load sharp straight from
 * node_modules where the library sits.
 *
 * ═══ WHAT THIS PINS ════════════════════════════════════════════════════════
 *   1. Every app route or page whose import graph reaches `sharp` (imports the
 *      compiler erases do not count) is matched by an include key.
 *   2. That entry names the exact libvips file the installed binding links,
 *      at the path its RPATH resolves.
 *   3. No key spells a dynamic segment as `[id]`, which Turbopack ignores.
 *   4. The lockfile keeps sharp, its linux-x64 binding and libvips HOISTED to
 *      `node_modules/@img/`, at the versions sharp asks for. If npm ever nests
 *      them, the include path points at nothing.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import ts from "typescript";
import nextConfig from "../next.config";

/** The matcher Next itself applies to these keys, not a look-alike. */
const picomatch = createRequire(import.meta.url)("next/dist/compiled/picomatch") as (
  glob: string,
  options?: { dot?: boolean; contains?: boolean },
) => (input: string) => boolean;

const ROOT = process.cwd();
const LIBVIPS_PKG = "@img/sharp-libvips-linux-x64";
const BINDING_PKG = "@img/sharp-linux-x64";

const includes = (nextConfig.outputFileTracingIncludes ?? {}) as Record<string, string[]>;

// ── The import graph ─────────────────────────────────────────────────────────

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

/**
 * Identifiers a file uses as VALUES: everything outside import declarations
 * and outside type positions, minus property names after a dot or before a
 * colon (`a.name`, `{ name: 1 }`), which are not references to a binding.
 */
function valueIdentifiers(sf: ts.SourceFile): Set<string> {
  const used = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) ||
      ts.isTypeNode(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node)
    ) {
      return;
    }
    if (ts.isIdentifier(node)) {
      const p = node.parent;
      const isPropertyName =
        (ts.isPropertyAccessExpression(p) && p.name === node) ||
        (ts.isPropertyAssignment(p) && p.name === node);
      if (!isPropertyName) used.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return used;
}

/**
 * The module specifiers a file loads at runtime, read with the TypeScript
 * parser so a glob like `app/**\/route.ts` in a docblock cannot end a comment
 * early.
 *
 * An import the compiler ERASES never reaches the bundle, so it is skipped:
 * `import type`, `export type`, and an import none of whose names is used as
 * a value. That last rule is not hypothetical. When this guard landed,
 * app/api/dashboard/route.ts imported `generateHashes` (lib/matching/hash.ts
 * -> ./utils -> sharp) and only named it in a comment; SWC dropped the import
 * and the built route's .nft.json carried no sharp at all. That dead import
 * has since been removed, but the rule stays: any such value-unused import is
 * erased the same way and must not count as a runtime edge.
 */
function runtimeSpecifiers(file: string): string[] {
  const sf = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const used = valueIdentifiers(sf);
  const specs: string[] = [];
  const visitNode = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (!clause) {
        specs.push(node.moduleSpecifier.text); // `import "x"` runs x for its effects
      } else if (!clause.isTypeOnly) {
        const named = clause.namedBindings;
        const names = [
          ...(clause.name ? [clause.name.text] : []),
          ...(named && ts.isNamespaceImport(named) ? [named.name.text] : []),
          ...(named && ts.isNamedImports(named)
            ? named.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text)
            : []),
        ];
        if (names.some((n) => used.has(n))) specs.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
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
    ts.forEachChild(node, visitNode);
  };
  visitNode(sf);
  return specs;
}

/** A local specifier to a file on disk, or null for a package import. */
function resolveLocal(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = join(dirname(from), spec);
  else return null;
  const candidates = [
    base,
    ...EXTS.map((e) => base + e),
    ...EXTS.map((e) => join(base, "index" + e)),
  ];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}

const isSharp = (spec: string) => spec === "sharp" || spec.startsWith("sharp/");

const edges = new Map<string, string[]>();
const importsSharpDirectly = new Set<string>();

function visit(file: string): void {
  if (edges.has(file)) return;
  const out: string[] = [];
  edges.set(file, out);
  for (const spec of runtimeSpecifiers(file)) {
    if (isSharp(spec)) importsSharpDirectly.add(file);
    const target = resolveLocal(file, spec);
    // A stylesheet or JSON import is a file, not code that can import sharp.
    if (target && /\.[cm]?[jt]sx?$/.test(target)) {
      out.push(target);
      visit(target);
    }
  }
}

/** Every server entry under app/ that becomes its own function. */
const ENTRY_RE = /(^|\/)(route|page)\.(ts|tsx)$/;
const ENTRY_FILES = walk(join(ROOT, "app")).filter((f) => ENTRY_RE.test(relative(ROOT, f)));
for (const f of ENTRY_FILES) visit(f);

/** Layouts are bundled into every page beneath them; they get their own check. */
const LAYOUT_FILES = walk(join(ROOT, "app")).filter((f) =>
  /(^|\/)(layout|template|default)\.(ts|tsx)$/.test(relative(ROOT, f)),
);
for (const f of LAYOUT_FILES) visit(f);

function reachesSharp(entry: string): boolean {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    if (importsSharpDirectly.has(f)) return true;
    stack.push(...(edges.get(f) ?? []));
  }
  return false;
}

/** `app/api/videos/[id]/cover/route.ts` -> `/api/videos/[id]/cover`. */
function routeOf(file: string): string {
  const segments = relative(join(ROOT, "app"), dirname(file))
    .split(sep)
    .filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@"));
  return "/" + segments.join("/");
}

/** Next matches include keys with picomatch `{ dot: true, contains: true }`. */
function keysFor(route: string): string[] {
  return Object.keys(includes).filter((key) =>
    picomatch(key, { dot: true, contains: true })(route),
  );
}

const SHARP_ROUTES = ENTRY_FILES.filter(reachesSharp).map((f) => ({
  file: relative(ROOT, f),
  route: routeOf(f),
}));

// ── The libvips file the RPATH looks for ───────────────────────────────────

type LockPkg = {
  version: string;
  os?: string[];
  cpu?: string[];
  libc?: string[];
  optionalDependencies?: Record<string, string>;
};
const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")) as {
  packages: Record<string, LockPkg>;
};

/**
 * The project-relative path of the shared object. Read from the installed
 * package's own `./binary` export when it is installed (linux-x64, i.e.
 * Vercel's build and this repo's CI box); on a Mac npm skips the package, so
 * fall back to the name sharp itself pins in its package.json.
 */
function libvipsObjectPath(): string {
  const pkgJson = join(ROOT, "node_modules", LIBVIPS_PKG, "package.json");
  if (existsSync(pkgJson)) {
    const pkg = JSON.parse(readFileSync(pkgJson, "utf8")) as {
      exports: Record<string, string>;
    };
    return join("node_modules", LIBVIPS_PKG, pkg.exports["./binary"]);
  }
  const sharpPkg = JSON.parse(
    readFileSync(join(ROOT, "node_modules", "sharp", "package.json"), "utf8"),
  ) as { config: { libvips: string } };
  const version = sharpPkg.config.libvips.replace(/[^\d.]/g, "");
  return join("node_modules", LIBVIPS_PKG, "lib", `libvips-cpp.so.${version}`);
}

describe("sharp's libvips ships with every route that loads sharp", () => {
  it("found the cover route through the import graph (guards the guard)", () => {
    // If the walker stops seeing imports, every check below passes vacuously.
    expect(ENTRY_FILES.length).toBeGreaterThan(300);
    expect(
      [...importsSharpDirectly].map((f) => relative(ROOT, f)),
    ).toContain("lib/posts/cover-crop-image.ts");
    expect(SHARP_ROUTES).toContainEqual({
      file: "app/api/videos/[id]/cover/route.ts",
      route: "/api/videos/[id]/cover",
    });
  });

  it("keeps sharp external, so it is loaded from node_modules at runtime", () => {
    expect(nextConfig.serverExternalPackages).toContain("sharp");
  });

  it.each(SHARP_ROUTES)(
    "$route ($file) has an outputFileTracingIncludes entry",
    ({ route }) => {
      expect(
        keysFor(route),
        `${route} reaches sharp but no outputFileTracingIncludes key matches it, ` +
          `so its function ships without ${LIBVIPS_PKG} and throws ERR_DLOPEN_FAILED ` +
          `in production only. Write [id] segments as * (Turbopack ignores a literal [id]).`,
      ).not.toEqual([]);
    },
  );

  it.each(SHARP_ROUTES)(
    "$route's include names the exact libvips object the binding links",
    ({ route }) => {
      // Exact, not a glob over the directory: Turbopack matches include globs
      // anywhere in a path, so `lib/**/*` also shipped next's own nested
      // libvips 8.17.3 (16.6MB) that nothing loads. The cost of exact is that a
      // sharp bump which moves libvips fails HERE until the version is updated.
      const target = "./" + libvipsObjectPath().split(sep).join("/");
      const globs = keysFor(route).flatMap((k) => includes[k]);
      expect(
        globs,
        `next.config.ts must include ${target} for ${route}; the installed sharp links that file`,
      ).toContain(target);
    },
  );

  it("no include key spells a dynamic segment as [param]", () => {
    // Measured with a Turbopack build: a literal `/api/videos/[id]/stream` key
    // added nothing to that route's trace, although Next's JS matcher (the
    // `keysFor` above) would accept it. A `*` matches under both.
    expect(Object.keys(includes).filter((k) => /\[[^\]]*\]/.test(k))).toEqual([]);
  });

  it("no layout reaches sharp (an include key per route would not cover it)", () => {
    const offenders = LAYOUT_FILES.filter(reachesSharp).map((f) => relative(ROOT, f));
    expect(
      offenders,
      "a layout is bundled into every page beneath it; extend this guard and the " +
        "include keys to that whole subtree before importing sharp there",
    ).toEqual([]);
  });

  it("the libvips shared object is on disk where the include points, when installed", () => {
    // Only meaningful on linux-x64, where npm installs the package. That is
    // Vercel's build machine, which is the only place the include is read.
    if (!existsSync(join(ROOT, "node_modules", LIBVIPS_PKG))) return;
    expect(existsSync(join(ROOT, libvipsObjectPath()))).toBe(true);
  });
});

describe("the lockfile installs sharp's linux-x64 pieces where the include looks", () => {
  const sharp = lock.packages["node_modules/sharp"];
  const binding = lock.packages[`node_modules/${BINDING_PKG}`];
  const libvips = lock.packages[`node_modules/${LIBVIPS_PKG}`];

  it("hoists the linux-x64 binding at sharp's own version", () => {
    expect(sharp, "node_modules/sharp is missing from package-lock.json").toBeTruthy();
    expect(binding, `node_modules/${BINDING_PKG} is missing from package-lock.json`).toBeTruthy();
    expect(binding.version).toBe(sharp.version);
    expect(sharp.optionalDependencies?.[BINDING_PKG]).toBe(sharp.version);
    expect(binding).toMatchObject({ os: ["linux"], cpu: ["x64"], libc: ["glibc"] });
  });

  it("hoists libvips at the version the binding links against", () => {
    expect(libvips, `node_modules/${LIBVIPS_PKG} is missing from package-lock.json`).toBeTruthy();
    expect(libvips.version).toBe(binding.optionalDependencies?.[LIBVIPS_PKG]);
    expect(libvips).toMatchObject({ os: ["linux"], cpu: ["x64"], libc: ["glibc"] });
  });
});
