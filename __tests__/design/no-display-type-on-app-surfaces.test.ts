/**
 * DISPLAY TYPE IS FOR POSTERS, NOT FOR WORKING SCREENS.
 *
 * Owner, 2026-08-28, looking at /roadmap and then at the whole app:
 *   *"On this page why is there a huge-ass bold font?"*
 *   *"if theres any surfaces with that big ass ugly bolded font fix it"*
 *
 * `app/globals.css`'s type scale defines three DISPLAY roles — `.text-display`
 * (72px), `.text-hero` (64px) and `.text-heading-1` (48px) — and its own
 * comment says they are the only classes allowed past the 590 weight ceiling
 * PRECISELY BECAUSE they are 40px and up. They are for marketing pages and for
 * the one poster empty state, not for the top of a screen someone works on.
 *
 * They leaked into working surfaces: `components/ui/PageHeader` (~29 consumers
 * at once), the signup wizard, the plan-reconcile gate, and a transactional
 * "check your email" page. Meanwhile /dashboard hand-rolls its own `<h1>` at
 * `text-heading-3` (24px), so page titles ranged 24px to 48px across the
 * product. That spread IS the inconsistency the owner keeps reporting.
 *
 * This test does not ban display type. It bans it on in-app surfaces, and
 * names the places where it is legitimate:
 *   - marketing and public pages (the landing page, the editor recruitment
 *     page, the Fable pages, legal pages) — big type is the point there;
 *   - `components/ui/EmptyState` — the spec's ONE poster moment, a dark
 *     display panel that is supposed to shout;
 *   - review harnesses, which render specimens of everything.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");

/** Display roles: 48px and up, weight 700. See app/globals.css's type scale. */
const DISPLAY_CLASS = /\btext-(display(-[12])?|hero|heading-1)\b/;

/**
 * Surfaces where display type is CORRECT, with the reason. Anything not
 * matched here is a working screen and must use `text-heading-2` (32/400) or
 * smaller for its title.
 */
const ALLOWED: ReadonlyArray<readonly [RegExp, string]> = [
  [/^components\/landing\//, "the marketing landing page"],
  [/^components\/fable\//, "the Fable product pages"],
  [/^app\/fable\//, "the Fable product pages"],
  [/^app\/editors\//, "the public editor-recruitment page"],
  [/^app\/(privacy|terms|data-deletion-status)\//, "standalone public legal pages"],
  [/^app\/marketplace\//, "the public creator marketplace"],
  [/^components\/marketplace\//, "the public creator marketplace"],
  [/^components\/ui\/EmptyState\.tsx$/, "the spec's one poster empty state"],
  [/^app\/review\/harness\//, "design specimens"],
  [/^e2e\//, "visual-test harnesses"],
  [/^app\/page\.tsx$/, "the marketing landing page"],
  [
    /^app\/LandingClient\.tsx$/,
    "THE marketing landing page. `app/page.tsx` was already allowed one line " +
      "above as 'the marketing landing page', but it is a four-line server " +
      "shell whose entire body is this client component — so the allowance " +
      "named the file with no type in it and missed the file with all of it. " +
      "That gap only surfaced when the landing stopped using ad-hoc " +
      "`text-4xl md:text-6xl` literals and started spending the named ladder " +
      "(DESIGN.md, audit B5): the hero is `display-1`, section headings are " +
      "`display-2`. A guard that forces a marketing page OFF the display scale " +
      "and onto `text-heading-2` is pointing at the wrong surface, which is " +
      "why this is a file-set fix and not a widened pattern.",
  ],
  [
    /^components\/invites\/InviteLandingCard\.tsx$/,
    "a single-letter brand MONOGRAM in an 80x80 box — a stand-in for a missing " +
      "logo, so it is a graphic, not a heading. Shrinking it would shrink a logo.",
  ],
];

const SKIP_DIRS = new Set(["node_modules", ".next", "__tests__"]);

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (name.endsWith(".tsx")) out.push(abs);
  }
  return out;
}

/**
 * Blank out every comment in a file while PRESERVING line numbers, so the scan
 * below sees only code. Necessary rather than fussy: the fix for this defect
 * left long explanatory comments that quote the very class names being banned,
 * and a naive scan flags its own documentation — which it did on the first run.
 * Handles `/* … *\/` (JSX comments included, since `{/* … *\/}` is just a block
 * comment inside braces) and `//` to end of line. Strings are left alone; a
 * class name only counts when it survives here.
 */
function stripComments(src: string): string {
  let out = "";
  let inBlock = false;
  for (let i = 0; i < src.length; i++) {
    const two = src.slice(i, i + 2);
    if (!inBlock && two === "/*") { inBlock = true; out += "  "; i++; continue; }
    if (inBlock && two === "*/") { inBlock = false; out += "  "; i++; continue; }
    if (inBlock) { out += src[i] === "\n" ? "\n" : " "; continue; }
    if (two === "//") {
      while (i < src.length && src[i] !== "\n") { out += " "; i++; }
      out += "\n";
      continue;
    }
    out += src[i];
  }
  return out;
}

/** A line that APPLIES a display class, comments already removed. */
function isLiveUsage(line: string): boolean {
  return DISPLAY_CLASS.test(line) && /className\s*=|`|"|'/.test(line);
}

describe("display type stays on display surfaces", () => {
  const offenders: string[] = [];
  for (const dir of ["app", "components"]) {
    for (const abs of walk(join(ROOT, dir))) {
      const rel = abs.slice(ROOT.length + 1);
      if (ALLOWED.some(([re]) => re.test(rel))) continue;
      const lines = stripComments(readFileSync(abs, "utf8")).split("\n");
      lines.forEach((line, i) => {
        if (isLiveUsage(line)) offenders.push(`${rel}:${i + 1}`);
      });
    }
  }

  it("no in-app surface renders a 48px+ display heading", () => {
    expect(
      offenders,
      "These apply a DISPLAY type role (48px+, weight 700) on a working screen. " +
        "app/globals.css reserves those three classes for 40px-and-up display " +
        "surfaces; a page title is not one. Use `text-heading-2` (32/400), which " +
        "is what components/ui/PageHeader and the shipped screens use.\n\n" +
        "If the surface really IS a poster (marketing, the EmptyState panel, a " +
        "harness specimen), add it to ALLOWED above WITH its reason rather than " +
        "widening the pattern.",
    ).toEqual([]);
  });

  it("the detector is not vacuously green", () => {
    // Guards the guard: EmptyState is a known, allowlisted user of display
    // type, so if this stops matching, the regex has broken and the test above
    // would pass for the wrong reason.
    const empty = stripComments(
      readFileSync(join(ROOT, "components/ui/EmptyState.tsx"), "utf8"),
    );
    expect(empty.split("\n").some(isLiveUsage)).toBe(true);
    // And a comment mentioning the class must NOT survive stripping — this is
    // the exact false positive the first run produced against its own docs.
    const commented = stripComments('{/* text-heading-1 is 48px */}');
    expect(isLiveUsage(commented)).toBe(false);
  });
});
