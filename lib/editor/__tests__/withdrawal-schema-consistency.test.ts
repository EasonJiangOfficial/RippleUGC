/**
 * lib/editor/__tests__/withdrawal-schema-consistency.test.ts
 *
 * THE APPLICATION'S FLOOR AND THE DATABASE'S FLOOR MUST BE THE SAME NUMBER.
 *
 * Owner, 2026-08-09: "minimum threshold is 10 credits". That figure is written
 * down TWICE on purpose — once in `EDITOR_WITHDRAWAL_MINIMUM_CENTS` (so the
 * refusal can name the shortfall) and once as a CHECK constraint (so a script,
 * a future second writer, or a handler bug cannot walk past it). Two sources of
 * truth is exactly the shape that drifts, so this file pins them together.
 *
 * ⚠️ WHY IT IS NOT "JUST READ ONE FROM THE OTHER": a CHECK constraint cannot
 * call TypeScript, and a migration is FROZEN once applied — re-deriving the SQL
 * from a constant would silently rewrite history the next time the constant
 * moved. The right answer is two literals and a test that they agree, which is
 * what this is.
 *
 * ⚠️ THE MIGRATION IS *WRITTEN, NOT APPLIED* (no database in this worktree), so
 * this reads the SQL statically — the same discipline as
 * prisma/__tests__/rls-new-table-guard.test.ts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  EDITOR_WITHDRAWAL_CANCELLED_STATUS,
  EDITOR_WITHDRAWAL_COMMITTED_STATUSES,
  EDITOR_WITHDRAWAL_MINIMUM_CENTS,
  EDITOR_WITHDRAWAL_MINIMUM_CREDITS,
  EDITOR_WITHDRAWAL_OPEN_STATUS,
  EDITOR_WITHDRAWAL_SETTLED_STATUS,
} from "../withdrawal";

const MIGRATIONS_DIR = path.resolve(__dirname, "..", "..", "..", "prisma", "migrations");

/**
 * The migration DERIVED from the tree by its label, not hard-coded by
 * timestamp — a rename or a re-timestamp during review must not make this guard
 * silently scan nothing.
 */
function withdrawalMigrationSql(): string {
  const dir = readdirSync(MIGRATIONS_DIR).find((name) =>
    name.includes("editor_payout_destination_and_withdrawal_requests"),
  );
  if (!dir) throw new Error("the editor-withdrawal migration is missing");
  return readFileSync(path.join(MIGRATIONS_DIR, dir, "migration.sql"), "utf8");
}

/**
 * ⚠️ STRIP `--` COMMENTS BEFORE MATCHING. The migration's header explains at
 * length WHY it does not widen `EditorEarning_status_allowed` and why the PAID
 * flip is impossible under the existing constraints — and a naive text search
 * flags that prose as the violation it warns against. (That exact bug has bitten
 * this repo four times; `payout.test.ts` and `payout-write-ownership.test.ts`
 * both strip comments for the same reason.)
 */
function statements(): string {
  return withdrawalMigrationSql().replace(/^\s*--.*$/gm, "");
}

describe("the owner's 10-credit floor is the same number in both places", () => {
  const sql = statements();

  it("is 10 credits = 1000 cents in the application", () => {
    expect(EDITOR_WITHDRAWAL_MINIMUM_CREDITS).toBe(10);
    expect(EDITOR_WITHDRAWAL_MINIMUM_CENTS).toBe(1000);
  });

  it("the DB CHECK enforces the SAME figure", () => {
    // A floor that only exists in a handler is a floor a script walks past.
    const match = sql.match(/"amountCents"\s*>=\s*(\d+)/);
    expect(match, "the migration must carry an amountCents minimum CHECK").not.toBeNull();
    expect(Number(match![1])).toBe(EDITOR_WITHDRAWAL_MINIMUM_CENTS);
  });

  it("the CHECK is named, so a later migration can find and replace it", () => {
    expect(sql).toContain("EditorWithdrawalRequest_meets_minimum");
  });
});

describe("the status vocabulary agrees with the DB CHECK", () => {
  const sql = statements();

  it("the three application statuses are exactly the three the CHECK allows", () => {
    const match = sql.match(
      /EditorWithdrawalRequest_status_allowed"?\s*[\s\S]*?CHECK\s*\(\s*"status"\s*IN\s*\(([^)]*)\)/,
    );
    expect(match, "the status CHECK must exist").not.toBeNull();
    const allowed = match![1]
      .split(",")
      .map((s) => s.trim().replace(/^'|'$/g, ""))
      .sort();
    expect(allowed).toEqual(
      [
        EDITOR_WITHDRAWAL_OPEN_STATUS,
        EDITOR_WITHDRAWAL_SETTLED_STATUS,
        EDITOR_WITHDRAWAL_CANCELLED_STATUS,
      ].sort(),
    );
  });

  it("⛔ does NOT reuse EditorEarning's PAID/FAILED words", () => {
    // `EditorEarning.PAID` means "a provider accepted a send and the row carries
    // its reference" (EditorEarning_paid_requires_provenance). A hand-made
    // PayPal payment is a different claim with different evidence. Sharing the
    // word would invite a future reader to join the two tables and conclude the
    // earnings had provenance they do not have.
    for (const status of [
      EDITOR_WITHDRAWAL_OPEN_STATUS,
      EDITOR_WITHDRAWAL_SETTLED_STATUS,
      EDITOR_WITHDRAWAL_CANCELLED_STATUS,
    ]) {
      expect(status).not.toBe("PAID");
      expect(status).not.toBe("FAILED");
      expect(status).not.toBe("RECORDED");
    }
  });

  it("SETTLED is committed forever; CANCELLED releases", () => {
    // The whole double-request defence: a settled amount stays subtracted from
    // the derived balance, so money the owner has already PayPal'd can never be
    // asked for again.
    expect([...EDITOR_WITHDRAWAL_COMMITTED_STATUSES]).toContain(
      EDITOR_WITHDRAWAL_SETTLED_STATUS,
    );
    expect([...EDITOR_WITHDRAWAL_COMMITTED_STATUSES]).toContain(
      EDITOR_WITHDRAWAL_OPEN_STATUS,
    );
    expect([...EDITOR_WITHDRAWAL_COMMITTED_STATUSES]).not.toContain(
      EDITOR_WITHDRAWAL_CANCELLED_STATUS,
    );
  });
});

