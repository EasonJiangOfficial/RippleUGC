/**
 * THE ULTRA PLAN TIER IS DELETED. THIS TEST KEEPS IT DELETED.
 *
 * Owner spec Q17 (2026-07-30), verbatim: "For the Ultra plan that shouldn't
 * even exist. That's what I mean when I said I wanted to combine them, because
 * the Ultra legit, I just want to implement it in Pro and Max."
 *
 * ═══ WHY A TEXT GUARD WHEN THE TYPE SYSTEM ALREADY CATCHES MOST OF THIS ════
 * `PLAN_TIERS` (lib/plan-tiers.ts) omits ULTRA, so `plan === "ULTRA"` is a
 * compile error wherever the static type is `PlanTier`. That covers most of the
 * codebase and is the real enforcement.
 *
 * It does NOT cover the places that matter most. `ULTRA` is still a live label
 * in the Postgres enum (a deliberate tombstone — see `enum Plan` in
 * schema.prisma), so Prisma's generated `Plan` type still contains it. Every one
 * of these compiles clean today:
 *
 *   prisma.user.findMany({ where: { plan: "ULTRA" } })      // a raw DB filter
 *   await tx.user.update({ data: { plan: "ULTRA" } })       // resurrects a row
 *   if (user.plan === "ULTRA") { … }                        // on an unnarrowed read
 *
 * Those are exactly the reintroduction paths, and exactly the ones tsc waves
 * through. Hence a text guard.
 *
 * ═══ WHAT IS SCANNED, AND WHAT IS DELIBERATELY EXCLUDED ═══════════════════
 * Scanned: every `.ts`/`.tsx` under `lib/`, `app/`, `components/`, `worker/`.
 *
 * EXCLUDED — `__tests__` directories. Tests MUST be able to write the token: the
 * tombstone has behaviour, and that behaviour needs coverage. `effectivePlan`
 * mapping a residual `ULTRA` column value to MAX, and the admin PATCH z.enum
 * REJECTING an "ULTRA" payload, are both asserted with the literal in hand.
 * A guard that forbade it in tests would forbid testing the tombstone.
 * (This is a scope boundary, not a loophole: a test file is not runtime source,
 * and no plan gate ships from one.)
 *
 * EXCLUDED — `lib/plan-tiers.ts`, the ONE runtime file allowed to name it. It
 * owns `PRISMA_PLAN_TO_TIER`, whose `ULTRA: "MAX"` entry IS the tombstone
 * translation — the single point where a legacy column value is mapped onto a
 * real tier. Everything else in the tree reaches that behaviour through
 * `planTierFromDb`. Exactly one file, asserted below by name so the exemption
 * cannot quietly grow.
 *
 * NOT scanned: `prisma/` (the schema tombstone and the migration SQL both name
 * the label by necessity), `docs/`, and `scripts/`.
 *
 * ═══ WHAT IS MATCHED: THE STANDALONE TOKEN `ULTRA`, AND ONLY THAT ═════════
 * The pattern is `\bULTRA\b`, which is precisely how the plan enum value is
 * spelled. Because `_` is a word character, this does NOT match the
 * SCREAMING_SNAKE identifiers that merely contain the word:
 *
 *   ULTRA_LATE_BACKLOG, ULTRA_SLOT_CONFLICT, …   alert CODES persisted in the
 *                                                Alert table. Renaming them
 *                                                orphans historical rows and
 *                                                Q17 did not ask for it.
 *   ULTRA_SCRIPT_DROP                            a ScheduledPost.origin value
 *                                                persisted on real rows.
 *   STRIPE_ULTRA_PRICE_ID, RESEND_ULTRA_…        env-var names.
 *   READY_MANAGED_PAUSED_COPY                    a UI copy constant.
 *
 * That is the intended line, and it is a line about the PLAN, not about the
 * word. Q17 deleted a TIER. The managed-service feature area keeps its internal
 * name — `lib/ultra/`, `dispatchUltraPost`, and the `ultraScriptDroppedAt`
 * COLUMN — because renaming those would mean a physical column rename migration,
 * which is far riskier than the tier deletion itself and buys nothing.
 *
 * ═══ COMMENTS ARE STRIPPED FIRST, AND THAT IS THE POINT ═══════════════════
 * Same precedent as `app/__tests__/accent-token-is-not-a-text-colour.test.ts`.
 * A dozen files carry tombstone comments explaining what the ULTRA branch used
 * to do and why re-adding it would be a regression — including the two that
 * would cause a production incident if "restored"
 * (lib/va/managed-creator.ts, app/api/stripe/webhook/route.ts). A guard that
 * forbade DISCUSSING the deleted tier would force those explanations to be
 * deleted, which is the exact mechanism by which the knowledge is lost.
 *
 * The stripper is a character scanner, not a regex, because a regex stripper
 * gets `"https://…"` wrong — it treats the `//` inside a string literal as a
 * comment start and blanks the rest of the line, which could HIDE a real
 * violation sitting after a URL. False negatives are the one failure mode a
 * guard must not have, so string, template, and REGEX literals are all tracked.
 *
 * The regex case is not theoretical: `lib/email/approval-decision.ts` contains
 * `.replace(/'/g, "&#39;")`. A scanner that does not know about regex literals
 * reads that apostrophe as the start of a string and swallows everything up to
 * the next apostrophe — hundreds of lines, comment terminators included —
 * desynchronising the rest of the file. That was caught while writing this
 * guard, and it is precisely the silent-blind-spot failure the walker-floor
 * assertion below also exists to catch.
 */
