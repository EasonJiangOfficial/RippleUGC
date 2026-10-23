import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy({}, { get: (_target, key) => (holder.current as Record<string, unknown>)[key as string] }),
}));

import { createFakePrisma } from "./fake-prisma";
import { getOrCreateCreditAccount } from "../account";
import { grantCycleCredits } from "../cycle";
import { postCreditEntry, assertCreditInvariant } from "../ledger";
import { resetPlanCreditsForLite } from "../lite-reset";
import { refundCredits } from "../refund";

const fake = createFakePrisma();
holder.current = fake.client;

beforeEach(() => fake.reset());

describe("Lite credit reset", () => {
  it("removes only unused plan credits and does not remove bought credits on retry", async () => {
    fake.seedUser({ id: "creator", plan: "PRO" });
    const account = await getOrCreateCreditAccount("creator");
    await grantCycleCredits({ userId: "creator", plan: "PRO", cycleKey: "2026-09", credits: 90 });
    await postCreditEntry({ creditAccountId: account.id, type: "TOPUP", amountCredits: 20, refType: "STRIPE_TOPUP", refId: "purchase", idempotencyKey: "purchase" });
    await postCreditEntry({ creditAccountId: account.id, type: "DEBIT", amountCredits: -30, refType: "EDIT", refId: "edit", idempotencyKey: "edit" });
    fake.seedUser({ id: "creator", plan: "LITE" });

    expect(await resetPlanCreditsForLite("creator")).toMatchObject({ expiredCredits: 60, balanceCredits: 20 });
    expect(await resetPlanCreditsForLite("creator")).toMatchObject({ expiredCredits: 0, balanceCredits: 20 });
    const current = await fake.client.creditAccount.findUnique({ where: { userId: "creator" } });
    expect(current?.planBalanceCredits.toNumber()).toBe(0);
    await expect(assertCreditInvariant(account.id)).resolves.toBeDefined();
  });

  it("does not erase a current paid plan balance", async () => {
    fake.seedUser({ id: "creator", plan: "PRO" });
    const account = await getOrCreateCreditAccount("creator");
    await grantCycleCredits({ userId: "creator", plan: "PRO", cycleKey: "2026-09", credits: 90 });
    expect(await resetPlanCreditsForLite("creator")).toMatchObject({ expiredCredits: 0, balanceCredits: 90 });
    await expect(assertCreditInvariant(account.id)).resolves.toBeDefined();
  });

  it("does not resurrect spent plan credits when an old job refunds after downgrade", async () => {
    fake.seedUser({ id: "creator", plan: "PRO" });
    const account = await getOrCreateCreditAccount("creator");
    await grantCycleCredits({ userId: "creator", plan: "PRO", cycleKey: "2026-09", credits: 90 });
    await postCreditEntry({ creditAccountId: account.id, type: "TOPUP", amountCredits: 20, refType: "STRIPE_TOPUP", refId: "purchase", idempotencyKey: "purchase" });
    await postCreditEntry({ creditAccountId: account.id, type: "DEBIT", amountCredits: -30, refType: "EDIT", refId: "edit", idempotencyKey: "edit" });
    fake.seedUser({ id: "creator", plan: "LITE" });
    await resetPlanCreditsForLite("creator");

    const refund = await refundCredits({ userId: "creator", refType: "EDIT", refId: "edit", idempotencyKey: "refund-edit" });
    expect(refund).toMatchObject({ ok: true, balanceCredits: 20 });
    const current = await fake.client.creditAccount.findUnique({ where: { userId: "creator" } });
    expect(current?.planBalanceCredits.toNumber()).toBe(0);
    await expect(assertCreditInvariant(account.id)).resolves.toBeDefined();
  });
});
