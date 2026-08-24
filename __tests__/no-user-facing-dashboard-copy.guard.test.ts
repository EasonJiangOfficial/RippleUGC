/**
 * Guard: the creator's ANALYTICS surface must not SAY "Dashboard".
 *
 * Owner directive 2026-08-24: *"rename dashboard to analytics"*.
 *
 * ─── What this guard is, and is NOT ──────────────────────────────────────────
 *
 * A COPY rule, not a code rule — the same scope the "Campaigns → UGC Deals"
 * sweep used. The route is still `/dashboard`, the folder is still
 * `app/dashboard/`, the API is still `/api/dashboard/*`, the components are
 * still `DashboardPage`/`useDashboardData`, and the ~200 code comments still
 * say dashboard ON PURPOSE. Renaming any of those is a migration with real
 * risk that buys nothing that was asked for.
 *
 * It is also SCOPED to the creator analytics surface. `/brand/dashboard`,
 * `/community/dashboard`, `/editor/dashboard` and `/va/dashboard` are
 * different products with their own overview pages; the owner was looking at
 * the creator page (the one whose custom range selector prompted the same
 * message), and relabelling four other products was not asked for. A guard
 * that failed on "Dashboard" repo-wide would be red forever and deleted within
 * a week. This one can be kept green.
 *
 * So it looks only where a human reads words, in:
 *   - `app/dashboard/**`, `app/analytics/**`, `components/dashboard/**`
 * and additionally pins the two labels that name the page from outside it:
 *   - the creator sidebar nav item
 *   - the `<title>` metadata
 *
 * Static-source guard. Paths resolve from `import.meta.url`, never
 * `process.cwd()`, so a cross-worktree run audits the tree it lives in.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, it, expect } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The creator analytics surface — NOT the brand/community/editor/VA ones. */
const SCAN_ROOTS = [
  "app/dashboard",
  "app/analytics",
  "components/dashboard",
];

const SOURCE_EXT = /\.(ts|tsx)$/;

function isProductSource(path: string): boolean {
  if (!SOURCE_EXT.test(path)) return false;
  if (path.includes("/__tests__/")) return false;
  if (/\.(test|spec)\.tsx?$/.test(path)) return false;
  if (path.includes("/node_modules/")) return false;
  return true;
}

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      walk(full, out);
    } else if (isProductSource(full)) {
      out.push(full);
    }
  }
  return out;
}

const sourceFiles: readonly string[] = SCAN_ROOTS.flatMap((r) =>
  walk(join(REPO_ROOT, r)),
);

/** A line that is purely a comment carries no rendered copy. */
function isCommentLine(text: string): boolean {
  const t = text.trim();
  return (
    t.startsWith("//") ||
    t.startsWith("*") ||
    t.startsWith("/*") ||
    t.startsWith("{/*")
  );
}

/**
 * Word-boundary "dashboard", singular/plural/possessive, case-insensitive.
 *
 * A word boundary alone is NOT enough here, because unlike "campaign" the
 * word is a component-name morpheme all over this surface —
 * `LayoutDashboard`, `MemberDashboardCharts`, `DashboardWindow`. Those are
 * CODE. `(?<![A-Za-z])` rejects a preceding letter, so the identifier halves
 * of `LayoutDashboard` / `useDashboardData` never match, while the standalone
 * noun in prose does.
 */
const DASHBOARD_WORD = String.raw`(?<![A-Za-z])dashboards?(?:'s|&apos;s)?(?![A-Za-z])`;

const COPY_PATTERNS: ReadonlyArray<{
  readonly name: string;
  readonly re: RegExp;
}> = [
  {
    name: "copy-bearing prop (JSX attribute or object literal)",
    re: new RegExp(
      String.raw`\b(title|label|heading|subtitle|placeholder|description|message|eyebrow|ariaLabel|aria-label|hint|emptyState|cta|tooltip)\b\s*(?::\s*|=)["'\`][^"'\`]*` +
        DASHBOARD_WORD,
      "i",
    ),
  },
  {
    name: "toast / alert copy",
    re: new RegExp(
      String.raw`\b(toast\.(success|error|info|warning)|window\.alert|window\.confirm)\s*\(\s*["'\`][^"'\`]*` +
        DASHBOARD_WORD,
      "i",
    ),
  },
];

function markupBearing(path: string): boolean {
  return path.endsWith(".tsx") || /email/i.test(path);
}

interface Hit {
  readonly file: string;
  readonly line: number;
  readonly text: string;
  readonly kind: string;
}

/**
 * A JSX text node WRAPS — Prettier splits rendered prose across lines, so a
 * line-by-line scan misses it. (That is exactly how the UGC-deal guard let
 * four real strings through before it was strengthened.) Text nodes are
 * therefore matched against the WHOLE file.
 */
const JSX_TEXT_MULTILINE = new RegExp(
  String.raw`>((?:[^<>{}])*?` + DASHBOARD_WORD + String.raw`(?:[^<>])*?)<`,
  "gis",
);

