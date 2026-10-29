import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";

// Only request identity is stubbed. The handler, Prisma transactions and CAS
// run against real Postgres, and the credit tables are read back for real.
const identity = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: identity.userId, error: null }) }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/prisma", async () => {
  const { makeTestPrisma } = await import("./db");
  return { prisma: makeTestPrisma() };
});
// Next request lifecycle is collected, never started by this ledger fixture.
const deferred = vi.hoisted(() => ({tasks: [] as Array<() => Promise<void>>}));
vi.mock("next/server", async original => ({...await original<typeof import("next/server")>(),after:(task:()=>Promise<void>)=>deferred.tasks.push(task)}));
vi.mock("@/lib/discord/ensure-user-channels", () => ({ensureUserDiscordChannels:async()=>{throw new Error("Ledger fixture must not run external channel repair");}}));
import { POST } from "@/app/api/pricing/decision/trial/route";
import { TRIAL_DURATION_MS } from "@/lib/trial-duration";
import { prisma as handlerDb } from "@/lib/prisma";
import { postCreditEntryInTx } from "@/lib/credits/ledger";

const db = makeTestPrisma();
const prefix = `trial-race-${process.pid}-${Date.now()}`;
const ids: string[] = [];
async function creator(suffix: string, extra = {}) {
  const id = `${prefix}-${suffix}`;
  ids.push(id);
  await db.user.create({ data: {
    id, email: `${id}@ripple.test`, role: "CREATOR", isCreatorEnabled: true,
    plan: "PRO", stripeSubscriptionId: `sub_test_${suffix}`,
    trialDecisionMade: true, creatorTrialOfferAt: new Date(Date.now() - 60_000), ...extra,
  } });
  identity.userId = id;
  return id;
}
beforeAll(async () => { await db.$connect(); });
afterAll(async () => {
  await db.creditCycleEvent.deleteMany({ where: { userId: { in: ids } } });
  await db.creditLedgerEntry.deleteMany({ where: { userId: { in: ids } } });
  await db.creditAccount.deleteMany({ where: { userId: { in: ids } } });
  await db.user.deleteMany({ where: { id: { in: ids } } });
  await db.$disconnect();
  await handlerDb.$disconnect();
});

describe("creator rollout claim on real Postgres", () => {
  it("concurrent paid creator claims are refused without changing the paid plan", async () => {
    const id = await creator("paid");
    const replies = await Promise.all(Array.from({ length: 8 }, () => POST()));
    expect(replies.map(r => r.status)).toEqual(Array(8).fill(403));
    const claimed = await db.user.findUniqueOrThrow({ where: { id } });
    expect(await db.creditAccount.findUnique({ where: { userId: id } })).toBeNull();
    expect(await db.creditLedgerEntry.count({ where: { userId: id } })).toBe(0);
    expect(claimed.plan).toBe("PRO");
    expect(claimed.stripeSubscriptionId).toBe("sub_test_paid");
    expect(claimed.creatorTrialAcceptedAt).toBeNull();
    expect((await POST()).status).toBe(403);
    const replayed = await db.user.findUniqueOrThrow({ where: { id } });
    expect(replayed.creatorTrialAcceptedAt).toBeNull();
    expect(replayed.trialEndsAt).toEqual(claimed.trialEndsAt);
    expect(await db.creditLedgerEntry.count({ where: { userId: id } })).toBe(0);
  });

  it("continues a native trial without extending its clock or adding to an old 27.5-credit grant", async () => {
    const end = new Date(Date.now() + 2 * 86400000);
    const id = await creator("native", { plan: "MAX", stripeSubscriptionId: null, trialDecisionMade: false, trialEndsAt: end });
    const account = await db.creditAccount.create({ data: { userId: id } });
    await db.$transaction(tx => postCreditEntryInTx(tx, { creditAccountId: account.id, type: "GRANT", amountCredits: 27.5, refType: "TRIAL", refId: id, idempotencyKey: `credit-trial-grant:${account.id}` }));
    const replies = await Promise.all([POST(), POST()]);
    for (const reply of replies) expect((await reply.json()).trialEndsAt).toBe(end.toISOString());
    expect((await db.user.findUniqueOrThrow({ where: { id } })).trialEndsAt).toEqual(end);
    expect(Number((await db.creditAccount.findUniqueOrThrow({ where: { id: account.id } })).balanceCredits)).toBe(27.5);
    expect(await db.creditLedgerEntry.count({ where: { userId: id } })).toBe(1);
  });

  // ⛔ SPEC CHANGED 2026-10-23 (owner: "Don't offer any credits."). This case
  // used to prove the claim rolled back when the ledger GRANT failed. There is
  // no grant now, so it proves the opposite half: the clock is stamped and not
  // one credit row is written.
  it("stamps the trial clock once and writes no CreditLedgerEntry or CreditCycleEvent", async () => {
    const id = await creator("fresh", { plan: "MAX", stripeSubscriptionId: null, trialDecisionMade: false });
    const replies = await Promise.all(Array.from({ length: 8 }, () => POST()));
    expect(replies.map(r => r.status)).toEqual(Array(8).fill(200));
    const claimed = await db.user.findUniqueOrThrow({ where: { id } });
    expect(claimed.creatorTrialAcceptedAt).not.toBeNull();
    expect(claimed.creatorTrialGrantedAt).not.toBeNull();
    expect(claimed.trialEndsAt?.getTime()).toBe(claimed.creatorTrialAcceptedAt!.getTime() + TRIAL_DURATION_MS);
    expect(claimed.trialDecisionMade).toBe(false);
    const bodies = await Promise.all(replies.map(r => r.json()));
    for (const body of bodies) expect(body.trialEndsAt).toBe(claimed.trialEndsAt!.toISOString());
    expect(await db.creditAccount.findUnique({ where: { userId: id } })).toBeNull();
    expect(await db.creditLedgerEntry.count({ where: { userId: id } })).toBe(0);
    expect(await db.creditCycleEvent.count({ where: { userId: id } })).toBe(0);
  });

  it("writes no credit row for a creator who already holds a credit account", async () => {
    const id = await creator("funded", { plan: "MAX", stripeSubscriptionId: null, trialDecisionMade: false });
    await db.creditAccount.create({ data: { userId: id } });
    expect((await POST()).status).toBe(200);
    const claimed = await db.user.findUniqueOrThrow({ where: { id } });
    expect(claimed.creatorTrialAcceptedAt).not.toBeNull();
    expect(claimed.trialEndsAt).not.toBeNull();
    expect(Number((await db.creditAccount.findUniqueOrThrow({ where: { userId: id } })).balanceCredits)).toBe(0);
    expect(await db.creditLedgerEntry.count({ where: { userId: id } })).toBe(0);
    expect(await db.creditCycleEvent.count({ where: { userId: id } })).toBe(0);
  });
});
