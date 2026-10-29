/**
 * The plan-credits expiry data migration, run for real on a QA Postgres lane.
 *
 * Owner, 2026-10-23: "Just offer editing services for Pro and Max. Don't offer
 * any credits." Asked about the plan credits already granted, the owner chose
 * "expire".
 *
 * This seeds every account shape the file must expire or must leave alone,
 * applies the checked-in SQL TWICE (one transaction each, as `prisma migrate
 * deploy` does), and compares rows with row_to_json, so "untouched" means
 * byte-identical.
 *
 * ⚠️ THE FILE EXPIRES EVERY QUALIFYING ACCOUNT IN THE LANE, not only the seeded
 * ones — so it refuses the shared hunt database and must run on its own lane:
 *
 *   scripts/qa/infra/createdb-lane.sh a2expiry
 *   QA_LANE=a2expiry scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/plan-credits-expiry-migration
 *   scripts/qa/infra/qa.sh tsx scripts/qa/infra/lane-db.mts drop a2expiry
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma as db } from "@/lib/prisma";
import { assertCreditInvariant } from "@/lib/credits/ledger";
import { expireCycleCredits } from "@/lib/credits/cycle";
import { CREDIT_RATE_VERSION } from "@/lib/credits/rates";

const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(url.hostname) || !/^\/ripplev2_qa_[a-z0-9_]+$/.test(url.pathname)) {
  throw Error("This suite expires every qualifying credit account in its database: run it on a disposable QA lane");
}

const SQL = readFileSync(join(process.cwd(), "prisma/migrations/20261029000200_plan_credits_expiry/migration.sql"), "utf8")
  .split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").trim().replace(/;\s*$/, "");
const apply = () => db.$transaction([db.$executeRawUnsafe(SQL)]);
const CK = "plan-credits-retired-2026-10-23";

const R = `pce${Date.now().toString(36)}`;
const id = (name: string) => `${R}-${name}`;

/** name -> { balance, plan pile, status, the entries that explain the balance } */
const SHAPES = {
  // TARGETS
  planPile: { balance: 40, plan: 25, status: "ACTIVE", entries: [{ type: "GRANT", amount: 40, plan: 25, refType: "CYCLE" }] },
  noPile: { balance: 12, plan: 0, status: "ACTIVE", entries: [{ type: "GRANT", amount: 12, plan: 0, refType: "TRIAL" }] },
  priorExpiry: { balance: 8, plan: 8, status: "ACTIVE", entries: [{ type: "GRANT", amount: 8, plan: 8, refType: "CYCLE" }] },
  // LEFT ALONE
  zero: { balance: 0, plan: 0, status: "ACTIVE", entries: [] },
  frozen: { balance: 20, plan: 20, status: "FROZEN", entries: [{ type: "GRANT", amount: 20, plan: 20, refType: "CYCLE" }] },
  topup: { balance: 30, plan: 0, status: "ACTIVE", entries: [{ type: "TOPUP", amount: 30, plan: 0, refType: "STRIPE_TOPUP" }] },
  // migrations-MIG-3: a pack buyer with a plan pile loses only the pile.
  topupPlanPile: { balance: 12.5, plan: 2.5, status: "ACTIVE", entries: [
    { type: "TOPUP", amount: 10, plan: 0, refType: "STRIPE_TOPUP" },
    { type: "GRANT", amount: 2.5, plan: 2.5, refType: "CYCLE" },
  ] },
} as const;
type Shape = keyof typeof SHAPES;
const TARGETS: Shape[] = ["planPile", "noPile", "priorExpiry"];
const UNTOUCHED: Shape[] = ["zero", "frozen", "topup"];
const ALL = Object.keys(SHAPES) as Shape[];
const acct = (s: Shape) => id(`acct-${s}`);
const user = (s: Shape) => id(`user-${s}`);

async function snap(table: string, where: string, ids: string[]): Promise<Record<string, string>> {
  const rows = await db.$queryRawUnsafe<{ id: string; j: string }[]>(
    `SELECT x.id, row_to_json(x)::text AS j FROM "${table}" x WHERE x."${where}" = ANY($1::text[]) ORDER BY x.id`, ids);
  return Object.fromEntries(rows.map((r) => [r.id, r.j]));
}
const snapAll = async () => ({
  accounts: await snap("CreditAccount", "id", ALL.map(acct)),
  entries: await snap("CreditLedgerEntry", "creditAccountId", ALL.map(acct)),
  events: await snap("CreditCycleEvent", "creditAccountId", ALL.map(acct)),
});

