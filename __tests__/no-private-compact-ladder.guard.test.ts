/**
 * ONE compact-number ladder, not thirty-one.
 *
 * THE BUG THIS GUARD EXISTS FOR. A hand-rolled ladder picks its unit from the
 * RAW value and rounds afterwards:
 *
 *     if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
 *     if (n >= 1_000)     return `${(n / 1_000).toFixed(1)}K`;
 *
 * 999,950 is below 1,000,000, so it takes the K branch — and `.toFixed(1)`
 * then rounds 999.95 up to a whole thousand of the unit BELOW, printing
 * "1000.0K" where "1.0M" belongs. Most copies also had no `B` tier, so
 * 999,999,950 piled up as "1000.0M". Thirty-one copies of that ladder were
 * live across this repo in August 2026, on campaign cards, post detail,
 * finances, leaderboards and the brand roster.
 *
 * THE FIX IS CENTRAL, SO THE GUARD MUST BE TOO. `formatCompactCount` in
 * `lib/format-views.ts` puts each threshold at the ROUNDING boundary
 * (`div * 0.99995`, the smallest value that rounds to 1000.0 at one decimal)
 * and carries a `B` tier. Every surface either calls it, or wraps it — see
 * `components/leaderboard/format.ts` (sign + rounding + non-finite) and
 * `app/dashboard/format.ts` (sub-1K stays on `toLocaleString()`).
 *
 * WHAT IS MATCHED. A division by a compact unit (1e3 / 1e6 / 1e9 in any
 * spelling) whose result is suffixed with K, M or B within ~90 characters.
 * That is the shape of every copy that was found, in all six spellings it
 * appeared in: template literal, string concatenation, `.replace(/\.0$/)`
 * stripping, a `fmt(value, suffix)` helper, a conditional-decimal `toFixed`,
 * and a currency-prefixed axis formatter. `formatCompactCount` itself does NOT
 * match: it divides by a table entry (`n / div`), not by a literal.
 *
 * ⚠️ IT IS A NORMALISED SCAN, NOT A LINE SCAN — same reasoning as
 * `__tests__/radius-vocabulary-guard.test.ts`. Prettier can split a ladder
 * across lines and grep would miss it, so each file is comment-stripped first
 * (prose about "1000.0K" must not trip it) and then flattened to one
 * whitespace-normalised string. The cost is line numbers: failures report
 * `file: match`.
 *
 * ⚠️ THE ALLOW-LIST IS THE POINT AND IT MUST NOT QUIETLY GROW. Each entry is a
 * DELIBERATE local ladder with a display contract `formatCompactCount` does
 * not have, and each one carries its reason here. `deliberate variants stay
 * carry-correct` below re-reads the allow-listed files and fails if the
 * evidence of correctness disappears from them, so "add it to the list" is not
 * a way to smuggle the bug back in. A new formatter belongs in
 * `lib/format-views.ts`, or wraps it. It does not belong on this list.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./design/strip-comments";

const SOURCE_DIRS = ["app", "components", "lib", "worker"];
const EXTENSIONS = [".ts", ".tsx"];

/**
 * Deliberate local ladders, `file` → why it may keep one. Every one of these
 * is ALREADY carry-correct; the exemption is from the central helper, never
 * from the rounding rule.
 */
const ALLOWED_FILES: Record<string, string> = {
  // Strips a trailing ".0" ("1M", not "1.0M") — a different display contract.
  // ⚠️ This one is NOT carry-correct and is a known outstanding defect, left
  // alone deliberately on the 2026-08-26 sweep because the portfolio brief
  // snapshots its output. See `deliberate variants stay carry-correct`.
  "lib/portfolio/live-examples.ts": "documented .0-stripping variant",
  // Carry-correct a different way: a single `999_500` cutoff chosen so the K
  // branch can never round up into a full thousand. No B tier (Discord digests
  // never show billions).
  "lib/community/discord-digest.ts": "999_500 cutoff, not a unit ladder",
  "lib/community/digest-card-image.ts": "999_500 cutoff, not a unit ladder",
  // Conditional decimals: exact multiples print "1M", everything else "1.5M".
  // Carry fixed in place at the rounding boundary.
  "components/accounts/AccountsContent.tsx": "conditional-decimal contract",
  // Strips a trailing ".0" like live-examples, but carry-fixed in place.
  "lib/planner/reference-video.ts": ".0-stripping picker-tile contract",
};

