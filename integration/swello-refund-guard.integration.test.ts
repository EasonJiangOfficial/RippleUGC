import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
import { prisma as appDb } from "@/lib/prisma";
import { postCreditEntryInTx } from "@/lib/credits/ledger";
import { refundCreditsInTx } from "@/lib/credits/refund";
import { premiumPostChargeState, scheduledPostChargeKey } from "@/lib/scheduling/hooks";
import { acquireCreditAccountLock } from "@/lib/credits/tx";

/**
 * REAL-POSTGRES GUARDS ON `refundCreditsInTx` FOR A SCHEDULED_POST REFERENCE.
 *
 * Live on main: the review-link undo (lib/review-link/cancel.ts) refunds a
 * post charged before Boosted posting ended, as does the tutorial cleanup
 * route, and EDIT refunds share the same lock and bound.
 *
 * BOOSTED POSTING HAS ENDED (#1834), so no NEW scheduled-post debit can be
 * posted (`debitCreditsInTx` refuses PREMIUM_POST) and no Swello authorization
 * can claim a post. The historical charge is therefore seeded straight onto
 * the ledger, exactly as a pre-retirement debit sits there today, and a
 * claimed transport is written directly. The scenarios that needed a live
 * `authorizeSwelloSchedule` (authorization racing a refund, partial funding
 * refusing authorization) are unreachable and are not restored.
 */
const db = makeTestPrisma();
const uid = "swello-refund-creator", other = "swello-refund-other", postId = "swello-refund-post";
async function clear() {
  await db.scheduledPost.deleteMany({ where: { id: postId } });
  await db.creditLedgerEntry.deleteMany({ where: { userId: uid } });
  await db.creditAccount.deleteMany({ where: { userId: uid } });
  await db.user.deleteMany({ where: { id: { in: [uid, other] } } });
}
beforeEach(async () => {
  vi.restoreAllMocks();
  await clear();
  await db.creditKillSwitch.upsert({ where: { id: "default" }, create: { id: "default", engaged: false }, update: { engaged: false } });
  await db.user.createMany({ data: [{ id: uid, email: `${uid}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true }, { id: other, email: `${other}@example.invalid`, role: "CREATOR", plan: "PRO", trialDecisionMade: true }] });
  await db.scheduledPost.create({ data: { id: postId, userId: uid, description: "fixture", scheduledAt: new Date(Date.now() + 86_400_000) } });
  const account = await db.creditAccount.create({ data: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 10, idempotencyKey: `${uid}:grant` }));
});
afterAll(async () => { await clear(); await Promise.all([db.$disconnect(), appDb.$disconnect()]); });
const balance = async () => Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).balanceCredits);
/** The historical charge: one credit against the post, under its canonical key. */
const debit = async () => {
  const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
  await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "DEBIT", amountCredits: -1, unitCount: 2, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: scheduledPostChargeKey(postId) }));
};
const refund = (credits: number) => db.$transaction(tx => refundCreditsInTx(tx, { userId: uid, refType: "SCHEDULED_POST", refId: postId, credits, idempotencyKey: `${postId}:fixture-refund` }));
function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
const args = (key: string) => ({ userId: uid, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: key });
const claimTransport = (transport: string) => db.scheduledPost.update({ where: { id: postId }, data: { publishTransport: transport } });

describe("Scheduled-post refund ownership under the credit lock", () => {
  it("distinct concurrent refund keys cannot both spend the same bound", async () => {
    await debit();
    const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    const locked = barrier(), release = barrier();
    const blocker = db.$transaction(async tx => { await acquireCreditAccountLock(tx, account.id); locked.release(); await release.promise; }, { timeout: 10000 });
    await locked.promise;
    const requests = ["one", "two"].map(key => db.$transaction(tx => refundCreditsInTx(tx, args(key)), { timeout: 10000 }));
    await new Promise(r => setTimeout(r, 200)); release.release(); await blocker;
    const results = await Promise.all(requests);
    expect(results.filter(r => r.ok)).toHaveLength(1);
    expect(await balance()).toBe(10);
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND" } })).toBe(1);
  });
  it("a transport committed while the refund waits on the credit lock wins: no refund, no version bump", async () => {
    await debit();
    const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
    const locked = barrier(), release = barrier();
    const owner = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "ScheduledPost" WHERE id = ${postId} FOR UPDATE`;
      await acquireCreditAccountLock(tx, account.id);
      await tx.scheduledPost.update({ where: { id: postId }, data: { publishTransport: "SWELLO" } });
      locked.release(); await release.promise;
    }, { timeout: 10000 });
    await locked.promise;
    const outcome = db.$transaction(tx => refundCreditsInTx(tx, args("blocked")), { timeout: 10000 }).then(value => ({ value }), error => ({ error }));
    await new Promise(r => setTimeout(r, 100)); release.release(); await owner;
    expect(await outcome).toMatchObject({ error: { name: "ScheduledPostRefundRefusal", reason: "TRANSPORT_OWNED" } });
    expect(await balance()).toBe(9);
    expect((await db.creditAccount.findUniqueOrThrow({ where: { userId: uid } })).version).toBe(account.version);
  });
  it("a transport refusal rolls back a caller's preceding state change", async () => {
    await debit(); await claimTransport("SWELLO");
    const prior = await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } });
    await expect(db.$transaction(async tx => {
      await tx.scheduledPost.update({ where: { id: postId }, data: { description: "must roll back" } });
      return refundCreditsInTx(tx, args("state-change"));
    })).rejects.toMatchObject({ reason: "TRANSPORT_OWNED" });
    expect((await db.scheduledPost.findUniqueOrThrow({ where: { id: postId } })).description).toBe(prior.description);
    expect(await balance()).toBe(9);
  });
  it("frozen accounts deny fresh refunds and acknowledge exact prior receipts", async () => {
    await debit(); await refund(0.5);
    await db.creditAccount.update({ where: { userId: uid }, data: { status: "FROZEN" } });
    expect(await refund(0.5)).toMatchObject({ ok: true, duplicate: true });
    await expect(db.$transaction(tx => refundCreditsInTx(tx, args("frozen-fresh")))).rejects.toMatchObject({ name: "CreditAccountFrozenError" });
    expect(await balance()).toBe(9.5);
  });
  it("an exact prior refund still replays after a transport claim; a fresh key refuses", async () => {
    await debit(); await refund(1); await claimTransport("SWELLO");
    expect(await refund(1)).toMatchObject({ ok: true, duplicate: true, refundedCredits: 1 });
    await expect(db.$transaction(tx => refundCreditsInTx(tx, args("fresh")))).rejects.toMatchObject({ reason: "TRANSPORT_OWNED" });
    await expect(refund(0.5)).rejects.toMatchObject({ name: "IdempotencyPayloadMismatchError" });
    expect(await balance()).toBe(10);
  });
  it.each(["SWELLO", "FUTURE_PROVIDER"])("refuses new refund for %s", async transport => {
    await debit(); await claimTransport(transport);
    await expect(refund(1)).rejects.toMatchObject({ name: "ScheduledPostRefundRefusal", reason: "TRANSPORT_OWNED" });
    expect(await balance()).toBe(9);
  });
  it("refuses another owner's post even if caller has a debit reference", async () => {
    await debit(); await db.scheduledPost.update({ where: { id: postId }, data: { userId: other } });
    await expect(refund(1)).rejects.toMatchObject({ reason: "OWNER_MISMATCH" }); expect(await balance()).toBe(9);
  });
  it("preserves a missing legacy post's reference-bound refund", async () => {
    await debit(); await db.scheduledPost.delete({ where: { id: postId } });
    expect(await refund(1)).toMatchObject({ ok: true, duplicate: false }); expect(await balance()).toBe(10);
    // The bound still holds: a second, fresh key finds nothing left.
    expect(await db.$transaction(tx => refundCreditsInTx(tx, args("again")))).toMatchObject({ ok: false, reason: "NOTHING_TO_REFUND" });
  });
});

