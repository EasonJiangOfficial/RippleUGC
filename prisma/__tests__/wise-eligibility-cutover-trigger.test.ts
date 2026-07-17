/**
 * Static content guard for the fix-round R Wise-eligibility CUTOVER TRIGGER added to
 * migration 20260716220000_payout_settlement_provenance.
 *
 * This is a STATIC read of the migration.sql file, NOT a live migration run: it proves the
 * SQL declares the temporary trigger + function, that the trigger fires only on the
 * transition INTO CLOSED (WHEN clause), and that its stamping predicate MIRRORS the one-shot
 * backfill predicate EXACTLY. It does NOT prove `prisma migrate deploy` succeeds, nor that the
 * trigger's FOR-EACH-ROW / WHEN semantics behave as intended against a real Postgres (see the
 * run-ledger CONCERN — trigger behavior is proven only against SQL text here).
 *
 * NOTE: lives in prisma/__tests__, NOT prisma/migrations/__tests__ — `prisma migrate deploy`
 * treats every directory under prisma/migrations as a migration and fails the whole deploy
 * (P3015) on any non-migration folder.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const MIG_DIR = path.resolve(
  __dirname,
  "..",
  "migrations",
  "20260716220000_payout_settlement_provenance",
);
const sql = readFileSync(path.join(MIG_DIR, "migration.sql"), "utf8");
// Strip line comments so predicate matching never trips on prose in the comment block.
const ddl = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");
const upper = ddl.toUpperCase();

describe("fix-round R — Wise-eligibility cutover trigger (migration static guard)", () => {
  it("creates the temporary trigger tmp_wise_eligibility_cutover on PayCycle", () => {
    expect(ddl).toMatch(
      /CREATE\s+TRIGGER\s+tmp_wise_eligibility_cutover[\s\S]*?ON\s+"PayCycle"/i,
    );
  });

  it("creates the backing plpgsql function", () => {
    expect(ddl).toMatch(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+tmp_wise_eligibility_cutover_fn\s*\(\s*\)/i,
    );
    expect(upper).toContain("LANGUAGE PLPGSQL");
  });

  it("fires AFTER UPDATE, FOR EACH ROW", () => {
    expect(upper).toMatch(/AFTER\s+UPDATE\s+ON\s+"PAYCYCLE"/);
    expect(upper).toMatch(/FOR\s+EACH\s+ROW/);
  });

  it("fires ONLY on the transition INTO CLOSED (WHEN guard, not on every update)", () => {
    // WHEN (OLD.status IS DISTINCT FROM 'CLOSED' AND NEW.status = 'CLOSED')
    expect(ddl).toMatch(
      /WHEN\s*\(\s*OLD\."status"\s+IS\s+DISTINCT\s+FROM\s+'CLOSED'\s+AND\s+NEW\."status"\s*=\s*'CLOSED'\s*\)/i,
    );
    // NEGATIVE: it must not be an unconditional AFTER UPDATE with no WHEN (that would re-fire
    // on every PayCycle mutation, e.g. a later re-open→re-close, and thrash the Payment table).
    expect(upper).toContain("WHEN (");
  });

  it("stamps wiseEligibleAtClose=true with the EXACT backfill predicate (provider=WISE, status PENDING/APPROVED, guard =false)", () => {
    // The function body UPDATE must mirror the one-shot backfill predicate so an old-code close
    // during the cutover window is stamped identically to what the snapshot would have caught.
    const fnUpdate = ddl.match(
      /UPDATE\s+"Payment"[\s\S]*?SET\s+"wiseEligibleAtClose"\s*=\s*true[\s\S]*?WHERE[\s\S]*?"payCycleId"\s*=\s*NEW\."id"[\s\S]*?;/i,
    );
    expect(fnUpdate).not.toBeNull();
    const clause = fnUpdate![0];
    expect(clause).toMatch(/"provider"\s*=\s*'WISE'/i);
    expect(clause).toMatch(/"status"\s+IN\s*\(\s*'PENDING'\s*,\s*'APPROVED'\s*\)/i);
    // Idempotency guard: never re-stamp an already-true row (skips new-code closes that already
    // stamped the frozen set true inside the close tx).
    expect(clause).toMatch(/"wiseEligibleAtClose"\s*=\s*false/i);
    // Scoped to THIS cycle's rows (never a table-wide sweep on every close).
    expect(clause).toMatch(/"payCycleId"\s*=\s*NEW\."id"/i);
  });

  it("the trigger's predicate matches the one-shot backfill UPDATE's predicate (same provider + status filters)", () => {
    // Backfill UPDATE (…FROM "PayCycle"…) — the snapshot the trigger extends into the window.
    const backfill = ddl.match(
      /UPDATE\s+"Payment"\s+AS\s+p[\s\S]*?FROM\s+"PayCycle"\s+AS\s+c[\s\S]*?;/i,
    );
    expect(backfill).not.toBeNull();
    const b = backfill![0];
    expect(b).toMatch(/p\."provider"\s*=\s*'WISE'/i);
    expect(b).toMatch(/p\."status"\s+IN\s*\(\s*'PENDING'\s*,\s*'APPROVED'\s*\)/i);
    expect(b).toMatch(/p\."wiseEligibleAtClose"\s*=\s*false/i);
  });

  it("is labelled TEMPORARY with a drop instruction (no silent permanent trigger)", () => {
    // The TEMPORARY label lives in the comment block by design — Postgres has no
    // `CREATE TEMPORARY TRIGGER`, so temporariness is documented, not a DDL keyword. Assert the
    // RAW SQL (comments included), NOT the comment-stripped `upper`, or the label is invisible here.
    expect(sql.toUpperCase()).toContain("TEMPORARY");
    // The drop instruction itself is real, executable DDL (the idempotent-create guard) and must
    // survive comment-stripping — assert it against `ddl`.
    expect(ddl).toMatch(/DROP TRIGGER IF EXISTS tmp_wise_eligibility_cutover ON "PayCycle"/i);
  });

  it("contains NO destructive DDL against existing objects (additive shim only)", () => {
    expect(upper).not.toMatch(/DROP\s+TABLE/);
    expect(upper).not.toMatch(/DROP\s+COLUMN/);
    // A DROP TRIGGER IF EXISTS on our OWN new trigger name is fine (idempotent create); assert no
    // OTHER trigger/function is dropped.
    const dropTriggers = ddl.match(/DROP\s+TRIGGER[^\n;]*/gi) ?? [];
    for (const d of dropTriggers) {
      expect(d).toMatch(/tmp_wise_eligibility_cutover/i);
    }
  });

  it("RUNBOOK documents the drop step + verification query for the shim", () => {
    const runbook = readFileSync(
      path.resolve(__dirname, "..", "..", "docs", "RUNBOOK.md"),
      "utf8",
    );
    expect(runbook).toMatch(/tmp_wise_eligibility_cutover/);
    expect(runbook).toMatch(/DROP\s+TRIGGER\s+IF\s+EXISTS\s+tmp_wise_eligibility_cutover/i);
    expect(runbook).toMatch(/DROP\s+FUNCTION\s+IF\s+EXISTS\s+tmp_wise_eligibility_cutover_fn/i);
    expect(runbook).toMatch(/pg_trigger/i);
  });
});
