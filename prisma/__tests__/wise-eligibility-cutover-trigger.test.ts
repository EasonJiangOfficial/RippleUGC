/**
 * Static content guard for the fix-round R Wise-eligibility CUTOVER TRIGGER.
 *
 * REPACKAGED: the trigger + its post-install catch-up now live in a SEPARATE follow-up
 * migration `20260717000000_wise_eligibility_cutover_trigger` (NOT edited into the already
 * shippable `20260716220000_payout_settlement_provenance`, whose one-shot backfill stays put).
 * Editing an applied migration is a no-op under `prisma migrate deploy` (it only runs PENDING
 * migrations), which would leave the trigger uninstalled — codex HIGH #1. This suite proves:
 *   • the follow-up migration declares the temporary trigger + function;
 *   • the trigger fires only on the transition INTO CLOSED (WHEN clause);
 *   • its stamping predicate MIRRORS the one-shot backfill predicate (now cross-file) EXACTLY;
 *   • trigger INSTALLATION precedes the final catch-up UPDATE — the race-closing order (codex
 *     HIGH #2), and the whole thing is a bounded-lock (codex MEDIUM #3), BEGIN/COMMIT-atomic tx;
 *   • the applied `20260716220000` migration was NOT edited to carry the trigger.
 *
 * This is a STATIC read of the migration.sql files, NOT a live migration run: it does NOT prove
 * `prisma migrate deploy` succeeds, nor that the trigger's FOR-EACH-ROW / WHEN / lock semantics
 * behave as intended against a real Postgres with concurrent writers (see the run-ledger
 * CONCERN — trigger + race behavior is proven only against SQL text here).
 *
 * NOTE: lives in prisma/__tests__, NOT prisma/migrations/__tests__ — `prisma migrate deploy`
 * treats every directory under prisma/migrations as a migration and fails the whole deploy
 * (P3015) on any non-migration folder.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const PROVENANCE_DIR = path.resolve(
  __dirname,
  "..",
  "migrations",
  "20260716220000_payout_settlement_provenance",
);
const CUTOVER_DIR = path.resolve(
  __dirname,
  "..",
  "migrations",
  "20260717000000_wise_eligibility_cutover_trigger",
);

// The follow-up migration that installs the trigger + runs the catch-up.
const sql = readFileSync(path.join(CUTOVER_DIR, "migration.sql"), "utf8");
// The already-shippable provenance migration that carries the one-shot backfill.
const provenanceSql = readFileSync(path.join(PROVENANCE_DIR, "migration.sql"), "utf8");

// Strip line comments so predicate/ordering matching never trips on prose in the comment block.
const stripComments = (s: string): string =>
  s
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
const ddl = stripComments(sql); // executable cutover DDL
const upper = ddl.toUpperCase();
const provenanceDdl = stripComments(provenanceSql);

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

  it("the trigger's predicate matches the one-shot backfill UPDATE's predicate (same provider + status filters, cross-file)", () => {
    // Backfill UPDATE (…FROM "PayCycle"…) lives in the SEPARATE provenance migration now — the
    // snapshot the trigger + catch-up extend into the cutover window. Assert it there.
    const backfill = provenanceDdl.match(
      /UPDATE\s+"Payment"\s+AS\s+p[\s\S]*?FROM\s+"PayCycle"\s+AS\s+c[\s\S]*?;/i,
    );
    expect(backfill).not.toBeNull();
    const b = backfill![0];
    expect(b).toMatch(/p\."provider"\s*=\s*'WISE'/i);
    expect(b).toMatch(/p\."status"\s+IN\s*\(\s*'PENDING'\s*,\s*'APPROVED'\s*\)/i);
    expect(b).toMatch(/p\."wiseEligibleAtClose"\s*=\s*false/i);
  });

  it("installs the trigger BEFORE the final catch-up UPDATE — the race-closing order (codex HIGH #2 / proposed test 6)", () => {
    // Race closure requires: (1) function, (2) CREATE TRIGGER, (3) catch-up backfill AFTER
    // install. The catch-up is uniquely identified by its `AS p … FROM "PayCycle" AS c` shape
    // (the function body UPDATE has neither alias). If someone moves the catch-up above the
    // CREATE TRIGGER, the cutover race reopens — this assertion must go RED.
    const fnIdx = ddl.search(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+tmp_wise_eligibility_cutover_fn/i,
    );
    const triggerIdx = ddl.search(/CREATE\s+TRIGGER\s+tmp_wise_eligibility_cutover/i);
    const catchupIdx = ddl.search(
      /UPDATE\s+"Payment"\s+AS\s+p[\s\S]*?FROM\s+"PayCycle"\s+AS\s+c/i,
    );
    expect(fnIdx).toBeGreaterThanOrEqual(0);
    expect(triggerIdx).toBeGreaterThanOrEqual(0);
    expect(catchupIdx).toBeGreaterThanOrEqual(0);
    // function precedes trigger install…
    expect(fnIdx).toBeLessThan(triggerIdx);
    // …and trigger install precedes the catch-up backfill (the load-bearing order).
    expect(triggerIdx).toBeLessThan(catchupIdx);
  });

  it("bounds the CREATE TRIGGER lock (SET LOCAL lock_timeout) and wraps the migration in an explicit BEGIN/COMMIT (codex MEDIUM #3 + Postgres migrations are not auto-transactional)", () => {
    // Explicit transaction — Prisma does NOT auto-wrap Postgres migrations; also required for
    // SET LOCAL to take effect.
    expect(upper).toMatch(/^\s*BEGIN\s*;/m);
    expect(upper).toMatch(/^\s*COMMIT\s*;/m);
    // Bounded lock acquisition, scoped to this tx (SET LOCAL, not a session-level SET).
    expect(ddl).toMatch(/SET\s+LOCAL\s+lock_timeout\s*=\s*'[^']+'/i);
    // The bound must be set BEFORE the CREATE TRIGGER whose lock it guards.
    const lockIdx = ddl.search(/SET\s+LOCAL\s+lock_timeout/i);
    const triggerIdx = ddl.search(/CREATE\s+TRIGGER\s+tmp_wise_eligibility_cutover/i);
    expect(lockIdx).toBeGreaterThanOrEqual(0);
    expect(lockIdx).toBeLessThan(triggerIdx);
  });

  it("is labelled TEMPORARY with a drop instruction (no silent permanent trigger)", () => {
    // The TEMPORARY label lives in the comment block by design — Postgres has no
    // `CREATE TEMPORARY TRIGGER`, so temporariness is documented, not a DDL keyword. Assert the
    // RAW SQL (comments included), NOT the comment-stripped `ddl`, or the label is invisible here.
    expect(sql.toUpperCase()).toContain("TEMPORARY");
    // The idempotent-create guard is real, executable DDL and must survive comment-stripping.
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

  it("the applied 20260716220000 migration was NOT edited to carry the trigger (packaging split — codex HIGH #1)", () => {
    // Editing an already-applied migration is a no-op under `prisma migrate deploy`. The trigger
    // MUST live only in the follow-up migration; the provenance migration keeps ONLY its columns,
    // index, and one-shot backfill.
    expect(provenanceSql).not.toMatch(/CREATE\s+TRIGGER\s+tmp_wise_eligibility_cutover/i);
    expect(provenanceSql).not.toMatch(/tmp_wise_eligibility_cutover_fn/i);
  });

  it("RUNBOOK documents the drop step + verification query for the shim, and points at the follow-up migration", () => {
    const runbook = readFileSync(
      path.resolve(__dirname, "..", "..", "docs", "RUNBOOK.md"),
      "utf8",
    );
    expect(runbook).toMatch(/tmp_wise_eligibility_cutover/);
    expect(runbook).toMatch(/DROP\s+TRIGGER\s+IF\s+EXISTS\s+tmp_wise_eligibility_cutover/i);
    expect(runbook).toMatch(/DROP\s+FUNCTION\s+IF\s+EXISTS\s+tmp_wise_eligibility_cutover_fn/i);
    expect(runbook).toMatch(/pg_trigger/i);
    // References the follow-up migration that INSTALLS the trigger…
    expect(runbook).toMatch(/20260717000000_wise_eligibility_cutover_trigger/);
    // …and documents the bounded-lock / on-timeout retry procedure (codex MEDIUM #3).
    expect(runbook).toMatch(/lock_timeout/i);
  });
});
