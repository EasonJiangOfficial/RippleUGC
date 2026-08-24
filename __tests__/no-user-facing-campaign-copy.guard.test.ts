/**
 * Repo-wide guard: the UI must not SAY "campaign".
 *
 * Owner directive: "relabel campaigns across the ui on every surface to UGC
 * Deals and every plural or singular version of it."
 *
 * ─── What this guard is, and is NOT ──────────────────────────────────────────
 *
 * This is a COPY rule, not a code rule. The same owner also said: "when I say
 * campaign vs ugc deal I use them interchangeably." The Prisma model, the
 * /api/campaigns routes, the campaignId fields, the "campaign" discriminator
 * values, the data-testids and the ~850 code comments all still say campaign
 * ON PURPOSE — renaming them is a migration with real risk and buys nothing
 * that was asked for.
 *
 * So this guard deliberately looks ONLY where a human reads words:
 *   - JSX text nodes
 *   - TEMPLATE LITERALS that read as prose (see below)
 *   - copy-bearing props: title / label / heading / placeholder / description /
 *     message / eyebrow / ariaLabel / aria-label / hint / emptyState / subtitle
 *   - toast.success / toast.error / toast.info / toast.warning arguments
 *
 * ─── WHY TEMPLATE LITERALS ARE SCANNED FROM RAW SOURCE ───────────────────────
 *
 * Until 2026-08-24 this guard read JSX TEXT NODES only, and the text-node regex
 * excludes `{` and `}` by construction — so copy built with a template literal
 * inside a JSX expression container was invisible to it. That is EVERY
 * component that interpolates a count, which is most copy carrying a number.
 * `components/dashboard/HiddenCampaignDisclosure.tsx` said "campaigns" three
 * times, shipped in PR #1484, was extended once more, and the guard stayed
 * green through both.
 *
 * Same reasoning as __tests__/design/opacity-modifier-on-var-is-dead-css.test.ts:
 * a guard that only walks JSX attributes calls assembled strings clean. So
 * template literals are read out of the raw source instead.
 *
 * The precision problem is that most template literals in this repo are URLs
 * (`/api/campaigns/${id}`) and console messages, and `\bcampaigns\b` matches
 * those too. Rather than maintain a list of exempt shapes, the matcher asks for
 * PROSE: the word must be preceded by whitespace and followed by a sentence
 * terminator. `/api/campaigns/`, `views-by-campaign?`, `[campaign] sync…` and
 * `Campaigns API error:` all fail that on the raw source; a sentence passes it.
 * Measured over the whole repo the day it was written: 89 template literals
 * contain the word, 3 are prose, and all 3 are real violations.
 * and NOT at identifiers, imports, URLs, query params, className, data-testid,
 * htmlFor, id, key, or comments.
 *
 * A guard that failed on the word "campaign" anywhere would be red forever and
 * deleted within a week. This one can be kept green.
 *
 * Static-source guard, matching the repo convention
 * (app/__tests__/landing-no-ultra-tier.test.ts). Paths resolve from
 * `import.meta.url`, never `process.cwd()`, so a cross-worktree run audits the
 * tree the guard actually lives in.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, it, expect } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Product source roots that can render copy to a human. */
const SCAN_ROOTS = ["app", "components", "lib"];

const SOURCE_EXT = /\.(ts|tsx)$/;