/**
 * THE REFUND-EPOCH KEY, LIVE THROUGH THE REVIEW-LINK UNDO. `lib/review-link/cancel.ts`
 * asks `premiumPostChargeState` for the post's ledger-derived key and refunds
 * under `${key}:link-approval-undo-refund`. The key gains `@r<refunded>` once a
 * refund has landed, so each charge -> refund cycle gets its own key while a
 * retry inside one cycle collapses. No new charge can be made since #1834, so
 * the epochs are seeded as the historical ledger rows they are, each under the
 * key the derivation names at that moment.
 */
describe("refund epochs derived from the ledger (review-link undo key)", () => {
  const account = () => db.creditAccount.findUniqueOrThrow({ where: { userId: uid } });
  /** One historical charge, keyed by the derivation; concurrent copies collapse. */
  const seedCharge = async () => {
    const { id } = await account();
    await Promise.all(Array.from({ length: 3 }, () => db.$transaction(async tx => {
      const { idempotencyKey } = await premiumPostChargeState(uid, postId, tx);
      await postCreditEntryInTx(tx, { creditAccountId: id, type: "DEBIT", amountCredits: -2, unitCount: 4, refType: "SCHEDULED_POST", refId: postId, idempotencyKey });
    })));
  };
  /** The undo's refund, exactly as cancel.ts keys it; concurrent copies collapse. */
  const undoRefund = () => Promise.all(Array.from({ length: 3 }, () => db.$transaction(async tx => {
    const { paid, idempotencyKey } = await premiumPostChargeState(uid, postId, tx);
    return paid ? refundCreditsInTx(tx, { userId: uid, refType: "SCHEDULED_POST", refId: postId, idempotencyKey: `${idempotencyKey}:link-approval-undo-refund` }) : null;
  })));
  it("orders epochs beyond one digit, one debit and one refund per cycle, independent of timestamps", async () => {
    for (let cycle = 0; cycle < 6; cycle++) { await seedCharge(); await undoRefund(); }
    await seedCharge();
    const debits = await db.creditLedgerEntry.findMany({ where: { userId: uid, type: "DEBIT", refId: postId } });
    const base = scheduledPostChargeKey(postId);
    expect(debits.map(e => e.idempotencyKey).sort()).toEqual([base, ...[2, 4, 6, 8, 10, 12].map(n => `${base}@r${n}`)].sort());
    expect(await premiumPostChargeState(uid, postId)).toEqual({ paid: true, idempotencyKey: `${base}@r12` });
    expect(await db.creditLedgerEntry.count({ where: { userId: uid, type: "REFUND", refId: postId } })).toBe(6);
    await undoRefund();
    const refunds = await db.creditLedgerEntry.findMany({ where: { userId: uid, type: "REFUND", refId: postId } });
    expect(refunds).toHaveLength(7);
    expect(new Set(refunds.map(e => e.idempotencyKey)).size).toBe(7);
    expect(refunds.map(e => e.idempotencyKey)).toContain(`${base}@r12:link-approval-undo-refund`);
    expect(await balance()).toBe(10);
    expect(await premiumPostChargeState(uid, postId)).toMatchObject({ paid: false });
  });
});
