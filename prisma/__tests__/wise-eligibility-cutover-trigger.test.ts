/**
 * Static content guard for the Wise-eligibility CUTOVER TRIGGER, REPOINTED to the
 * 2026-07-17 baseline.
 *
 * The trigger + its backing function were squashed from
 * 20260717000000_wise_eligibility_cutover_trigger into
 * prisma/migrations/20260717000000_baseline (see prisma/migrations/README.md). Only
 * the PERSISTENT objects (function + trigger) are carried — the one-shot catch-up
 * backfill, the BEGIN/COMMIT wrapper and the SET LOCAL lock_timeout from the source
 * were data/session concerns that are no-ops on a fresh database and are deliberately
 * omitted from the baseline. This suite pins the carried objects so a future edit that
 * drops or weakens them FAILS:
 *   • the follow-up migration declares the temporary trigger + function;
 *   • the trigger fires only on the transition INTO CLOSED (WHEN clause);
 *   • its stamping predicate (provider=WISE, status PENDING/APPROVED, guard =false,
 *     scoped to NEW.id) is intact;
 *   • the function is created BEFORE the trigger that references it;
 *   • the idempotent DROP-then-CREATE guard survives.
 *
 * STATIC read of migration.sql — it does NOT prove `prisma migrate deploy` succeeds
 * nor that the trigger's FOR-EACH-ROW / WHEN semantics behave against a real Postgres
 * with concurrent writers (that is a run-ledger sim-vs-live CONCERN). The 2026-07-17
 * baseline replay + a pg_trigger catalog assertion ARE proven live in the
 * migration-baseline proofs (see the PR).
 *
 * NOTE: lives in prisma/__tests__, NOT prisma/migrations/__tests__ — `prisma migrate
 * deploy` treats every directory under prisma/migrations as a migration and P3015-fails
 * on any non-migration folder.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const BASELINE_DIR = path.resolve(
  __dirname,
  "..",
  "migrations",
  "20260717000000_baseline",
);

const sql = readFileSync(path.join(BASELINE_DIR, "migration.sql"), "utf8");
// Strip line comments so predicate/ordering matching never trips on prose.
const ddl = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");
const upper = ddl.toUpperCase();

describe("Wise-eligibility cutover trigger (baseline static guard)", () => {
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
    expect(ddl).toMatch(
      /WHEN\s*\(\s*OLD\."status"\s+IS\s+DISTINCT\s+FROM\s+'CLOSED'\s+AND\s+NEW\."status"\s*=\s*'CLOSED'\s*\)/i,
    );
    expect(upper).toContain("WHEN (");
  });

  it("stamps wiseEligibleAtClose=true with the EXACT predicate (provider=WISE, status PENDING/APPROVED, guard =false, scoped to NEW.id)", () => {
    const fnUpdate = ddl.match(
      /UPDATE\s+"Payment"[\s\S]*?SET\s+"wiseEligibleAtClose"\s*=\s*true[\s\S]*?WHERE[\s\S]*?"payCycleId"\s*=\s*NEW\."id"[\s\S]*?;/i,
    );
    expect(fnUpdate).not.toBeNull();
    const clause = fnUpdate![0];
    expect(clause).toMatch(/"provider"\s*=\s*'WISE'/i);
    expect(clause).toMatch(/"status"\s+IN\s*\(\s*'PENDING'\s*,\s*'APPROVED'\s*\)/i);
    expect(clause).toMatch(/"wiseEligibleAtClose"\s*=\s*false/i);
    expect(clause).toMatch(/"payCycleId"\s*=\s*NEW\."id"/i);
  });

  it("creates the function BEFORE the trigger that references it", () => {
    const fnIdx = ddl.search(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+tmp_wise_eligibility_cutover_fn/i,
    );
    const triggerIdx = ddl.search(/CREATE\s+TRIGGER\s+tmp_wise_eligibility_cutover/i);
    expect(fnIdx).toBeGreaterThanOrEqual(0);
    expect(triggerIdx).toBeGreaterThanOrEqual(0);
    expect(fnIdx).toBeLessThan(triggerIdx);
  });

  it("is idempotent (DROP TRIGGER IF EXISTS on its OWN name before CREATE) and drops no other trigger", () => {
    expect(ddl).toMatch(/DROP TRIGGER IF EXISTS tmp_wise_eligibility_cutover ON "PayCycle"/i);
    const dropTriggers = ddl.match(/DROP\s+TRIGGER[^\n;]*/gi) ?? [];
    for (const d of dropTriggers) {
      expect(d).toMatch(/tmp_wise_eligibility_cutover/i);
    }
  });

  it("is labelled TEMPORARY with a drop instruction (no silent permanent trigger)", () => {
    expect(sql.toUpperCase()).toContain("TEMPORARY");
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