let before: Awaited<ReturnType<typeof snapAll>>;
let afterFirst: Awaited<ReturnType<typeof snapAll>>;
let afterSecond: Awaited<ReturnType<typeof snapAll>>;
let versions: Record<string, number>;
/** cached balance minus the ledger sum, for EVERY account in the lane. */
let driftBefore: Map<string, number>;

async function driftByAccount(): Promise<Map<string, number>> {
  const rows = await db.$queryRawUnsafe<{ id: string; drift: string }[]>(
    `SELECT a.id, (a."balanceCredits" - COALESCE((SELECT SUM(e."amountCredits") FROM "CreditLedgerEntry" e
       WHERE e."creditAccountId" = a.id), 0))::text AS drift FROM "CreditAccount" a`);
  return new Map(rows.map((r) => [r.id, Number(r.drift)]));
}

beforeAll(async () => {
  await db.user.createMany({ data: ALL.map((s) => ({ id: user(s), email: `${user(s)}@qa.invalid`, plan: "PRO" as const })) });
  for (const s of ALL) {
    const shape = SHAPES[s];
    const granted = shape.entries.filter((e) => e.type === "GRANT" || e.type === "TOPUP").reduce((n, e) => n + e.amount, 0);
    await db.creditAccount.create({ data: {
      id: acct(s), userId: user(s), balanceCredits: shape.balance, planBalanceCredits: shape.plan,
      lifetimeGrantedCredits: granted, status: shape.status, version: 3,
    } });
    let running = 0;
    for (const [i, e] of shape.entries.entries()) {
      running += e.amount;
      await db.creditLedgerEntry.create({ data: {
        id: id(`entry-${s}-${i}`), creditAccountId: acct(s), userId: user(s), type: e.type,
        amountCredits: e.amount, balanceAfterCredits: running, planAmountCredits: e.plan,
        rateVersion: CREDIT_RATE_VERSION, refType: e.refType, refId: id(`ref-${s}-${i}`),
        idempotencyKey: id(`key-${s}-${i}`), cycleKey: "2026-10",
      } });
    }
  }
  // An earlier zero-credit EXPIRY under a DIFFERENT key must not shield the account.
  await db.creditCycleEvent.create({ data: {
    id: id("event-prior"), creditAccountId: acct("priorExpiry"), userId: user("priorExpiry"),
    cycleKey: "2026-10", kind: "EXPIRY", creditsApplied: 0, ledgerEntryId: null, idempotencyKey: id("event-prior-key"),
  } });

  before = await snapAll();
  driftBefore = await driftByAccount();
  versions = Object.fromEntries((await db.creditAccount.findMany({ where: { id: { in: ALL.map(acct) } } })).map((a) => [a.id, a.version]));
  await apply();
  afterFirst = await snapAll();
  await apply();
  afterSecond = await snapAll();
});

afterAll(async () => {
  const ids = ALL.map(acct);
  await db.creditCycleEvent.deleteMany({ where: { creditAccountId: { in: ids } } });
  await db.creditLedgerEntry.deleteMany({ where: { creditAccountId: { in: ids } } });
  await db.creditAccount.deleteMany({ where: { id: { in: ids } } });
  await db.user.deleteMany({ where: { id: { in: ALL.map(user) } } });
  await db.$disconnect();
});