function isProductSource(path: string): boolean {
  if (!SOURCE_EXT.test(path)) return false;
  if (path.includes("/__tests__/")) return false;
  if (/\.(test|spec)\.tsx?$/.test(path)) return false;
  if (path.includes("/node_modules/")) return false;
  // /review/harness/* are internal visual-regression harnesses, not product
  // surfaces. They deliberately print real file paths ("app/campaigns/[id]/
  // page.tsx") as on-screen labels, which is a path, not product copy.
  if (path.includes("/review/harness/")) return false;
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
 * Copy-bearing contexts. Each pattern must capture a string that a human reads.
 *
 * `campaign` is matched case-insensitively with a word boundary, so
 * "campaignId", "campaignName" and "subCampaigns" (identifiers) do NOT match —
 * only the standalone product noun and its plural/possessive.
 */
const CAMPAIGN_WORD = String.raw`\bcampaigns?(?:'s)?\b`;

const COPY_PATTERNS: ReadonlyArray<{ readonly name: string; readonly re: RegExp }> = [
  {
    name: "copy-bearing prop (JSX attribute or object literal)",
    // title="… campaign …"  |  label: "… campaign …"
    // A JSX attribute never has spaces around `=` (title="…"), while an object
    // literal always uses a colon (label: "…"). Requiring one of those two exact
    // shapes keeps a plain default parameter — `message = "…"` on an internal
    // Error subclass, which the API translates to a neutral 4xx and never shows
    // a user — from being mistaken for rendered copy.
    re: new RegExp(
      String.raw`\b(title|label|heading|subtitle|placeholder|description|message|eyebrow|ariaLabel|aria-label|hint|emptyState|cta|tooltip)\b\s*(?::\s*|=)["'\`][^"'\`]*` +
        CAMPAIGN_WORD,
      "i",
    ),
  },
  {
    name: "toast / alert copy",
    re: new RegExp(
      String.raw`\b(toast\.(success|error|info|warning)|window\.alert|window\.confirm)\s*\(\s*["'\`][^"'\`]*` +
        CAMPAIGN_WORD,
      "i",
    ),
  },
];

/** Files that can legitimately contain HTML/JSX markup. */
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
 * A JSX text node WRAPS. Prettier splits rendered prose across lines, so
 *
 *     <p className="...">
 *       It&rsquo;s just you on this campaign so far. Peer comparisons
 *       appear as more creators join.
 *     </p>
 *
 * has no line containing both ">" and "<". A line-by-line scan misses it
 * entirely — this guard did, and shipped one real miss because of it. So text
 * nodes are matched against the WHOLE file, not line by line.
 */
const JSX_TEXT_MULTILINE = new RegExp(
  String.raw`>((?:[^<>{}])*?` + CAMPAIGN_WORD + String.raw`(?:[^<>])*?)<`,
  "gis",
);

/**
 * The whole-file scan pairs a ">" with a later "<", which in a .tsx file also
 * pairs the CLOSING bracket of one generic with the OPENING bracket of the next:
 *
 *     const [campaigns, setCampaigns] = useState<Row[]>([]);
 *      …           ^ captured run ^                 …
 *
 * That run is code, not prose. Rendered copy never contains a statement
 * separator, an assignment, or a boolean operator, so those tokens are a
 * reliable "this is source, not sentence" signal.
 */
const CODE_MARKER = /[;=]|&&|\|\||=>|`/;

/**
 * HTML entities END IN A SEMICOLON (`&apos;` `&rsquo;` `&ldquo;`), and rendered
 * copy is full of them. Without stripping them first, CODE_MARKER reads that
 * semicolon as a statement separator and throws away exactly the well-typeset
 * prose this guard exists to catch.
 */
function withoutEntities(run: string): string {
  return run.replace(/&(?:[a-zA-Z]+|#\d+);/g, "'");
}

/** Strip comments so commented-out markup cannot trip the whole-file scan. */
function stripComments(src: string): string {
  return src
    // Replace a block comment with its OWN newlines, not a single space —
    // collapsing them would shift every line number after it and make the
    // guard point at innocent code.
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/^[ \t]*\/\/.*$/gm, " ");
}

/**
 * PROSE-shaped occurrence of the product noun: whitespace before it, a sentence
 * terminator after it. This is what separates copy from the URLs and log lines
 * that make up almost every other template literal in the repo — see the module
 * docstring. Deliberately NOT the same matcher as CAMPAIGN_WORD: that one runs
 * against contexts already known to be copy, this one has to establish it.
 */
const CAMPAIGN_IN_PROSE = /\s(?:campaigns?(?:'s)?)(?=[\s.,!?)]|$)/i;

/**
 * Every template literal in `src`, with each `${...}` interpolation replaced by
 * a space so only the QUASI text (the parts a human reads verbatim) is matched.
 * Hand-scanned rather than regexed: interpolations nest, and a non-greedy regex
 * stops at the first `}` inside one.
 */
function templateQuasis(src: string): Array<{ start: number; text: string }> {
  const out: Array<{ start: number; text: string }> = [];
  for (let i = 0; i < src.length; i++) {
    if (src[i] !== "`") continue;
    let depth = 0;
    let text = "";
    let j = i + 1;
    for (; j < src.length; j++) {
      const c = src[j];
      if (c === "\\") {
        j++;
        continue;
      }
      if (depth === 0 && c === "`") break;
      if (depth === 0 && c === "$" && src[j + 1] === "{") {
        depth = 1;
        j++;
        text += " ";
        continue;
      }
      if (depth > 0) {
        if (c === "{") depth++;
        else if (c === "}") depth--;
        continue;
      }
      text += c;
    }
    out.push({ start: i, text });
    i = j;
  }
  return out;
}

