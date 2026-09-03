/**
 * RTL guard — no PHYSICAL Tailwind utility on the editor surface without a reason.
 *
 * ── THE BUG ───────────────────────────────────────────────────────────────
 * `lib/i18n/locales.ts` marks Urdu `rtl`, and `EditorDirection` puts that on
 * the document. Everything the editor sees then flips — EXCEPT the classes
 * that name a physical side. `ml-2` is two units on the LEFT in Urdu exactly
 * as in English, so the gap that sat after an icon now sits before it; `pl-9`
 * reserves room for a leading icon on the side the icon is no longer on, and
 * the icon lands on top of the text. Nothing errors, nothing looks wrong in
 * English, and the Urdu page is quietly broken.
 *
 * The logical forms — `ms/me`, `ps/pe`, `start/end`, `text-start/text-end`,
 * `border-s/border-e`, `rounded-s-…/rounded-e-…` — resolve against the
 * inherited `dir` instead, so they are correct in BOTH directions and need no
 * locale check. All of them are confirmed present in this repo's
 * tailwindcss@3.4.19 (they landed in 3.3).
 *
 * ── SCOPE IS THE EDITOR, ON PURPOSE ───────────────────────────────────────
 * `EditorDirection` wraps `/editor` and nothing else, so `/dashboard` and the
 * marketing pages are never right-to-left and their physical utilities are not
 * a defect. Widening this guard to `components/**` would be a repo-wide
 * restyle, which is not what RTL support is.
 *
 * ⚠️ SHARED CHROME IS A KNOWN HOLE. `components/layout/*` (WorkspaceShell,
 * WorkspaceSidebar, AppShellFrame) renders INSIDE `EditorDirection` but is
 * also mounted by the creator, VA, brand and community seats, so it is not
 * scanned here — changing it is a cross-seat edit, not an editor one. It is
 * recorded rather than silently omitted.
 *
 * ── THE ESCAPE HATCH IS DELIBERATE ────────────────────────────────────────
 * NOT every physical utility is a bug. An icon that must always sit on the
 * visual left, an LTR-only code block, a chart axis, a decorative rule keyed
 * to a fixed corner — those are direction-INDEPENDENT by intent, and
 * converting them would be the regression. Annotate the line with
 *
 *   // rtl-physical-ok: <why this side is fixed>
 *
 * (or the same token in a block comment on that line) and the guard skips it.
 * A future contributor gets to state an intention, not fight the test. The
 * allowlist is therefore per-line and self-documenting; there is no central
 * list to go stale.
 *
 * ⚠️ COMMENTS ARE STRIPPED BEFORE MATCHING, via the shared helper — this
 * docblock names a dozen banned classes and is documentation, not a
 * violation. The annotation scan runs on the RAW source first, precisely
 * because it lives in a comment.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";
import { stripComments } from "./strip-comments";

/** Everything under `EditorDirection` that the editor seat owns outright. */
/**
 * ⚠️ `app/become-editor` IS ON THIS LIST even though it is not under `/editor`.
 * It mounts `EditorDirection` itself (the applicant has no account, so the
 * workspace's provider cannot reach them), which means an Urdu reader gets
 * `dir="rtl"` on that page and every physical utility on it is the same
 * silent bug as on the workspace.
 */
const SCAN_ROOTS = [
  "app/editor",
  "app/become-editor",
  "components/editor",
  "components/editing",
  /**
   * ═══ THE LANDING PAGE, 2026-08-31 ═════════════════════════════════════
   *
   * `app/page.tsx` now mounts `EditorLocaleProvider` and `EditorDirection`
   * (owner: *"also have it on the landing page nav bar too to translate the
   * landing page"*), so an Urdu visitor gets `dir="rtl"` on the marketing
   * page and every physical utility on it is the same silent bug this guard
   * was written for. The three component roots come with it because the
   * landing page mounts them: `InteractiveDemo`, `EarningsFlow`,
   * `PlanEarningsBadge`, and the switcher itself in `components/i18n`.
   *
   * ⚠️ THE SCOPE NOTE ABOVE IS NARROWER THAN IT READS NOW. "the marketing
   * pages are never right-to-left" was true until this line. It is still true
   * of `/pricing`, `/dashboard` and the rest — only `/` moved.
   */
  "app/LandingClient.tsx",
  "components/landing",
  "components/pricing",
  "components/i18n",
];

const ANNOTATION = "rtl-physical-ok";

/**
 * Physical utilities that HAVE a logical counterpart. Anything else (`top-`,
 * `mx-`, `px-`, `inset-y-`) is direction-neutral and is not this guard's
 * business.
 *
 * ⚠️ THE TRAILING BOUNDARY MATTERS. Without it `rounded-l` matches
 * `rounded-lg`, which is a RADIUS SIZE and has no side at all — the first
 * draft of this guard "found" 19 false positives that way. `border-l` and
 * `rounded-l` are therefore matched as whole tokens or with a `-` suffix
 * only, and `rounded-lg`/`rounded-r`+`g` can never satisfy either.
 *
 * ⚠️ AND A SUFFIX IS REQUIRED FOR THE REST. There is no bare `left` utility —
 * it is `left-0` — so matching the bare word made this guard fail on the
 * ENGLISH SENTENCE "42 credits left" in JSX text. `ml`, `pr` and friends are
 * the same: a class with a value, or nothing.
 */
