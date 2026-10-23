import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { grantCycleCredits } from "../../lib/credits/cycle";
import { postCreditEntry } from "../../lib/credits/ledger";
import { persistLitePlanChange } from "../../lib/credits/lite-reset";
import { grantCreditsOnPlanActivation } from "../../lib/credits/activation";

const id = `qa-lite-reset-${process.pid}-${Date.now()}`;
try {
  await prisma.user.create({ data: {
    id, email: `${id}@example.invalid`, plan: "PRO", trialDecisionMade: true,
    stripeSubscriptionId: "admin-override",
  } });
  await grantCycleCredits({ userId: id, plan: "PRO", cycleKey: "2026-09-01", credits: 90 });
  const account = await prisma.creditAccount.findUniqueOrThrow({ where: { userId: id } });
  await postCreditEntry({ creditAccountId: account.id, type: "TOPUP", amountCredits: 20,
    refType: "STRIPE_TOPUP", refId: id, idempotencyKey: `${id}-topup` });

  await prisma.creditAccount.update({ where: { userId: id }, data: { status: "FROZEN" } });
  let failed = false;
  try { await persistLitePlanChange(id, { plan: "LITE" }); } catch { failed = true; }
  if (!failed) throw new Error("Frozen-account failure injection did not fail");
  const afterFailure = await prisma.user.findUniqueOrThrow({ where: { id } });
  if (afterFailure.plan !== "PRO") throw new Error("Lite plan committed without credit reset");
  await prisma.creditAccount.update({ where: { userId: id }, data: { status: "ACTIVE" } });

  let releaseUserLock!: () => void;
  let userLockHeld!: () => void;
  const held = new Promise<void>((resolve) => { userLockHeld = resolve; });
  const release = new Promise<void>((resolve) => { releaseUserLock = resolve; });
  const blocker = prisma.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.sql`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`);
    userLockHeld();
    await release;
  });
  await held;
  const competing = Promise.all([
    persistLitePlanChange(id, { plan: "LITE" }),
    grantCreditsOnPlanActivation(id),
  ]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  releaseUserLock();
  await Promise.all([blocker, competing]);
  const [user, finalAccount] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id } }),
    prisma.creditAccount.findUniqueOrThrow({ where: { userId: id } }),
  ]);
  if (user.plan !== "LITE" || !finalAccount.balanceCredits.equals(new Prisma.Decimal(20)) ||
      !finalAccount.planBalanceCredits.isZero()) {
    throw new Error(`Race result wrong: plan=${user.plan}, total=${finalAccount.balanceCredits}, planBalance=${finalAccount.planBalanceCredits}`);
  }
  console.log("PASS: rollback on reset failure; concurrent activation and Lite transition retain only purchased 20");
} finally {
  await prisma.creditLedgerEntry.deleteMany({ where: { userId: id } });
  await prisma.creditCycleEvent.deleteMany({ where: { userId: id } });
  await prisma.creditAccount.deleteMany({ where: { userId: id } });
  await prisma.user.deleteMany({ where: { id } });
  await prisma.$disconnect();
}
