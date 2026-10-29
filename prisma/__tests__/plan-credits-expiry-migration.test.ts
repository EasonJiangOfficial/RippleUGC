/**
 * Guard on the plan-credits expiry data migration's PREDICATES and SHAPE.
 *
 * Owner, 2026-10-23: "Just offer editing services for Pro and Max. Don't offer
 * any credits." Asked about the credits plans already granted, the owner chose
 * "expire". `20261029000200_plan_credits_expiry` runs once against production
 * money, so its guards are asserted here against the checked-in SQL rather
 * than trusted to review. The QA-lane test
 * `__tests__/qa/plan-credits-expiry-migration/` runs the same file on Postgres.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CREDIT_RATE_VERSION } from "@/lib/credits/rates";
import { acquireCreditAccountLock } from "@/lib/credits/tx";

const DIR = "20261029000200_plan_credits_expiry";
const MIGRATIONS = join(process.cwd(), "prisma", "migrations");
const RAW = readFileSync(join(MIGRATIONS, DIR, "migration.sql"), "utf8");
const HEADER = RAW.split("\n").filter((l) => l.trim().startsWith("--")).join("\n");
/** Comments stripped, whitespace normalised. */
const SQL = RAW.split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join(" ")
  .replace(/\s+/g, " ")
  .trim();
const CYCLE_KEY = "plan-credits-retired-2026-10-23";

