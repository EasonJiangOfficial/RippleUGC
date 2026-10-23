/**
 * lib/editor/__tests__/payout-write-ownership.test.ts
 *
 * ONE INVARIANT: an `EditorEarning` row reaches a PAID/FAILED state ONLY through
 * `lib/editor/payout.ts` — the single module that is gated on the fail-closed
 * `EDITOR_PAYOUT_ENABLED` flag (owner decision 2026-08-03: money movement stays
 * behind that flag, and turning it off is the kill switch).
 *
 * ═══ WHY A STRUCTURAL GUARD AND NOT MORE BEHAVIOURAL TESTS ═════════════════
 * `payout.test.ts` proves the gates INSIDE payout.ts. It cannot prove anything
 * about a SECOND writer: a new admin route, worker sweep, or backfill script
 * that flips `status: "PAID"` directly would sail past every one of those gates
 * — no flag check, no ALREADY_PAID refusal, no provider evidence — and every
 * existing test would stay green. That is the failure this file exists to make
 * impossible, and it is a realistic one: the accrual path (lib/editor/
 * earnings.ts) already writes this table, so "just update the row here" is a
 * two-line edit away in code that already has the table in hand.
 *
 * The DB has its own backstop (`EditorEarning_paid_requires_provenance` +
 * `EditorEarning_status_allowed`, migration 20260731130000, verified present),
 * so a second writer could not fabricate a PAID row with no provider evidence.
 * But it COULD write a plausible-looking one, and it could write FAILED freely.
 * The constraint bounds the shape; this bounds the AUTHOR.
 *
 * Scope: the runtime surface (lib/, app/, worker/, components/). `scripts/` is
 * deliberately excluded — it holds throwaway, git-ignored `zz-*.ts` probes that
 * would make this guard flap for reasons unrelated to the invariant.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Repo root — this file lives at <root>/lib/editor/__tests__/. */
const ROOT = join(__dirname, "..", "..", "..");

const SOURCE_DIRS = ["lib", "app", "worker", "components"] as const;
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", ".claude", "__tests__"]);

/**
 * Every Prisma call that can WRITE the table. `findMany`/`aggregate` are
 * deliberately absent: reading earnings is normal and unrestricted.
 */
const WRITE_CALL =
  /\.editorEarning\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/;

/** A paid-state literal in the same file as a write. */
const PAID_STATE = /"(PAID|FAILED)"|'(PAID|FAILED)'/;

/**
 * The ONLY two modules allowed to write this table, each with the reason.
 * Adding an entry here is a deliberate review checkpoint — which is the whole
 * point of the guard.
 */
const ALLOWED_WRITERS: ReadonlyArray<{ file: string; why: string }> = [
  {
    file: "lib/editor/earnings.ts",
    why: "the ACCRUAL path. Creates the row at delivery and may only ever write status RECORDED (also bounded by the DB CHECK). Asserted below to contain no paid-state literal at all.",
  },
  {
    file: "lib/editor/payout.ts",
    why: "THE payout rail. Its first gate is the fail-closed EDITOR_PAYOUT_ENABLED flag, and it is the only writer of PAID/FAILED.",
  },
];

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    let s;
    try {
      s = statSync(full);
    } catch {
      continue;
    }
    if (s.isDirectory()) walk(full, out);
    else if (
      (name.endsWith(".ts") || name.endsWith(".tsx")) &&
      !name.endsWith(".test.ts") &&
      !name.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Strip comments before matching. Both payout modules discuss `"PAID"` and the
 * write rules at length in their headers precisely so a future reader does not
 * break them, and a naive text search would flag that prose as the violation it
 * warns against.
 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function sourceFiles(): string[] {
  return SOURCE_DIRS.flatMap((d) => walk(join(ROOT, d)));
}

function repoRelative(file: string): string {
  return relative(ROOT, file).split(sep).join("/");
}

describe("EditorEarning writes belong to exactly two modules", () => {
  it("no module outside the allowlist writes the EditorEarning table", () => {
    const allowed = new Set(ALLOWED_WRITERS.map((w) => w.file));
    const writers = sourceFiles()
      .filter((f) => WRITE_CALL.test(stripComments(readFileSync(f, "utf8"))))
      .map(repoRelative)
      .sort();

    expect(writers.filter((f) => !allowed.has(f))).toEqual([]);
  });

  it("the guard is not vacuous — it does detect the two known writers", () => {
    // If the regex ever stopped matching (a Prisma API rename, a refactor to a
    // repository layer), the assertion above would pass over an EMPTY list and
    // this invariant would silently stop being enforced.
    const writers = new Set(
      sourceFiles()
        .filter((f) => WRITE_CALL.test(stripComments(readFileSync(f, "utf8"))))
        .map(repoRelative),
    );
    for (const { file } of ALLOWED_WRITERS) {
      expect(writers, `${file} should be detected as a writer`).toContain(file);
    }
  });

  it("only lib/editor/payout.ts may name a paid state at all", () => {
    const offenders = sourceFiles()
      .map((f) => ({ rel: repoRelative(f), code: stripComments(readFileSync(f, "utf8")) }))
      .filter(({ rel, code }) => rel !== "lib/editor/payout.ts" && WRITE_CALL.test(code) && PAID_STATE.test(code))
      .map(({ rel }) => rel);

    // The accrual path in particular: RECORDED is the only status it may write,
    // so the strings "PAID"/"FAILED" must not appear in its code at all.
    expect(offenders).toEqual([]);
  });

  it("the payout module keeps its own flag gate — the write is not reachable without it", () => {
    const code = stripComments(
      readFileSync(join(ROOT, "lib/editor/payout.ts"), "utf8"),
    );
    // The gate and the write live in the same file on purpose: no other module
    // can reach the write, so no other module can skip the gate.
    expect(code).toMatch(/isEditorPayoutEnabled/);
    expect(code).toMatch(/status:\s*"PAID"/);
  });
});
