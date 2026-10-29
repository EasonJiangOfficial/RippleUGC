import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { makeTestPrisma } from "./db";

/**
 * REAL-POSTGRES PROOF that a mid-cycle upgrade top-up can be posted AT MOST ONCE.
 *
 * Owner, 2026-09-03: *"if a person is on pro and upgrades to max the new credits
 * arent just added on top it needs to calculate the difference"*. The difference
 * is computed in `lib/credits/activation.ts`; what makes it SAFE under Stripe
 * redelivery is not the arithmetic but two database constraints:
 *
 *   1. `CreditLedgerEntry.idempotencyKey  @unique` — the top-up leg's
 *      `credit-plan-topup:<account>:<cycle>:<allotment>` key;
 *   2. `CreditCycleEvent @@unique([creditAccountId, cycleKey, kind])` — the base
 *      cycle grant.
 *
 * ═══ WHY THE UNIT SUITES ARE NOT ENOUGH ════════════════════════════════════
 * `lib/credits/__tests__/activation.test.ts` and
 * `app/api/stripe/webhook/__tests__/upgrade-credit-delta.test.ts` both run on the
 * in-memory fake, which enforces those two uniques because the FAKE was written
 * to. They therefore prove the engine's behaviour given a database that bites —
 * and prove nothing about whether the real database bites. If a migration ever
 * dropped either index, every one of those tests would stay green while a
 * webhook storm minted permanent free credits (credits ROLL OVER; nothing sweeps
 * a double grant).
 *
 * This file asserts the constraints THEMSELVES, against real Postgres, by trying
 * the exact duplicate a redelivered `customer.subscription.updated` would attempt.
 *
 * ⚠️ 2026-10-23 (owner: "Don't offer any credits"): the webhook and the live
 * plan change no longer call the activation grant, so neither posts this
 * top-up any more (pinned in app/api/stripe/webhook/__tests__/upgrade-credit-delta
 * and lib/stripe/__tests__/price-restore-no-second-grant). The two constraints
 * are still asserted: they are schema facts, and the nightly cycle driver still
 * writes `CreditCycleEvent` GRANT rows that the second one guards.
 *
 * ⚠️ DOES NOT TRUNCATE. It creates uniquely-named rows and deletes exactly those
 * in `afterAll`, so it is safe against a warm shared test database (same reason
 * as editor-payout-idempotency.integration.test.ts).
 */

const SUFFIX = `topup-idem-${process.pid}-${Date.now()}`;
const USER_ID = `u-${SUFFIX}`;
const ACCOUNT_ID = `ca-${SUFFIX}`;
const CYCLE_KEY = "2026-08-15";
/** MAX's allotment names the TARGET, which is what makes the key idempotent. */
const TOPUP_KEY = `credit-plan-topup:${ACCOUNT_ID}:${CYCLE_KEY}:190`;

let prisma: PrismaClient;

beforeAll(async () => {
  prisma = makeTestPrisma();
  await prisma.user.create({
    data: { id: USER_ID, email: `${SUFFIX}@ripple.test`, plan: "MAX" },
  });
  await prisma.creditAccount.create({
    data: { id: ACCOUNT_ID, userId: USER_ID, balanceCredits: new Prisma.Decimal(90) },
  });
});

afterAll(async () => {
  await prisma.creditLedgerEntry.deleteMany({ where: { creditAccountId: ACCOUNT_ID } });
  await prisma.creditCycleEvent.deleteMany({ where: { creditAccountId: ACCOUNT_ID } });
  await prisma.creditAccount.deleteMany({ where: { id: ACCOUNT_ID } });
  await prisma.user.deleteMany({ where: { id: USER_ID } });
  await prisma.$disconnect();
});

function topupEntry() {
  return {
    creditAccountId: ACCOUNT_ID,
    userId: USER_ID,
    type: "GRANT" as const,
    // MAX 190 − PRO 90. The DELTA, never MAX's full allotment.
    amountCredits: new Prisma.Decimal(100),
    balanceAfterCredits: new Prisma.Decimal(190),
    rateVersion: 3,
    cycleKey: CYCLE_KEY,
    refType: "PLAN_UPGRADE",
    refId: "MAX",
    idempotencyKey: TOPUP_KEY,
  };
}

describe("mid-cycle upgrade top-up — the constraints that make it idempotent", () => {
  it("posts the delta once and REJECTS the redelivery at the database", async () => {
    await prisma.creditLedgerEntry.create({ data: topupEntry() });

    // A redelivered webhook re-derives the SAME key — the target allotment is a
    // fact about the cycle, not about this delivery.
    await expect(prisma.creditLedgerEntry.create({ data: topupEntry() })).rejects.toMatchObject(
      { code: "P2002" },
    );

    const rows = await prisma.creditLedgerEntry.findMany({
      where: { creditAccountId: ACCOUNT_ID, refType: "PLAN_UPGRADE" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].amountCredits.toNumber()).toBe(100);
  });

  it("refuses a SECOND base cycle grant for the same (account, cycle)", async () => {
    const grant = {
      creditAccountId: ACCOUNT_ID,
      userId: USER_ID,
      cycleKey: CYCLE_KEY,
      kind: "GRANT" as const,
      creditsApplied: new Prisma.Decimal(90),
      idempotencyKey: `credit-cycle-grant:${ACCOUNT_ID}:${CYCLE_KEY}`,
    };
    await prisma.creditCycleEvent.create({ data: grant });

    await expect(
      prisma.creditCycleEvent.create({
        // A different idempotency key must STILL be refused — the structural
        // triple is what stops the cron and the webhook double-granting.
        data: { ...grant, idempotencyKey: `${grant.idempotencyKey}:other` },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });
});