describe("ONE OPEN REQUEST PER EDITOR is a DATABASE guarantee", () => {
  const sql = statements();

  it("a PARTIAL UNIQUE INDEX exists on (editorUserId) WHERE status = 'REQUESTED'", () => {
    // ⚠️ THE POINT OF THE WHOLE FEATURE. Two clicks land in two request threads;
    // both read "no open request"; only this index stops the second insert.
    // Without it the owner is EMAILED TWICE for the same money and pays it
    // twice BY HAND — a double payment with no reconciler watching, because the
    // duplicate moved out of the code and into a person.
    //
    // ⛔ AND SINCE 2026-08-28 IT IS THE *ONLY* DOUBLE-SPEND GUARD. The owner
    // asked that a request stop reducing the editor's balance until he approves
    // it, so `getEditorWithdrawalSummary` now subtracts SETTLED amounts only
    // (see `withdrawal.ts`). With no subtraction to hold the line, "at most one
    // open row per editor" IS the invariant: N open rows would each be measured
    // against a balance none of them reduces. Dropping this index without
    // restoring the subtraction is a double-spend, not a relaxation.
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX[^;]*"EditorWithdrawalRequest_one_open_per_editor_idx"[\s\S]*?\("editorUserId"\)[\s\S]*?WHERE "status" = 'REQUESTED'/,
    );
  });

  it("⛔ the balance derivation subtracts SETTLED ONLY, and leans on this index", () => {
    // The paired half of the guard above, read from the source so a silent
    // revert to `status: { in: [...] }` (which would re-hide an editor's money)
    // or a widening back to REQUESTED is caught here rather than in production.
    const src = readFileSync(
      path.resolve(__dirname, "..", "withdrawal.ts"),
      "utf8",
    );
    const aggregate = src.slice(src.indexOf("client.editorWithdrawalRequest.aggregate"));
    const call = aggregate.slice(0, aggregate.indexOf("}),"));
    expect(call).toContain("status: EDITOR_WITHDRAWAL_SETTLED_STATUS");
    expect(call).not.toContain("EDITOR_WITHDRAWAL_COMMITTED_STATUSES");
    // Non-vacuity: the constant it must NOT use still exists and still names
    // both statuses, because the admin payout rail reads it.
    expect([...EDITOR_WITHDRAWAL_COMMITTED_STATUSES]).toContain(
      EDITOR_WITHDRAWAL_OPEN_STATUS,
    );
  });

  it("it is PARTIAL — settled/cancelled history must accumulate freely", () => {
    // A non-partial unique index would let an editor withdraw exactly ONCE,
    // ever. The `WHERE` is what makes this a concurrency guard rather than a
    // lifetime cap.
    const idx = sql.slice(
      sql.indexOf("EditorWithdrawalRequest_one_open_per_editor_idx"),
    );
    expect(idx.slice(0, idx.indexOf(";"))).toContain("WHERE");
  });
});

describe("the destination columns are bounded at the database too", () => {
  const sql = statements();

  it("neither table may hold a blank ciphertext or a blank mask", () => {
    // A blank ciphertext would decrypt-throw on a money destination; a blank
    // mask would render as "no address set" beside a request that has one.
    expect(sql).toContain("EditorPayoutAccount_destination_present");
    expect(sql).toContain("EditorWithdrawalRequest_destination_present");
  });

  it("a terminal request must carry its timestamp, and an open one must not", () => {
    expect(sql).toContain("EditorWithdrawalRequest_terminal_requires_timestamp");
  });

  it("⛔ the migration does NOT touch EditorEarning at all", () => {
    // This lane introduces no fourth EditorEarning status and smuggles no value
    // past `EditorEarning_status_allowed`. It does not touch that table.
    //
    // ⚠️ Asserted against the STATEMENTS, not the file: the header explains at
    // length why the PAID flip is impossible here, and naming a constraint in
    // prose is documentation, not a change.
    expect(sql).not.toMatch(/ALTER TABLE "EditorEarning"/);
    expect(sql).not.toMatch(/CONSTRAINT "EditorEarning_/);
    expect(sql).not.toMatch(/"EditorEarning"/);
    // Non-vacuity: the comment-stripper still leaves real SQL behind.
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "EditorWithdrawalRequest"');
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
  });
});