describe("plan_credits_expiry on Postgres", () => {
  it("a second run changes 0 rows", () => {
    expect(afterSecond).toEqual(afterFirst);
  });

  it("every target has exactly one EXPIRY entry and one cycle event for the whole old balance", async () => {
    for (const s of TARGETS) {
      const old = SHAPES[s];
      const entries = await db.creditLedgerEntry.findMany({ where: { creditAccountId: acct(s), type: "EXPIRY" } });
      expect(entries, s).toHaveLength(1);
      const [e] = entries;
      expect(Number(e.amountCredits), s).toBe(-old.balance);
      expect(Number(e.balanceAfterCredits), s).toBe(0);
      expect(Number(e.planAmountCredits), s).toBe(old.plan === 0 ? 0 : -old.plan);
      expect(e, s).toMatchObject({
        userId: user(s), rateVersion: 3, action: null, unitCount: null, cycleKey: CK, refType: "CYCLE", refId: CK,
        idempotencyKey: `credit-expire:${acct(s)}:${CK}`, memo: "Plan credits retired 2026-10-23", createdById: null,
      });

      const events = await db.creditCycleEvent.findMany({ where: { creditAccountId: acct(s), cycleKey: CK } });
      expect(events, s).toHaveLength(1);
      expect(events[0], s).toMatchObject({ kind: "EXPIRY", userId: user(s), ledgerEntryId: e.id, idempotencyKey: e.idempotencyKey });
      expect(Number(events[0].creditsApplied), s).toBe(old.balance);

      const account = await db.creditAccount.findUniqueOrThrow({ where: { id: acct(s) } });
      expect(Number(account.balanceCredits), s).toBe(0);
      expect(Number(account.planBalanceCredits), s).toBe(0);
      expect(account.version, s).toBe(versions[acct(s)] + 1);
      // EXPIRY feeds neither lifetime rollup.
      expect(Number(account.lifetimeGrantedCredits), s).toBe(old.entries.reduce((n, x) => n + x.amount, 0));
      expect(Number(account.lifetimeSpentCredits), s).toBe(0);
    }
  });

  it("a pack buyer with a plan pile loses only the pile and keeps the purchased credits", async () => {
    const entries = await db.creditLedgerEntry.findMany({ where: { creditAccountId: acct("topupPlanPile"), type: "EXPIRY" } });
    expect(entries).toHaveLength(1);
    expect(Number(entries[0].amountCredits)).toBe(-2.5);
    expect(Number(entries[0].balanceAfterCredits)).toBe(10);
    expect(Number(entries[0].planAmountCredits)).toBe(-2.5);
    const account = await db.creditAccount.findUniqueOrThrow({ where: { id: acct("topupPlanPile") } });
    expect(Number(account.balanceCredits)).toBe(10);
    expect(Number(account.planBalanceCredits)).toBe(0);
    const events = await db.creditCycleEvent.findMany({ where: { creditAccountId: acct("topupPlanPile"), cycleKey: CK } });
    expect(events.map((e) => Number(e.creditsApplied))).toEqual([2.5]);
  });

  it("the earlier '2026-10' event is kept beside the new one", async () => {
    const keys = (await db.creditCycleEvent.findMany({ where: { creditAccountId: acct("priorExpiry") }, orderBy: { cycleKey: "asc" } }))
      .map((e) => e.cycleKey);
    expect(keys).toEqual(["2026-10", CK]);
  });

  it("the FROZEN, TOPUP and zero-balance accounts are byte-identical", () => {
    for (const s of UNTOUCHED) {
      expect(afterSecond.accounts[acct(s)], s).toBe(before.accounts[acct(s)]);
    }
    for (const table of ["entries", "events"] as const) {
      const untouchedRows = (snapshot: Record<string, string>) =>
        Object.entries(snapshot).filter(([, j]) => UNTOUCHED.some((s) => j.includes(`"creditAccountId":"${acct(s)}"`)));
      expect(untouchedRows(afterSecond[table]), table).toEqual(untouchedRows(before[table]));
    }
  });

  it("assertCreditInvariant passes on every account that reconciled before, and the file moves no account's drift", async () => {
    // ⚠️ The lane template carries one hand-seeded fixture whose cached balance
    // is 7 above its ledger (qa-user-creator-workers-crons). An EXPIRY of the
    // cached balance keeps that gap exactly; it never opens a new one.
    const driftAfter = await driftByAccount();
    for (const [accountId, drift] of driftBefore) {
      expect(driftAfter.get(accountId), accountId).toBe(drift);
      if (drift === 0) await expect(assertCreditInvariant(accountId), accountId).resolves.toBeDefined();
    }
    for (const s of ALL) expect(driftBefore.get(acct(s)), s).toBe(0);
  });

  it("expireCycleCredits under the same key reports duplicate, and moves nothing", async () => {
    const result = await expireCycleCredits({ userId: user("planPile"), cycleKey: CK });
    expect(result).toMatchObject({ duplicate: true, expiredCredits: SHAPES.planPile.balance, balanceCredits: 0 });
    expect(await snapAll()).toEqual(afterSecond);
  });
});