import { $Enums } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";

const ROOTS = ["lib", "app", "components", "worker"] as const;
const REPO_ROOT = path.join(__dirname, "..", "..");

/** The plan enum value, as a standalone word. See the header on `_`. */
const ULTRA_PLAN_TOKEN = /\bULTRA\b/;

/**
 * Remove comments while preserving string/template literal contents.
 *
 * Deliberately a scanner: see the header. Regex-based comment stripping
 * mis-handles `//` inside a string and can blank real code.
 */
export function stripCommentsPreservingStrings(source: string): string {
  let out = "";
  let i = 0;
  const n = source.length;
  /** Last emitted non-whitespace char — decides `/` = divide vs regex literal. */
  let lastSignificant = "";

  /**
   * Standard JS lexer heuristic: a `/` opens a REGEX when the previous
   * significant token cannot end an expression. After an identifier, number,
   * `)`, or `]`, a `/` is division; after `(,=:[!&|?{};+-*%^~` or at the start
   * of input, it opens a regex.
   */
  const regexCanStartHere = () =>
    lastSignificant === "" || "(,=:[!&|?{};+-*%^~<>".includes(lastSignificant);

  while (i < n) {
    const c = source[i];
    const next = source[i + 1];

    if (c === "/" && next === "/") {
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (c === "/" && regexCanStartHere()) {
      // Regex literal — copy verbatim, honouring escapes and `[...]` classes
      // (a `/` inside a character class does NOT terminate the literal).
      out += c;
      i++;
      let inClass = false;
      while (i < n) {
        const r = source[i];
        if (r === "\\") {
          out += r + (source[i + 1] ?? "");
          i += 2;
          continue;
        }
        out += r;
        i++;
        if (r === "[") inClass = true;
        else if (r === "]") inClass = false;
        else if (r === "/" && !inClass) break;
        else if (r === "\n") break; // unterminated — fail safe, resync per line
      }
      lastSignificant = "/";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      out += c;
      i++;
      while (i < n) {
        if (source[i] === "\\") {
          out += source[i] + (source[i + 1] ?? "");
          i += 2;
          continue;
        }
        out += source[i];
        if (source[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      lastSignificant = quote;
      continue;
    }
    out += c;
    if (!/\s/.test(c)) lastSignificant = c;
    i++;
  }
  return out;
}

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * THIS FILE IS EXCLUDED FROM ITS OWN SCAN — it contains the forbidden token as
 * the executable matcher and in its own fixtures. A guard that flags itself is
 * always red, which is a guard everyone learns to ignore.
 */
const SELF = path.join(__dirname, path.basename(__filename));

/** The single runtime file permitted to name the tombstone. See the header. */
const TOMBSTONE_OWNER = path.join(REPO_ROOT, "lib", "plan-tiers.ts");

const ALL_FILES = ROOTS.flatMap((root) =>
  collectSourceFiles(path.join(REPO_ROOT, root)),
);

const FILES = ALL_FILES.filter(
  (file) =>
    file !== SELF &&
    file !== TOMBSTONE_OWNER &&
    !file.split(path.sep).includes("__tests__"),
);

describe("the ULTRA plan tier stays deleted (spec Q17)", () => {
  it("the comment stripper keeps string contents and survives URLs", () => {
    // Guards the guard. If the stripper blanked past a `//` inside a string, a
    // real violation after a URL would be invisible and this suite would go
    // green while the tier crept back in.
    const src = [
      'const url = "https://example.com/x"; const plan = "ULTRA";',
      "// a comment mentioning ULTRA is fine",
      "/* a block comment mentioning ULTRA is fine */",
    ].join("\n");
    const stripped = stripCommentsPreservingStrings(src);
    expect(stripped).toContain('"ULTRA"');
    expect(stripped).toContain("https://example.com/x");
    expect(stripped).not.toContain("a comment mentioning");
    expect(stripped).not.toContain("a block comment mentioning");
    // Exactly ONE surviving occurrence: the code literal, not the two comments.
    expect(stripped.match(/ULTRA/g)).toHaveLength(1);
  });

  it("the token pattern ignores SCREAMING_SNAKE identifiers", () => {
    // Pins the documented boundary so a future tightening of the regex is a
    // deliberate act rather than a silent one that reds out alert codes.
    expect(ULTRA_PLAN_TOKEN.test('plan === "ULTRA"')).toBe(true);
    expect(ULTRA_PLAN_TOKEN.test("{ plan: 'ULTRA' }")).toBe(true);
    expect(ULTRA_PLAN_TOKEN.test("ALERT_CODES.ULTRA_LATE_BACKLOG")).toBe(false);
    expect(ULTRA_PLAN_TOKEN.test("process.env.STRIPE_ULTRA_PRICE_ID")).toBe(
      false,
    );
    expect(ULTRA_PLAN_TOKEN.test('origin: "ULTRA_SCRIPT_DROP"')).toBe(false);
  });

  it("scans a non-trivial number of files (the walker itself is not broken)", () => {
    // Without this, a bug in the walker would make the assertion below pass
    // vacuously — a green guard that guards nothing is worse than no guard.
    // The tree held ~1900 .ts/.tsx files under these four roots at the time this
    // landed; the floor is set well below that so ordinary growth or pruning
    // never trips it, but a walker returning [] or a handful does.
    expect(FILES.length).toBeGreaterThan(800);
  });

  it("the tombstone translation is GONE — there is nothing left to translate", () => {
    // ⬅️ INVERTED 2026-08-26, NOT DELETED. This asserted that the ONE runtime
    // copy of `ULTRA: "MAX"` lived in TOMBSTONE_OWNER. Owner ruling: *"ultra
    // tier shouldn't exist anywhere"*, taken after a read-only production check
    // found the plan distribution to be MAX 170 / FREE 23 / PRO 3 / ADMIN 3 /
    // LITE 0 / **ULTRA 0** — so the value was dropped from the Postgres enum
    // and the mapping became an EXCESS KEY over a smaller enum. The guard now
    // pins the absence, which is the same protection pointed the other way: a
    // reintroduced translation is a reintroduced tier.
    const src = stripCommentsPreservingStrings(readFileSync(TOMBSTONE_OWNER, "utf8"));
    expect(src).not.toMatch(/\bULTRA\b:\s*"MAX"/);
    expect(Object.keys($Enums.Plan)).not.toContain("ULTRA");
  });

  it("no runtime source file references the ULTRA plan tier in code", () => {
    const offenders = FILES.filter((file) =>
      ULTRA_PLAN_TOKEN.test(stripCommentsPreservingStrings(readFileSync(file, "utf8"))),
    ).map((file) => path.relative(REPO_ROOT, file));

    expect(
      offenders,
      [
        "The ULTRA plan tier was deleted by owner spec Q17 — its entitlements are implemented in PRO and MAX,",
        "and the staff-fulfilment half is keyed on VaAssignment roster MEMBERSHIP (lib/va/managed-creator.ts).",
        "`ULTRA` survives ONLY as a Postgres enum tombstone, so Prisma's generated type still admits it and tsc",
        "will not stop you writing `{ plan: \"ULTRA\" }` in a query. Nothing may read or write that value.",
        "",
        "If you are re-adding a plan gate: use PRO/MAX (entitlement) or the roster (membership) — never this label.",
      ].join("\n"),
    ).toEqual([]);
  });
});