/** Every spelling of a compact unit divisor, longest alternative first. */
const UNIT =
  "1_000_000_000|1000000000|1e9|1_000_000|1000000|1e6|1_000|1000|1e3";

/** `/ <unit>` … a K/M/B suffix within ~90 chars. */
const LADDER = new RegExp(
  `\\/ ?(?:${UNIT})\\b[\\s\\S]{0,90}?(?:\\}|["'])([KMB])["'\`]`,
  "g",
);

export function compactLadders(src: string): string[] {
  const flat = stripComments(src).replace(/\s+/g, " ");
  return [...flat.matchAll(LADDER)].map((m) => m[0].trim());
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      return entry === "__tests__" || entry === "node_modules"
        ? []
        : sourceFiles(path);
    }
    return EXTENSIONS.some((ext) => path.endsWith(ext)) &&
      !path.includes(".test.")
      ? [path]
      : [];
  });
}

describe("no private compact-number ladder", () => {
  it("catches a reintroduced ladder in every spelling it has shipped in", () => {
    // Each of these IS the verbatim shape of a copy that was live in this repo.
    for (const reintroduced of [
      "if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;",
      'if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";',
      'if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\\.0$/, "")}K`;',
      'if (v >= 1_000_000_000) return fmt(v / 1_000_000_000, "B");',
      "return `${(value / 1_000).toFixed(value % 1_000 === 0 ? 0 : 1)}K`;",
      "if (abs >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;",
      "if (n >= 1000000) return `${(n/1000000).toFixed(1)}M`;",
      // …and across a prettier line break, which a line-based grep cannot see.
      "if (n >= 1_000_000)\n  return `${(n / 1_000_000).toFixed(\n    1,\n  )}M`;",
    ]) {
      expect(compactLadders(reintroduced)).not.toEqual([]);
    }
  });

  it("does not fire on the central helper or its sanctioned wrappers", () => {
    for (const clean of [
      // formatCompactCount divides by a TABLE entry, never by a literal.
      "for (const { div, suffix } of COMPACT_UNITS) { if (n >= div * 0.99995) return `${(n / div).toFixed(1)}${suffix}`; }",
      // The two worked-example wrappers.
      'return `${v < 0 ? "-" : ""}${formatCompactCount(Math.round(Math.abs(v)))}`;',
      "if (n < 1_000) return n.toLocaleString(); return formatCompactCount(n);",
      // Prose about the bug is prose.
      "// a private ladder printed `${(n / 1_000_000).toFixed(1)}M` for 999,950",
      "/* if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`; */",
      // Unrelated divisions that happen to sit near a capital letter.
      "const seconds = ms / 1000; return `${seconds}s`;",
      "if (bytes >= 1_000_000) return `${(bytes / 1_048_576).toFixed(1)} MB`;",
    ]) {
      expect(compactLadders(clean)).toEqual([]);
    }
  });

  it("no source file outside the allow-list rolls its own ladder", () => {
    const offenders: string[] = [];
    for (const dir of SOURCE_DIRS) {
      for (const file of sourceFiles(dir)) {
        if (file in ALLOWED_FILES) continue;
        for (const match of compactLadders(readFileSync(file, "utf8"))) {
          offenders.push(`${file}: ${match}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("deliberate variants stay carry-correct, and the list cannot rot", () => {
    // Every allow-listed file must still exist AND still contain a ladder —
    // otherwise the entry is dead and belongs deleted, not carried forward.
    for (const file of Object.keys(ALLOWED_FILES)) {
      expect(compactLadders(readFileSync(file, "utf8")), file).not.toEqual([]);
    }
    // The carry-correct ones must keep the evidence of their correctness: a
    // rounding-boundary threshold, or the 999_500 cutoff that does the same job.
    for (const file of [
      "lib/community/discord-digest.ts",
      "lib/community/digest-card-image.ts",
      "components/accounts/AccountsContent.tsx",
      "lib/planner/reference-video.ts",
    ]) {
      const src = readFileSync(file, "utf8");
      expect(/0\.99995|999_500|999500/.test(src), file).toBe(true);
    }
  });
});