describe("plan_credits_expiry — shape", () => {
  it("is ONE DO block, with no DDL, no delete and no transaction control", () => {
    expect(SQL.startsWith("DO $$")).toBe(true);
    expect(SQL.endsWith("END $$;")).toBe(true);
    expect(SQL.match(/\bDO \$\$/g)).toHaveLength(1);
    const upper = SQL.toUpperCase();
    for (const verb of ["DELETE ", "DROP ", "TRUNCATE", "ALTER ", "CREATE ", "COMMIT", "ROLLBACK", "SAVEPOINT"]) {
      expect(upper).not.toContain(verb);
    }
    // plpgsql's own BEGIN opens the block body; a transaction BEGIN would end in `;`.
    expect(upper).not.toMatch(/\bBEGIN\s*;/);
  });

  it("writes only the three credit tables: two INSERTs and one UPDATE", () => {
    const writes = [...SQL.matchAll(/\b(INSERT INTO|UPDATE|DELETE FROM) "([A-Za-z]+)"/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(writes).toEqual([
      "INSERT INTO CreditLedgerEntry",
      "INSERT INTO CreditCycleEvent",
      "UPDATE CreditAccount",
    ]);
  });

  it("names the owner's choice, the production counts, and that it is idempotent", () => {
    expect(HEADER).toContain('"expire"');
    expect(HEADER).toContain("IDEMPOTENT");
    for (const figure of ["117", "17,171", "3,717", "0 TOPUP", "0 FROZEN", "0 open charged edit requests", "1 SiteSettings row"]) {
      expect(HEADER).toContain(figure);
    }
  });

  it("sorts after the migration that adds planBalanceCredits / planAmountCredits", () => {
    const dirs = readdirSync(MIGRATIONS).sort();
    expect(existsSync(join(MIGRATIONS, "20260918180000_plan_balance_credits"))).toBe(true);
    expect(dirs.indexOf(DIR)).toBeGreaterThan(dirs.indexOf("20260918180000_plan_balance_credits"));
  });
});

describe("plan_credits_expiry — who is expired", () => {
  const loop = SQL.slice(SQL.indexOf("FOR acct IN"), SQL.indexOf("LOOP"));

  it("uses ONE cycle key, and it is the one the runbook and the app check", () => {
    expect(SQL).toContain(`ck CONSTANT TEXT := '${CYCLE_KEY}'`);
    expect(SQL.match(/'plan-credits-retired-[^']*'/g)).toEqual([`'${CYCLE_KEY}'`]);
  });

  // migrations-MIG-3: a TOPUP account is a target too when it holds a plan
  // pile, so plan credits survive nowhere ("no plan credits on any plan").
  it("targets ACTIVE accounts with a positive balance, no TOPUP ever OR a plan pile, and no EXPIRY under this key, in id order", () => {
    expect(loop).toContain(`a."balanceCredits" > 0`);
    expect(loop).toContain(`a."status" = 'ACTIVE'`);
    expect(loop).toContain(`(a."planBalanceCredits" > 0 OR NOT EXISTS (SELECT 1 FROM "CreditLedgerEntry" e WHERE e."creditAccountId" = a."id" AND e."type" = 'TOPUP'))`);
    expect(loop).toContain(`NOT EXISTS (SELECT 1 FROM "CreditCycleEvent" c WHERE c."creditAccountId" = a."id" AND c."cycleKey" = ck AND c."kind" = 'EXPIRY')`);
    expect(loop).toContain(`ORDER BY a."id"`);
  });

  it("re-checks every target condition on the LOCKED row before writing", () => {
    const recheck = SQL.slice(SQL.indexOf("CONTINUE WHEN"), SQL.indexOf("entry_id :="));
    expect(recheck).toContain(`locked."balanceCredits" <= 0`);
    expect(recheck).toContain(`expired <= 0`);
    expect(recheck).toContain(`locked."status" <> 'ACTIVE'`);
    const amount = SQL.slice(SQL.indexOf("has_topup :="), SQL.indexOf("CONTINUE WHEN"));
    expect(amount).toContain(`e."type" = 'TOPUP'`);
    // A pack buyer loses only the plan pile; everyone else the whole balance.
    expect(amount).toContain(`expired := CASE WHEN has_topup THEN locked."planBalanceCredits" ELSE locked."balanceCredits" END`);
    expect(recheck).toContain(`c."cycleKey" = ck AND c."kind" = 'EXPIRY'`);
  });
});

describe("plan_credits_expiry — the same lock, the same rows the app writes", () => {
  it("takes lib/credits/tx.ts's advisory lock key, then the row lock, then writes", async () => {
    let captured: { strings?: readonly string[]; values?: readonly unknown[] } | null = null;
    await acquireCreditAccountLock(
      { $executeRaw: async (q: { strings: readonly string[]; values: readonly unknown[] }) => { captured = q; return 0; } } as never,
      "acc_1",
    );
    expect(captured!.values).toEqual(["credit-account:acc_1"]);
    expect(captured!.strings!.join("?")).toBe("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))");
    expect(SQL).toContain(`PERFORM pg_advisory_xact_lock(hashtextextended('credit-account:' || acct."id", 0))`);

    const at = (needle: string) => SQL.indexOf(needle);
    const order = [
      at("pg_advisory_xact_lock"),
      at("FOR UPDATE"),
      at('INSERT INTO "CreditLedgerEntry"'),
      at('INSERT INTO "CreditCycleEvent"'),
      at('UPDATE "CreditAccount"'),
    ];
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("the EXPIRY entry is the shape expireCycleCreditsInTx writes, at the current rate version", () => {
    expect(CREDIT_RATE_VERSION).toBe(3);
    const values = SQL.slice(SQL.indexOf('INSERT INTO "CreditLedgerEntry"'), SQL.indexOf('INSERT INTO "CreditCycleEvent"'));
    expect(values).toContain(`entry_id, locked."id", locked."userId", 'EXPIRY', -expired, locked."balanceCredits" - expired, -locked."planBalanceCredits", ${CREDIT_RATE_VERSION}, NULL, NULL, ck, 'CYCLE', ck, idem, 'Plan credits retired 2026-10-23', NULL, CURRENT_TIMESTAMP`);
    // The default key of expireCycleCreditsInTx (lib/credits/cycle.ts).
    expect(readFileSync(join(process.cwd(), "lib", "credits", "cycle.ts"), "utf8"))
      .toContain("`credit-expire:${account.id}:${input.cycleKey}`");
    expect(SQL).toContain(`idem := 'credit-expire:' || locked."id" || ':' || ck`);
  });

  it("the cycle event records the expired amount and points at the entry, under the same key", () => {
    const event = SQL.slice(SQL.indexOf('INSERT INTO "CreditCycleEvent"'), SQL.indexOf('UPDATE "CreditAccount"'));
    expect(event).toContain(`gen_random_uuid()::text, locked."id", locked."userId", ck, 'EXPIRY', expired, entry_id, idem, CURRENT_TIMESTAMP`);
  });

  it("takes the expired amount off the balance, zeroes the plan pile, bumps the version, and leaves the lifetime rollups alone", () => {
    const update = SQL.slice(SQL.indexOf('UPDATE "CreditAccount"'), SQL.indexOf("END LOOP"));
    expect(update).toContain(`"balanceCredits" = locked."balanceCredits" - expired`);
    expect(update).toContain(`"planBalanceCredits" = 0`);
    expect(update).toContain(`"version" = "version" + 1`);
    expect(update).toContain(`WHERE "id" = locked."id"`);
    expect(update).not.toMatch(/lifetime/i);
  });
});