/** Rendered prose never carries a statement separator or an arrow. */
const CODE_MARKER = /[;=]|&&|\|\||=>|`/;

/** HTML entities end in a semicolon; strip them before CODE_MARKER runs. */
function withoutEntities(run: string): string {
  return run.replace(/&(?:[a-zA-Z]+|#\d+);/g, "'");
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/^[ \t]*\/\/.*$/gm, " ");
}

function lineOf(src: string, index: number): number {
  return src.slice(0, index).split("\n").length;
}

function collect(): Hit[] {
  const hits: Hit[] = [];
  for (const file of sourceFiles) {
    const raw = readFileSync(file, "utf8");
    const rel = relative(REPO_ROOT, file);

    raw.split("\n").forEach((text, i) => {
      if (isCommentLine(text)) return;
      for (const { name, re } of COPY_PATTERNS) {
        if (re.test(text)) {
          hits.push({
            file: rel,
            line: i + 1,
            text: text.trim().slice(0, 150),
            kind: name,
          });
          return;
        }
      }
    });

    if (!markupBearing(file)) continue;
    const stripped = stripComments(raw);
    for (const m of stripped.matchAll(JSX_TEXT_MULTILINE)) {
      if (CODE_MARKER.test(withoutEntities(m[1]))) continue;
      const line = lineOf(stripped, m.index ?? 0);
      if (hits.some((h) => h.file === rel && Math.abs(h.line - line) <= 2))
        continue;
      hits.push({
        file: rel,
        line,
        text: m[1].replace(/\s+/g, " ").trim().slice(0, 150),
        kind: "JSX text node (may wrap across lines)",
      });
    }
  }
  return hits;
}

function format(hits: readonly Hit[]): string {
  return hits
    .map((h) => `  [${h.kind}]\n    ${h.file}:${h.line}\n    ${h.text}`)
    .join("\n");
}

describe("the creator analytics surface says 'Analytics', never 'Dashboard'", () => {
  it("scans a non-empty set of product source files", () => {
    // Without this, a broken walker makes every assertion below pass vacuously.
    expect(sourceFiles.length).toBeGreaterThan(10);
  });

  it("the matcher fires on prose but not on component identifiers", () => {
    const re = new RegExp(DASHBOARD_WORD, "i");
    // CODE — must stay exactly as it is.
    expect(re.test("LayoutDashboard")).toBe(false);
    expect(re.test("MemberDashboardCharts")).toBe(false);
    expect(re.test("useDashboardData")).toBe(false);
    expect(re.test("DashboardWindow")).toBe(false);
    expect(re.test("dashboardId")).toBe(false);
    // COPY — must be caught.
    expect(re.test("Back to your dashboard")).toBe(true);
    expect(re.test("Dashboard")).toBe(true);
    expect(re.test("the dashboard&apos;s range")).toBe(true);
  });

  it("catches a JSX text node even when Prettier wraps it across lines", () => {
    const wrapped =
      `<p className="x">\n  Nothing here yet. Your dashboard fills in as\n` +
      `  soon as your first post lands.\n</p>`;
    expect([...wrapped.matchAll(JSX_TEXT_MULTILINE)].length).toBeGreaterThan(0);
  });

  it("does not mistake back-to-back TypeScript generics for a text node", () => {
    const generics = "const [d, setD] = useState<Dashboard[]>([]);";
    const runs = [...generics.matchAll(JSX_TEXT_MULTILINE)].map((m) => m[1]);
    expect(runs.every((r) => CODE_MARKER.test(withoutEntities(r)))).toBe(true);
  });

  it("no user-facing copy on the creator analytics surface says 'Dashboard'", () => {
    const hits = collect();
    expect(
      hits,
      `The creator analytics surface must say "Analytics", not "Dashboard".\n` +
        `Code (routes, folders, /api/dashboard, DashboardPage, testids, ` +
        `comments) is EXEMPT and must NOT be renamed — only the words a human ` +
        `reads.\n${format(hits)}`,
    ).toEqual([]);
  });

  it("the creator sidebar nav item is labelled Analytics", () => {
    const src = readFileSync(
      join(REPO_ROOT, "components/layout/Sidebar.tsx"),
      "utf8",
    );
    // The creator row is the only nav item pointing at bare "/dashboard".
    expect(src).toContain('{ name: "Analytics", href: "/dashboard"');
    expect(src).not.toContain('{ name: "Dashboard", href: "/dashboard"');
  });

  it("the page <title> is Analytics", () => {
    const src = readFileSync(
      join(REPO_ROOT, "app/dashboard/layout.tsx"),
      "utf8",
    );
    expect(src).toContain('title: "Analytics"');
  });

  it("/analytics is a real route, not a 404", () => {
    // The other half of the "/analytics and /accounts return 404" report: the
    // nav now says Analytics, so the path a user types must land somewhere.
    expect(existsSync(join(REPO_ROOT, "app/analytics/page.tsx"))).toBe(true);
    const src = readFileSync(
      join(REPO_ROOT, "app/analytics/page.tsx"),
      "utf8",
    );
    expect(src).toContain('redirect("/dashboard")');
  });
});