/**
 * KNOWN GAPS — copy this guard CAN see and that is still wrong.
 *
 * One entry only, and it is not a permanent exemption: the file lives under
 * components/dashboard/, which was owned by another in-flight change on the day
 * the guard was widened, and its wording is pinned by
 * components/dashboard/__tests__/hidden-campaign-disclosure.test.tsx, so the
 * copy fix is its own diff. Tracked as its own ticket.
 *
 * The entry is SELF-CLEANING: the test below fails if an allowlisted file has
 * stopped violating, so fixing the copy forces the entry out rather than
 * leaving a dead exemption that quietly covers the next regression.
 */
const KNOWN_TEMPLATE_COPY_GAPS: readonly string[] = [
  "components/dashboard/HiddenCampaignDisclosure.tsx",
];

function lineOf(src: string, index: number): number {
  return src.slice(0, index).split("\n").length;
}

function collect(): Hit[] {
  const hits: Hit[] = [];
  for (const file of sourceFiles) {
    const raw = readFileSync(file, "utf8");
    const rel = relative(REPO_ROOT, file);

    // 1. Line-scoped patterns: props and toasts always sit on one line.
    raw.split("\n").forEach((text, i) => {
      if (isCommentLine(text)) return;
      for (const { name, re } of COPY_PATTERNS) {
        if (re.test(text)) {
          hits.push({ file: rel, line: i + 1, text: text.trim().slice(0, 150), kind: name });
          return;
        }
      }
    });

    if (!markupBearing(file)) continue;
    const stripped = stripComments(raw);

    // 2. Template literals that read as prose. The JSX text-node regex below
    //    excludes `{` and `}`, so copy built this way was invisible to it.
    for (const t of templateQuasis(stripped)) {
      if (!CAMPAIGN_IN_PROSE.test(t.text)) continue;
      hits.push({
        file: rel,
        line: lineOf(stripped, t.start),
        text: t.text.replace(/\s+/g, " ").trim().slice(0, 150),
        kind: "template literal (prose)",
      });
    }

    // 3. Whole-file scan for wrapped JSX/HTML text nodes. Only in files that
    //    actually carry markup: in a plain .ts file the ">…campaigns…<" shape
    //    is a TypeScript generic — `>(orgId: string, campaigns: T[]): Promise<T[]>`
    //    — not copy.
    for (const m of stripped.matchAll(JSX_TEXT_MULTILINE)) {
      if (CODE_MARKER.test(withoutEntities(m[1]))) continue;
      const line = lineOf(stripped, m.index ?? 0);
      if (hits.some((h) => h.file === rel && Math.abs(h.line - line) <= 2)) continue;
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

describe("the UI says 'UGC Deal', never 'campaign'", () => {
  it("scans a non-empty set of product source files", () => {
    // Without this, a broken walker makes every assertion below pass vacuously.
    expect(sourceFiles.length).toBeGreaterThan(400);
  });

  it("the word-boundary matcher does not fire on identifiers", () => {
    // Guards the guard: campaignId/campaignName are CODE and must stay.
    const wordRe = new RegExp(CAMPAIGN_WORD, "i");
    expect(wordRe.test("campaignId")).toBe(false);
    expect(wordRe.test("campaignName")).toBe(false);
    expect(wordRe.test("setCampaignId")).toBe(false);
    // …but it does fire on the product noun in prose.
    expect(wordRe.test("Delete this campaign")).toBe(true);
    expect(wordRe.test("No campaigns yet")).toBe(true);
    expect(wordRe.test("the campaign's budget")).toBe(true);
  });

  it("does not mistake back-to-back TypeScript generics for a text node", () => {
    // `useState<Row[]>([])` closes one generic and opens the next, so the raw
    // regex pairs them. CODE_MARKER is what rejects the run.
    const generics =
      "const [rows, setRows] = useState<Row[]>([]);\n" +
      "const [campaigns, setCampaigns] = useState<Deal[]>([]);";
    const runs = [...generics.matchAll(JSX_TEXT_MULTILINE)].map((m) => m[1]);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every((r) => CODE_MARKER.test(withoutEntities(r)))).toBe(true);
    // Real prose carries none of those tokens …
    expect(CODE_MARKER.test("It is just you on this campaign so far")).toBe(false);
    // … and an HTML entity's semicolon must not be read as one.
    expect(CODE_MARKER.test("Rename creators&apos; campaigns")).toBe(true);
    expect(CODE_MARKER.test(withoutEntities("Rename creators&apos; campaigns"))).toBe(false);
  });

  it("catches a JSX text node even when Prettier wraps it across lines", () => {
    // The exact shape this guard originally missed.
    const wrapped = `<p className="x">\n  It is just you on this campaign so far. Peer\n  comparisons appear later.\n</p>`;
    expect([...wrapped.matchAll(JSX_TEXT_MULTILINE)].length).toBeGreaterThan(0);
  });

  it("a TypeScript generic in a .ts file is not mistaken for a JSX text node", () => {
    // This DOES match the raw ">…campaigns…<" shape …
    const generic = ">(orgId: string, campaigns: T[]): Promise<T[]> {";
    expect([...generic.matchAll(JSX_TEXT_MULTILINE)].length).toBeGreaterThan(0);
    // … so the file-type gate, not the regex, is what must reject it.
    expect(markupBearing("lib/community/session-scope.ts")).toBe(false);
    expect(markupBearing("components/campaigns/CampaignsPageContent.tsx")).toBe(true);
    expect(markupBearing("lib/brand-invite-email.ts")).toBe(true);
  });

  it("the prose matcher separates copy from URLs and log lines", () => {
    // Guards the guard: these are the shapes that make up almost every other
    // template literal in the repo, and none of them is copy.
    expect(CAMPAIGN_IN_PROSE.test("/api/admin/campaigns/")).toBe(false);
    expect(CAMPAIGN_IN_PROSE.test("/api/dashboard/views-by-campaign?")).toBe(false);
    expect(CAMPAIGN_IN_PROSE.test("[campaign] sync-from-pfm returned")).toBe(false);
    expect(CAMPAIGN_IN_PROSE.test("Campaigns API error: ")).toBe(false);
    // …and it still fires on a sentence a human reads.
    expect(CAMPAIGN_IN_PROSE.test("counts your organisation's campaigns.")).toBe(true);
    expect(CAMPAIGN_IN_PROSE.test(" 3 campaigns owned by another org")).toBe(true);
  });

  it("template-literal copy inside a JSX expression container is scanned", () => {
    // The exact blind spot this scan closes: the JSX text-node regex excludes
    // `{` and `}`, so it can never see this shape.
    const container = "<Note>{`Showing 3 campaigns only.`}</Note>";
    expect([...container.matchAll(JSX_TEXT_MULTILINE)]).toEqual([]);
    const quasis = templateQuasis(container);
    expect(quasis.some((q) => CAMPAIGN_IN_PROSE.test(q.text))).toBe(true);
  });

  it("every known gap still violates (a fixed file must lose its entry)", () => {
    const stale = KNOWN_TEMPLATE_COPY_GAPS.filter(
      (f) => !collect().some((h) => h.file === f),
    );
    expect(
      stale,
      `These files are allowlisted in KNOWN_TEMPLATE_COPY_GAPS but no longer ` +
        `violate. Delete their entries — a dead exemption silently covers the ` +
        `next regression.`,
    ).toEqual([]);
  });

  it("no user-facing copy string says 'campaign'", () => {
    const hits = collect().filter(
      (h) => !KNOWN_TEMPLATE_COPY_GAPS.includes(h.file),
    );
    expect(
      hits,
      `User-facing copy must say "UGC Deal", not "campaign".\n` +
        `Code (identifiers, routes, campaignId, testids, comments) is EXEMPT and ` +
        `must not be renamed — only the words a human reads.\n${format(hits)}`,
    ).toEqual([]);
  });
});
