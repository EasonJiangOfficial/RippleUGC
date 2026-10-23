import { describe, it, expect, vi, beforeEach } from "vitest";
const mocks = vi.hoisted(() => ({
  repair: vi.fn(), after: vi.fn(), session: vi.fn(), guard: vi.fn(), grant: vi.fn(), account: vi.fn(), completeBeforeClaim: false, failClaim: false, claims: 0, creditTouched: [] as string[], user: {} as Record<string, unknown>,
}));
// ⛔ NO CREDIT GRANT (owner, 2026-10-23: "Don't offer any credits."). Any call
// on a credit table inside the claim transaction is recorded here and must
// stay empty.
const creditTable = (model: string) => new Proxy({}, { get: (_t, op) => async () => { mocks.creditTouched.push(`${model}.${String(op)}`); return null; } });
vi.mock("@/lib/discord/ensure-user-channels", () => ({ ensureUserDiscordChannels: mocks.repair }));
vi.mock("next/server", async importOriginal => ({ ...await importOriginal<typeof import("next/server")>(), after: mocks.after }));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: mocks.guard }));
vi.mock("@/lib/credits/account", () => ({ getOrCreateCreditAccountInTx: mocks.account }));
vi.mock("@/lib/credits/ledger", () => ({ postCreditEntryInTx: mocks.grant }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
  const before = { ...mocks.user };
  try { return await fn({ user: {
    findUnique: async () => ({ ...mocks.user }),
    findUniqueOrThrow: async () => ({ ...mocks.user }),
    updateMany: async ({ data }: { data: Record<string, unknown> }) => {
      if (mocks.completeBeforeClaim) mocks.user.creatorTrialCompletedAt = new Date();
      if (mocks.user.creatorTrialAcceptedAt || mocks.user.creatorTrialCompletedAt) return { count: 0 };
      Object.assign(mocks.user, data);
      if (mocks.failClaim) { mocks.failClaim = false; throw new Error("claim write failed"); }
      mocks.claims++; return { count: 1 };
    },
  }, creditLedgerEntry: creditTable("creditLedgerEntry"), creditCycleEvent: creditTable("creditCycleEvent"), creditAccount: creditTable("creditAccount") }); } catch (e) { mocks.user = before; throw e; }
} } }));
import { POST } from "../route";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.completeBeforeClaim = false;
  mocks.failClaim = false;
  mocks.claims = 0;
  mocks.creditTouched = [];
  mocks.session.mockResolvedValue({ userId: "creator", error: null });
  mocks.guard.mockResolvedValue(null);
  mocks.account.mockResolvedValue({ id: "credit-account" });
  mocks.grant.mockResolvedValue({});
  mocks.user = { id: "creator", role: "CREATOR", plan: "FREE", isCreatorEnabled: true, isCoachingAccount: false,
    stripeSubscriptionId: null, creatorTrialOfferAt: new Date(), creatorTrialAcceptedAt: null,
    trialEndsAt: null, trialDecisionMade: true };
});
describe("POST creator trial acceptance", () => {
  // SPEC CHANGED 2026-10-23: this used to assert a 20-credit GRANT.
  it("stamps an eligible unpaid creator's trial once, with no credit grant and no subscription billing", async () => {
    expect((await POST()).status).toBe(200);
    expect((await POST()).status).toBe(200);
    expect(mocks.claims).toBe(1);
    expect(mocks.user.creatorTrialAcceptedAt).toBeInstanceOf(Date);
    expect(mocks.user.trialEndsAt).toBeInstanceOf(Date);
    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.account).not.toHaveBeenCalled();
    expect(mocks.creditTouched).toEqual([]);
    expect(mocks.user.stripeSubscriptionId).toBeNull();
    expect(mocks.user.plan).toBe("FREE");
  });
  it.each(["sub_catalyst", "sub_legacy", "operator_granted"])("refuses an existing paid subscription %s without granting credits", async subscriptionId => {
    mocks.user.stripeSubscriptionId = subscriptionId;
    expect((await POST()).status).toBe(403);
    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.user.creatorTrialAcceptedAt).toBeNull();
    expect(mocks.user.stripeSubscriptionId).toBe(subscriptionId);
  });
  it("serializes repeated claims through the acceptance CAS", async () => {
    const responses = await Promise.all([POST(), POST()]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    expect(mocks.claims).toBe(1);
    expect(mocks.creditTouched).toEqual([]);
  });
  it("refuses a claim when a paid choice completes after the initial read", async () => {
    mocks.completeBeforeClaim = true;
    expect((await POST()).status).toBe(409);
    expect(mocks.grant).not.toHaveBeenCalled();
  });
  // SPEC CHANGED 2026-10-23: the failing step used to be the ledger grant;
  // with no grant, the claim write itself is what can fail and roll back.
  it("rolls acceptance back when the claim write fails", async () => {
    mocks.failClaim = true;
    await expect(POST()).rejects.toThrow("claim write failed");
    expect(mocks.user.creatorTrialAcceptedAt).toBeNull();
    expect((await POST()).status).toBe(200);
  });
  // SPEC CHANGED 2026-10-23: this used to assert the native grant key and that
  // an old 27.5-credit grant was not replayed. Nothing is read or written now.
  it("continues an active native trial without extending its clock or touching credits", async () => {
    const endsAt = new Date(Date.now() + 2 * 86400000);
    Object.assign(mocks.user, { stripeSubscriptionId: null, trialEndsAt: endsAt, trialDecisionMade: false });
    const response = await POST();
    expect((await response.json()).trialEndsAt).toBe(endsAt.toISOString());
    expect(mocks.user.trialEndsAt).toEqual(endsAt);
    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.creditTouched).toEqual([]);
  });
  it.each([{ role: "CREATOR", isCreatorEnabled: false }, { role: "BRAND", isCreatorEnabled: true }])("accepts the canonical creator-capable shape %j", async changes => {
    Object.assign(mocks.user, changes);
    expect((await POST()).status).toBe(200);
  });
  it("refuses tomorrow offer before its start time", async () => {
    mocks.user.creatorTrialOfferAt = new Date(Date.now() + 86400000);
    expect((await POST()).status).toBe(403);
    expect(mocks.grant).not.toHaveBeenCalled();
  });
  it.each([{ creatorTrialOfferAt: null }, { isCoachingAccount: true }, { role: "BRAND", isCreatorEnabled: false }, { role: "VA", isCreatorEnabled: true }, { plan: "ADMIN" }])("refuses ineligible account %j", async (changes) => {
    Object.assign(mocks.user, changes);
    expect((await POST()).status).toBe(403);
    expect(mocks.grant).not.toHaveBeenCalled();
  });
  it("honors session and impersonation guards", async () => {
    mocks.guard.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await POST()).status).toBe(403);
    mocks.session.mockResolvedValueOnce({ error: new Response(null, { status: 401 }) });
    expect((await POST()).status).toBe(401);
    expect(mocks.grant).not.toHaveBeenCalled();
  });
});

it("repairs already-linked Discord channels after successful trial commit, including a replay", async () => {
  mocks.user.discordUserId = "123456789012345678";
  for (let i = 0; i < 2; i++) {
    expect((await POST()).status).toBe(200);
    expect(mocks.repair).toHaveBeenCalledTimes(i);
    expect(mocks.after).toHaveBeenCalledTimes(i + 1);
    await mocks.after.mock.calls[i][0]();
  }
  expect(mocks.repair).toHaveBeenNthCalledWith(1, "creator");
  expect(mocks.repair).toHaveBeenCalledTimes(2);
  expect(mocks.claims).toBe(1);
  expect(mocks.grant).not.toHaveBeenCalled();
});
it("does not provision Discord when the claim transaction rolls back", async () => {
  mocks.failClaim = true;
  await expect(POST()).rejects.toThrow("claim write failed");
  expect(mocks.after).not.toHaveBeenCalled();
  expect(mocks.repair).not.toHaveBeenCalled();
});
it("does not provision for a refused trial claim", async () => {
  mocks.user.creatorTrialCompletedAt = new Date();
  expect((await POST()).status).toBe(409);
  expect(mocks.after).not.toHaveBeenCalled();
});
