import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";

// Only request identity is stubbed. The handler, Prisma transactions, CAS,
// account creation, advisory locks and credit ledger run against real Postgres.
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
  await db.creditLedgerEntry.deleteMany({ where: { userId: { in: ids } } });
  await db.creditAccount.deleteMany({ where: { userId: { in: ids } } });
  await db.user.deleteMany({ where: { id: { in: ids } } });
  await db.$disconnect();
  await handlerDb.$disconnect();
});

describe("creator rollout claim on real Postgres", () => {
  it("concurrent paid creator claims grant exactly once and retry preserves the clock and billing", async () => {
    const id = await creator("paid");
    const replies = await Promise.all(Array.from({ length: 8 }, () => POST()));
    expect(replies.map(r => r.status)).toEqual(Array(8).fill(200));
    const ends = await Promise.all(replies.map(async r => (await r.json()).trialEndsAt));
    expect(new Set(ends).size).toBe(1);
    const claimed = await db.user.findUniqueOrThrow({ where: { id } });
    const account = await db.creditAccount.findUniqueOrThrow({ where: { userId: id } });
    expect(Number(account.balanceCredits)).toBe(30);
    expect(await db.creditLedgerEntry.count({ where: { userId: id } })).toBe(1);
    expect(claimed.plan).toBe("PRO");
    expect(claimed.stripeSubscriptionId).toBe("sub_test_paid");
    expect((await POST()).status).toBe(200);
    const replayed = await db.user.findUniqueOrThrow({ where: { id } });
    expect(replayed.creatorTrialAcceptedAt).toEqual(claimed.creatorTrialAcceptedAt);
    expect(replayed.trialEndsAt).toEqual(claimed.trialEndsAt);
    expect(await db.creditLedgerEntry.count({ where: { userId: id } })).toBe(1);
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

  it("rolls the claim and clock back when the real ledger rejects a frozen account, then retries once", async () => {
    const id = await creator("rollback");
    const account = await db.creditAccount.create({ data: { userId: id, status: "FROZEN" } });
    await expect(POST()).rejects.toThrow();
    const rejected = await db.user.findUniqueOrThrow({ where: { id } });
    expect(rejected.creatorTrialAcceptedAt).toBeNull();
    expect(rejected.creatorTrialGrantedAt).toBeNull();
    expect(rejected.trialEndsAt).toBeNull();
    expect(rejected.trialDecisionMade).toBe(true);
    expect(await db.creditLedgerEntry.count({ where: { userId: id } })).toBe(0);
    await db.creditAccount.update({ where: { id: account.id }, data: { status: "ACTIVE" } });
    expect((await POST()).status).toBe(200);
    expect(Number((await db.creditAccount.findUniqueOrThrow({ where: { id: account.id } })).balanceCredits)).toBe(30);
    expect(await db.creditLedgerEntry.count({ where: { userId: id } })).toBe(1);
  });
});
