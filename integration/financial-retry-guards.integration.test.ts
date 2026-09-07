import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
vi.mock("@/lib/prisma", async () => {
  const { makeTestPrisma } = await import("./db");
  return { prisma: makeTestPrisma() };
});
import { prisma } from "@/lib/prisma";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { refundCredits } from "@/lib/credits/refund";
import { recordScheduledPostsCreated, scheduledPostChargeKey } from "@/lib/scheduling/hooks";
import { HANDOFF_SHEET_ENV_VARS } from "@/lib/sheets/handoff-config";
import type { PrismaTx } from "@/lib/credits/tx";
const uid = `financial-retry-${process.pid}-${Date.now()}`;
const postId = `${uid}-post`;
function charge(tx: PrismaTx, id = postId) {
  return recordScheduledPostsCreated({ origin: "CREATOR_API", userId: uid, campaignId: `${uid}-campaign`, hasVideo: true, hasTargets: true, willPublish: true, premiumRail: true, campaignBoosted: true, targetCount: 4, plan: "PRO", tx }, [id]);
}
beforeAll(async () => {
  for (const name of HANDOFF_SHEET_ENV_VARS) vi.stubEnv(name, `test-${name}`);
  await prisma.user.create({ data: { id: uid, email: `${uid}@ripple.test`, plan: "PRO", isCreatorEnabled: true } });
  await grantCycleCredits({ userId: uid, plan: "PRO", cycleKey: "2026-09-07" });
});
afterAll(async () => {
  await prisma.creditLedgerEntry.deleteMany({ where: { userId: uid } });
  await prisma.creditCycleEvent.deleteMany({ where: { userId: uid } });
  await prisma.creditAccount.deleteMany({ where: { userId: uid } });
  await prisma.user.deleteMany({ where: { id: uid } });
  await prisma.$disconnect(); vi.unstubAllEnvs();
});
describe("actual create hook and Postgres account locking", () => {
  it("concurrent deliveries charge once before and once after a full refund", async () => {
    const before = (await prisma.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits.toNumber();
    await Promise.all(Array.from({ length: 6 }, () => prisma.$transaction(tx => charge(tx), { timeout: 15000 })));
    expect(await prisma.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT", refId: postId } })).toBe(1);
    expect(await refundCredits({ userId: uid, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: `${uid}-refund` })).toMatchObject({ ok: true, refundedCredits: 2 });
    await Promise.all(Array.from({ length: 6 }, () => prisma.$transaction(tx => charge(tx), { timeout: 15000 })));
    const debits = await prisma.creditLedgerEntry.findMany({ where: { userId: uid, type: "DEBIT", refId: postId }, orderBy: { createdAt: "asc" } });
    expect(debits.map(e => e.idempotencyKey)).toEqual([scheduledPostChargeKey(postId), `${scheduledPostChargeKey(postId)}@r2`]);
    expect((await prisma.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits.toNumber()).toBe(before - 2);
  });
  it("caller rollback leaves no charge and retry charges exactly once", async () => {
    const id = `${uid}-rollback`;
    await expect(prisma.$transaction(async tx => { await charge(tx, id); throw new Error("row transaction failed"); })).rejects.toThrow("row transaction failed");
    expect(await prisma.creditLedgerEntry.count({ where: { userId: uid, refId: id } })).toBe(0);
    await prisma.$transaction(tx => charge(tx, id));
    expect(await prisma.creditLedgerEntry.count({ where: { userId: uid, type: "DEBIT", refId: id } })).toBe(1);
  });
});