const PHYSICAL =
  /^-?(?:m[lr]|p[lr]|left|right)-[a-z0-9.[\]%/-]+$|^-?(?:border-[lr]|rounded-[lr])(?:-[a-z0-9.[\]%/-]+)?$|^text-(?:left|right)$/;

/** The logical class to reach for, quoted in the failure so nobody has to look it up. */
const LOGICAL: Record<string, string> = {
  ml: "ms",
  mr: "me",
  pl: "ps",
  pr: "pe",
  left: "start",
  right: "end",
  "border-l": "border-s",
  "border-r": "border-e",
  "rounded-l": "rounded-s",
  "rounded-r": "rounded-e",
  "text-left": "text-start",
  "text-right": "text-end",
};

function suggest(token: string): string {
  const bare = token.replace(/^-/, "");
  if (bare === "text-left" || bare === "text-right") return LOGICAL[bare];
  for (const [phys, log] of Object.entries(LOGICAL)) {
    if (bare === phys) return log;
    if (bare.startsWith(`${phys}-`)) return `${log}-${bare.slice(phys.length + 1)}`;
  }
  return "its logical equivalent";
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      // Tests assert on rendered English copy ("no open jobs right now") and
      // are never painted, so they are not part of the surface.
      if (entry === "__tests__" || entry === "node_modules") continue;
      walk(full, out);
      continue;
    }
    if (/\.tsx$/.test(entry)) out.push(full);
  }
  return out;
}

/**
 * A root may be a whole DIRECTORY or a single FILE. `app/page.tsx` is one file
 * in a directory (`app/`) that is otherwise almost entirely not right-to-left,
 * so pulling in the parent would put every marketing and creator route under a
 * guard that does not apply to them.
 */
const FILES = SCAN_ROOTS.flatMap((r) => {
  const abs = path.join(process.cwd(), r);
  return statSync(abs).isDirectory() ? walk(abs) : [abs];
});

interface Violation {
  file: string;
  line: number;
  token: string;
  suggestion: string;
  source: string;
}

function scan(file: string): Violation[] {
  const raw = readFileSync(file, "utf8");
  const rawLines = raw.split("\n");
  // The annotation lives in a comment, so it has to be read BEFORE stripping.
  const exempt = new Set(
    rawLines.flatMap((l, i) => (l.includes(ANNOTATION) ? [i] : [])),
  );
  const found: Violation[] = [];
  stripComments(raw)
    .split("\n")
    .forEach((line, i) => {
      if (exempt.has(i)) return;
      for (const token of line.split(/[\s"'`{}(),;:?=<>]+/)) {
        if (!PHYSICAL.test(token)) continue;
        found.push({
          file: path.relative(process.cwd(), file),
          line: i + 1,
          token,
          suggestion: suggest(token),
          source: rawLines[i].trim(),
        });
      }
    });
  return found;
}

describe("the editor surface flips for Urdu", () => {
  /**
   * A walker that silently finds nothing passes forever. The editor surface is
   * dozens of components; a floor well under that catches a broken SCAN_ROOTS
   * or a renamed directory without needing maintenance every time a file lands.
   */
  it("actually scanned the editor surface", () => {
    expect(FILES.length).toBeGreaterThan(30);
  });

  it("uses logical utilities, or says why not", () => {
    const violations = FILES.flatMap(scan);
    const report = violations
      .map(
        (v) =>
          `  ${v.file}:${v.line}  ${v.token}  ->  ${v.suggestion}\n      ${v.source}`,
      )
      .join("\n");
    expect(
      violations,
      violations.length === 0
        ? ""
        : `Physical Tailwind utilities on the /editor surface will NOT flip for Urdu.\n` +
            `Convert each to its logical form, or annotate the line with\n` +
            `  // ${ANNOTATION}: <why this side is fixed>\n` +
            `if the side is genuinely direction-independent.\n\n${report}\n`,
    ).toEqual([]);
  });

  /**
   * `box-shadow` has NO logical form, so the urgency rail on the editor's job
   * cards is the one leading edge a logical utility cannot flip. Its `rtl:`
   * counterpart is easy to drop in a refactor and impossible to notice in
   * English, so it gets its own assertion rather than a comment.
   */
  it("flips the job-card urgency rail with an rtl: shadow", () => {
    const src = readFileSync(
      path.join(process.cwd(), "components/editor/JobCountdown.tsx"),
      "utf8",
    );
    const ltr = src.match(/shadow-\[inset_2px_0_0_var\(--color-[a-z]+\)\]/g) ?? [];
    const rtl =
      src.match(/rtl:shadow-\[inset_-2px_0_0_var\(--color-[a-z]+\)\]/g) ?? [];
    expect(ltr.length).toBeGreaterThan(0);
    expect(rtl.length).toBe(ltr.length);
  });
});
