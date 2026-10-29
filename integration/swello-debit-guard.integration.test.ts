import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";

/**
 * BOOSTED POSTING HAS ENDED (#1834, owner 2026-10-21: "disable the credits
 * system except for editing"). This file used to prove that a legacy
 * SCHEDULED_POST debit waiting behind a committed Swello authorization could
 * not charge twice. Neither side exists any more: authorization refuses
 * DISABLED before any debit (integration/swello-authorization), the promotion
 * seam charges nothing, and `debitCreditsInTx` refuses every action except
 * EDIT before any read or ledger write. That last refusal is the fence, so it
 * is asserted here under concurrency on real Postgres.
 */
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
import { prisma as appDb } from "@/lib/prisma";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
import { debitCreditsInTx } from "@/lib/credits/debit";
import { CreditActionRetiredError } from "@/lib/credits/errors";
import { recordScheduledPostPublishable, scheduledPostChargeKey } from "@/lib/scheduling/hooks";

const db = makeTestPrisma();
const uid = "swello-debit-creator", postId = "swello-debit-post";
async function clear() {
  await db.creditLedgerEntry.deleteMany({ where: { userId: uid } });
  await db.creditAccount.deleteMany({ where: { userId: uid } });
  await db.user.deleteMany({ where: { id: uid } });
}
beforeAll(async () => {
  await clear();
  await db.user.create({ data: { id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true } });
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); });

it("a scheduled-post debit is refused CreditActionRetiredError and promotion charges nothing, however many race", async () => {
  const debit = () => db.$transaction(tx => debitCreditsInTx(tx, { userId: uid, plan: "PRO", action: "PREMIUM_POST", unitCount: 2, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: scheduledPostChargeKey(postId) }));
  const results = await Promise.allSettled(Array.from({ length: 6 }, debit));
  for (const r of results) {
    expect(r.status).toBe("rejected");
    if (r.status === "rejected") expect(r.reason).toBeInstanceOf(CreditActionRetiredError);
  }
  const promoted = await Promise.all(Array.from({ length: 3 }, () => recordScheduledPostPublishable({ origin: "CREATOR_API", userId: uid, hasVideo: true, hasTargets: true, willPublish: true, premiumRail: true, plan: "PRO" }, postId, "PUBLISH_QUEUE")));
  expect(promoted).toEqual([{ charged: false }, { charged: false }, { charged: false }]);
  expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: { not: "GRANT" } } })).toBe(0);
  expect(Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits)).toBe(10);
});
