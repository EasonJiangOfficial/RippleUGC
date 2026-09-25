import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { acquireCreditAccountCreationLock } from "../../lib/credits/tx";
import { grantCreditsOnPlanActivation } from "../../lib/credits/activation";
import { persistLitePlanChange } from "../../lib/credits/lite-reset";
import { postCreditEntryInTx } from "../../lib/credits/ledger";
import { monthlyCreditAllotment } from "../../lib/credits/plans";

const id = `qa-lite-first-account-${process.pid}-${Date.now()}`;
const topupId = `${id}-topup`;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForBlockedBy(blockerPid: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const rows = await prisma.$queryRaw<Array<{ waiting: number }>>(Prisma.sql`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid()
        AND ${blockerPid} = ANY(pg_blocking_pids(pid))
    `);
    if (rows[0]?.waiting) return;
    await pause(25);
  }
  throw new Error(`No observed PostgreSQL lock waiter for backend ${blockerPid}`);
}

try {
  await prisma.user.create({ data: {
    id, email: `${id}@example.invalid`, plan: "PRO", trialDecisionMade: true,
    stripeSubscriptionId: "admin-override",
  } });

  let releaseCreator!: () => void;
  let creatorReady!: () => void;
  let creatorPid = 0;
  const release = new Promise<void>((resolve) => { releaseCreator = resolve; });
  const ready = new Promise<void>((resolve) => { creatorReady = resolve; });
  const creator = prisma.$transaction(async (tx) => {
    // Model a first top-up/account creator: it owns the creation advisory lock,
    // then needs the User FK KEY SHARE lock to insert CreditAccount.
    await acquireCreditAccountCreationLock(tx, id);
    creatorPid = (await tx.$queryRaw<Array<{ pid: number }>>(Prisma.sql`SELECT pg_backend_pid() AS pid`))[0].pid;
    creatorReady();
    await release;
    await tx.creditAccount.create({ data: { userId: id } });
  }, { maxWait: 5000, timeout: 10000 });
  await ready;

  // Observe activation queued behind the creator's advisory lock before
  // letting the first CreditAccount insert request its FK KEY SHARE lock.
  const activation = grantCreditsOnPlanActivation(id);
  try {
    await waitForBlockedBy(creatorPid);
  } finally {
    releaseCreator();
  }
  const outcomes = await Promise.allSettled([creator, activation]);
  const rejected = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
  if (rejected.length) throw new Error(`First-account race failed: ${rejected.map(({ reason }) => String(reason)).join("; ")}`);

  const expectedGrant = monthlyCreditAllotment("PRO")!;
  const granted = await prisma.creditAccount.findUniqueOrThrow({ where: { userId: id } });
  const grantRows = await prisma.creditLedgerEntry.findMany({ where: { userId: id, type: "GRANT" } });
  if (!granted.balanceCredits.equals(new Prisma.Decimal(expectedGrant)) ||
      !granted.planBalanceCredits.equals(new Prisma.Decimal(expectedGrant)) ||
      grantRows.length !== 1 || !grantRows[0].amountCredits.equals(new Prisma.Decimal(expectedGrant))) {
    throw new Error(`Activation did not grant expected PRO plan credits ${expectedGrant} before Lite`);
  }

  await persistLitePlanChange(id, { plan: "LITE" });
  const account = await prisma.creditAccount.findUniqueOrThrow({ where: { userId: id } });
  if (!account.balanceCredits.equals(new Prisma.Decimal(0)) || !account.planBalanceCredits.isZero()) {
    throw new Error(`Lite did not expire first grant: total=${account.balanceCredits}, plan=${account.planBalanceCredits}`);
  }

  await prisma.user.create({ data: {
    id: topupId, email: `${topupId}@example.invalid`, plan: "PRO", trialDecisionMade: true,
    stripeSubscriptionId: "admin-override",
  } });
  let releaseTopup!: () => void;
  let topupReady!: () => void;
  const topupRelease = new Promise<void>((resolve) => { releaseTopup = resolve; });
  const topupHeld = new Promise<void>((resolve) => { topupReady = resolve; });
  let releaseUserGate!: () => void;
  let userGateReady!: (pid: number) => void;
  const userGateRelease = new Promise<void>((resolve) => { releaseUserGate = resolve; });
  const userGateHeld = new Promise<number>((resolve) => { userGateReady = resolve; });
  const userGate = prisma.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.sql`SELECT id FROM "User" WHERE id = ${topupId} FOR NO KEY UPDATE`);
    const pid = (await tx.$queryRaw<Array<{ pid: number }>>(Prisma.sql`SELECT pg_backend_pid() AS pid`))[0].pid;
    userGateReady(pid);
    await userGateRelease;
  }, { maxWait: 5000, timeout: 10000 });
  const userGatePid = await userGateHeld;
  const topup = prisma.$transaction(async (tx) => {
    await acquireCreditAccountCreationLock(tx, topupId);
    topupReady();
    await topupRelease;
    const created = await tx.creditAccount.create({ data: { userId: topupId } });
    await postCreditEntryInTx(tx, {
      creditAccountId: created.id, type: "TOPUP", amountCredits: 20,
      refType: "STRIPE_TOPUP", refId: topupId, idempotencyKey: `${topupId}-purchase`,
    });
  }, { maxWait: 5000, timeout: 10000 });
  await topupHeld;
  const lite = persistLitePlanChange(topupId, { plan: "LITE" });
  try {
    await waitForBlockedBy(userGatePid);
  } finally {
    releaseUserGate();
    releaseTopup();
  }
  const topupOutcomes = await Promise.allSettled([userGate, topup, lite]);
  const topupFailures = topupOutcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
  if (topupFailures.length) throw new Error(`First-topup/Lite race failed: ${topupFailures.map(({ reason }) => String(reason)).join("; ")}`);
  const bought = await prisma.creditAccount.findUniqueOrThrow({ where: { userId: topupId } });
  if (!bought.balanceCredits.equals(new Prisma.Decimal(20)) || !bought.planBalanceCredits.isZero()) {
    throw new Error(`Lite lost first purchased top-up: total=${bought.balanceCredits}, plan=${bought.planBalanceCredits}`);
  }
  console.log("PASS: first-account activation/Lite and first purchased top-up/Lite races complete with correct balances");
} finally {
  for (const userId of [id, topupId]) {
    await prisma.creditLedgerEntry.deleteMany({ where: { userId } });
    await prisma.creditCycleEvent.deleteMany({ where: { userId } });
    await prisma.creditAccount.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
  await prisma.$disconnect();
}
