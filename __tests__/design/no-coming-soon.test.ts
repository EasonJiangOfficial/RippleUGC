/**
 * "Coming soon" is banned from every LIVE user-facing surface.
 *
 * ═══ WHY THIS GUARD EXISTS ═════════════════════════════════════════════════
 * Owner directive 2026-08-08, sent with a screenshot of the landing pipeline:
 * "in v2 remove commign soon from everything". Three separate mechanisms had
 * produced the string over time and each came back after being removed once:
 *
 *   1. a per-step `comingSoon: true` data flag on the landing workflow strip,
 *      rendered as a 9px label UNDER a green "Automated" check — the same row
 *      claiming both "included and automated" and "not available yet";
 *   2. a disabled "Schedule Post (Coming Soon)" button in PlannerSlideout,
 *      behind `!canPostForUser(...)` — a shim whose body was `return true;`,
 *      so the disabled arm was unreachable dead code that still shipped words;
 *   3. the brand payout rails, where a greyed "coming soon" pill dead-ended
 *      brands with no way forward (see components/brand/PayoutMethodSelector).
 *
 * Point-fix guards existed for (3) only, per-component. This one is derived
 * from the TREE, so a new file cannot reintroduce the string unnoticed.
 *
 * Comments are STRIPPED before matching, using the SHARED helper (a
 * hand-rolled `/\*[\s\S]*?\*\/` stripper silently eats thousands of chars of
 * real code the moment a `//` comment contains the characters that open a
 * block comment). Stripping matters here more than usual: several files
 * legitimately NAME the retired string while documenting why it must not come
 * back — PayoutMethodSelector's docblock ("Wise is LAUNCHED. There is no
 * 'coming soon' state"), lib/feature-flags.ts's history note, and the landing
 * page's own explanation. Matching raw text would punish exactly the comments
 * that keep the decision from being reversed.
 *
 * Scope is app/ + components/ — the surfaces a user can actually read.
 * lib/ and worker/ are excluded on purpose: this guard is about rendered
 * copy, and lib/ carries the historical notes.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { stripComments } from "./strip-comments";

const ROOTS = ["app", "components"];
const EXTS = [".ts", ".tsx"];

/**
 * Matches the phrase in every shape it has actually shipped in:
 *   "Coming Soon" · "coming soon" · "coming-soon" · "Coming&nbsp;Soon" ·
 *   `comingSoon` (the data flag) · a JSX-wrapped `Coming{" "}Soon`.
 * The leading \b keeps "upcoming soon"-style prose out of it.
 */
const BANNED = /\bcoming[^A-Za-z]{0,12}soon/i;

/** Fold the HTML entities that hide a space inside the phrase. */
function normalize(src: string): string {
  return src.replace(/&nbsp;|&#160;|&#xa0;/gi, " ");
}

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "node_modules" || name === ".next") continue;
      walk(full, out);
    } else if (
      EXTS.some((e) => name.endsWith(e)) &&
      !name.includes(".test.") &&
      !name.includes(".spec.")
    ) {
      out.push(full);
    }
  }
  return out;
}

const FILES = ROOTS.flatMap((r) => walk(join(process.cwd(), r)));

/**
 * ═══ THE ONE ALLOWED SURFACE, AND WHY IT IS ALLOWED ════════════════════════
 *
 * Added at the v2/catchup <- main merge (2026-08-31). The ban above is owner
 * directive 2026-08-08 — *"in v2 remove commign soon from everything"*. The
 * sidebar's greyed Editing row is a LATER and NARROWER instruction from the
 * same owner, 2026-08-31: *"put editing in the navbar and grey it out and when
 * someone clicks or hovers on it, it says coming soon"* (shipped on `main` as
 * b39221dba and merged here). A newer, specific directive beats an older,
 * general one, so this row is an exception rather than a violation.
 *
 * ⚠️ IT IS A ONE-FILE ALLOWLIST, NOT A RELAXED MATCHER, ON PURPOSE. The three
 * mechanisms named in the docblock above each came back after being removed
 * once; widening `BANNED` would re-open the door for all of them. Every other
 * file in app/ and components/ is still held to the 08-08 rule, and this entry
 * names the ONE row the owner asked for by name.
 *
 * ⚠️ WHAT IT DOES NOT COVER. The row's copy is asserted positively by
 * components/layout/__tests__/sidebar-editing-coming-soon.test.tsx, so the
 * string is still pinned somewhere — it is not merely un-checked here. If that
 * row is ever removed, DELETE THIS ENTRY rather than leaving a standing licence
 * for the phrase in the most-seen component in the product.
 */
const ALLOWED = new Set(["components/layout/Sidebar.tsx"]);

describe("no user-facing 'coming soon'", () => {
  it("scanned a plausible number of source files (guards the guard)", () => {
    // If a refactor moves the tree and this silently scans nothing, the
    // assertion below would pass vacuously. Fail loudly instead.
    expect(FILES.length).toBeGreaterThan(300);
  });

  it("the matcher fires on live code and not on prose (guards the guard)", () => {
    // A guard that cannot fail is worse than no guard, so pin both directions.
    const live = [
      'const a = <p>Coming Soon</p>;',
      'const b = "coming-soon";',
      'const c = { comingSoon: true };',
      'const d = <p>Coming&nbsp;Soon</p>;',
      'const e = <span title="Scheduling is coming soon" />;',
    ];
    for (const s of live) {
      expect(BANNED.test(normalize(stripComments(s)))).toBe(true);
    }
    const prose = [
      '// there is no "coming soon" state any more\nconst a = 1;',
      '/** Wise is LAUNCHED — never a greyed "Coming Soon" pill. */\nconst b = 2;',
      'const c = "upcoming"; const d = "soon";',
    ];
    for (const s of prose) {
      expect(BANNED.test(normalize(stripComments(s)))).toBe(false);
    }
  });

  it("no live source under app/ or components/ renders it", () => {
    const offenders = FILES.filter((f) =>
      BANNED.test(normalize(stripComments(readFileSync(f, "utf8")))),
    )
      .map((f) => f.replace(process.cwd() + "/", ""))
      .filter((f) => !ALLOWED.has(f));

    expect(offenders).toEqual([]);
  });

  it("the allowlist is not stale — every entry still contains the phrase", () => {
    // An allowlist that outlives the code it excused silently licenses the
    // phrase for a whole file. If the Editing row goes, this must fail.
    for (const rel of ALLOWED) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      expect(
        BANNED.test(normalize(stripComments(src))),
        `${rel} is allowlisted but no longer renders "coming soon" — drop it from ALLOWED`,
      ).toBe(true);
    }
  });
});
