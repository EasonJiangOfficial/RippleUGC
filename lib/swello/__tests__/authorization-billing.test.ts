import { beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
const f = vi.hoisted(() => ({ exempt: false, source: {} as any, funding: 0, charged: 0, transport: null as string | null, operations: [] as any[], debit: vi.fn(), refund: vi.fn(), stamp: undefined as any }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  scheduledPost: { findUnique: async () => ({ userId: "user", video: { ...f.source.video, userId: "user", sizeBytes: BigInt(100) } }) },
  $transaction: async (fn: (tx: unknown) => unknown) => fn({
    $queryRaw: async () => [],
    scheduledPost: { findUniqueOrThrow: async () => ({ publishTransport: f.transport }), update: async ({ data }: any) => { f.transport = data.publishTransport; } },
    campaign: { findUniqueOrThrow: async () => ({ defaultHashtags: "" }) },
    creditLedgerEntry: { findMany: async () => [] },
    creditAccount: { findUnique: async () => ({ id: "credit" }), findUniqueOrThrow: async () => ({ id: "credit", status: "ACTIVE" }) },
    swelloOperation: { findMany: async () => f.operations, updateMany: async ({ data }: any) => { f.stamp = data.authorizationSnapshot; f.operations.forEach(op => { op.authorizationSnapshot = f.stamp; }); return { count: f.operations.length }; } },
  }),
} }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: async () => "https://example.invalid/video.mp4" }));
vi.mock("@/lib/credits/tx", () => ({ CREDIT_TX_OPTIONS: {}, acquireCreditAccountLock: vi.fn() }));
vi.mock("@/lib/credits/refund", () => ({ refundableCredits: async () => ({ chargedCredits: f.charged, alreadyRefundedCredits: f.charged - f.funding, refundableCredits: f.funding }), refundCreditsInTx: (...args: unknown[]) => f.refund(...args) }));
vi.mock("@/lib/credits/debit", () => ({ debitCreditsInTx: (...args: unknown[]) => f.debit(...args), isCreditExempt: async () => f.exempt }));
vi.mock("@/lib/credits/kill-switch", () => ({ creditSpendRefusal: async () => ({ refused: false }) }));
vi.mock("@/lib/scheduling/hooks", () => ({ PREMIUM_POST_CREDITS: 0.5, SCHEDULED_POST_REF_TYPE: "SCHEDULED_POST", premiumPostChargeState: async () => ({ idempotencyKey: "stable-charge" }) }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: () => ({}) }));
vi.mock("../client", () => ({ validateSwelloScheduleInput: (value: unknown) => value }));
vi.mock("../operation-journal", () => ({ canonicalSwelloRequest: JSON.stringify, prepareSwelloOperationInTx: async (_tx: unknown, input: any) => {
  const target = f.source.targets.find((t: any) => t.accountMappingId === input.accountMappingId);
  const op = { id: `op-${input.accountMappingId}`, accountMappingId: input.accountMappingId, remoteAccountId: target.remoteAccountId, action: "SCHEDULE", revision: 1, state: "INTENT", firstAttemptAt: null, requestBody: input.requestBody, requestHash: createHash("sha256").update(JSON.stringify(input.requestBody)).digest("hex") };
  f.operations.push(op); return op;
} }));
vi.mock("../schedule-snapshot", () => ({ SWELLO_SOURCE_KIND: "ripple-swello-source-v2", buildSwelloScheduleSnapshotInTx: async () => f.source }));
// These fixtures carry their own facebookCrosspost; the deal stamp is covered by authorization-facebook-follow.test.ts.
vi.mock("@/lib/connected-account/boosted-facebook-crosspost", () => ({ inheritBoostedFacebookCrosspostForNewTargets: async () => 0 }));
const settle = vi.hoisted(() => ({ refuse: vi.fn(async () => ({ userId: "user", refundedCredits: 0 })), notify: vi.fn(async () => undefined) }));
vi.mock("../unknown-schedule-reconciliation", () => ({ refuseSwelloScheduleInTx: settle.refuse, notifySwelloScheduleRefused: settle.notify }));
import { authorizeSwelloSchedule, parseSwelloScheduleAuthorization } from "../authorization";
const run = () => authorizeSwelloSchedule({ userId: "user", scheduledPostId: "post", revision: 1, transport: "SWELLO" });
beforeEach(() => {
  f.exempt = false; f.funding = f.charged = 0; f.transport = null; f.operations = []; f.stamp = undefined;
  f.source = { kind: "ripple-swello-source-v2", campaignId: "campaign", scheduledAt: new Date(Date.now() + 86_400_000).toISOString(), description: "caption", hashtags: "", effectivePlan: "MAX", video: { id: "video", storagePath: "synthetic.mp4", sizeBytes: "100", mimeType: "video/mp4" }, targets: [
    { targetId: "ig", connectedAccountId: "ig", accountMappingId: "ig", remoteAccountId: 1, platform: "INSTAGRAM", facebookCrosspost: true },
    { targetId: "tt", connectedAccountId: "tt", accountMappingId: "tt", remoteAccountId: 2, platform: "TIKTOK" },
    { targetId: "yt", connectedAccountId: "yt", accountMappingId: "yt", remoteAccountId: 3, platform: "YOUTUBE" },
  ] };
  f.refund.mockReset().mockImplementation(async (_tx, input) => { f.funding -= input.credits; return { ok: true, refundedCredits: input.credits }; });
  f.debit.mockReset().mockImplementation(async (_tx, input) => { f.funding = input.unitCount * 0.5; f.charged += f.funding; return { ok: true, metered: true }; });
});
it("charges four platform units once while sending only three remote targets, and replays without debit", async () => {
  await run();
  expect(f.debit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ unitCount: 4, idempotencyKey: "stable-charge" }));
  expect(f.operations).toHaveLength(3);
  expect(f.operations[0].requestBody).toMatchObject({ accounts: [1], facebook_crosspost: true });
  expect(f.stamp.credit).toMatchObject({ required: 2, billing: { targetCredits: { ig: 1, tt: 0.5, yt: 0.5 } } });
  expect(parseSwelloScheduleAuthorization(f.stamp)).not.toBeNull();
  expect(await run()).toMatchObject({ replayed: true });
  expect(f.debit).toHaveBeenCalledOnce();
});
it.each([false, undefined])("charges three units when Facebook choice is %s", async choice => {
  f.source.targets[0].facebookCrosspost = choice;
  await run(); expect(f.stamp.credit.required).toBe(1.5);
});
it("sends facebook_crosspost false and bills Instagram as one platform for a link-drop downgrade", async () => {
  Object.assign(f.source.targets[0], { facebookCrosspost: false, facebookDowngraded: true });
  await run();
  expect(f.operations[0].requestBody).toMatchObject({ accounts: [1], facebook_crosspost: false });
  expect(f.stamp.credit).toMatchObject({ required: 1.5, billing: { targetCredits: { ig: 0.5, tt: 0.5, yt: 0.5 } } });
  expect(parseSwelloScheduleAuthorization(f.stamp)?.source.targets[0]).toMatchObject({ facebookDowngraded: true });
});
it("does not retroactively debit an already funded legacy post with Facebook on", async () => {
  f.funding = f.charged = 1.5;
  await run(); expect(f.debit).not.toHaveBeenCalled();
  expect(f.stamp.credit).toEqual({ accountId: "credit", required: 1.5, charged: 1.5, refunded: 0 });
  expect(await run()).toMatchObject({ replayed: true });
});
it("refuses a repriced legacy stamp even when the ledger matches it", async () => {
  f.funding = f.charged = 1.5;
  await run();
  f.stamp.credit.required = f.stamp.credit.charged = f.funding = f.charged = 3;
  expect(parseSwelloScheduleAuthorization(f.stamp)).toBeNull();
  await expect(run()).rejects.toMatchObject({ reason: "PRIOR_OPERATION" });
  expect(f.debit).not.toHaveBeenCalled();
});
it("refuses inconsistent legacy funding rather than topping up or refunding", async () => {
  f.funding = f.charged = 1;
  await expect(run()).rejects.toMatchObject({ reason: "FUNDING_CHANGED" });
  expect(f.debit).not.toHaveBeenCalled(); expect(f.operations).toHaveLength(0);
});
it("refuses a debit failure before preparing any remote operation", async () => {
  f.debit.mockResolvedValue({ ok: false });
  await expect(run()).rejects.toMatchObject({ reason: "CREDIT_REFUSED" });
  expect(f.operations).toHaveLength(0);
});
it("refuses a non-exempt user whose debit is not metered", async () => {
  f.debit.mockResolvedValue({ ok: true, metered: false, reason: "NOT_CREDIT_METERED" });
  await expect(run()).rejects.toMatchObject({ reason: "CREDIT_REFUSED" });
  expect(f.operations).toHaveLength(0);
});
it("retries the same pending post after funding and charges successfully only once", async () => {
  f.transport = "SWELLO_PENDING";
  f.debit.mockResolvedValueOnce({ ok: false });
  await expect(run()).rejects.toMatchObject({ reason: "CREDIT_REFUSED" });
  expect(f.operations).toHaveLength(0);

  // The real transaction rollback preserves SWELLO_PENDING.
  f.transport = "SWELLO_PENDING";
  f.debit.mockImplementation(async (_tx, input) => {
    f.funding = input.unitCount * 0.5;
    f.charged += f.funding;
    return { ok: true, metered: true };
  });
  expect(await run()).toMatchObject({ replayed: false });
  expect(await run()).toMatchObject({ replayed: true });
  expect(f.operations).toHaveLength(3);
  expect(f.charged).toBe(2);
});
it("revalidates the shared three-hour Boosted lead time before debit", async () => {
  f.source.scheduledAt = new Date(Date.now() + 2.5 * 3_600_000).toISOString();
  await expect(run()).rejects.toMatchObject({ reason: "LEAD_TIME" });
  expect(f.debit).not.toHaveBeenCalled();
  expect(f.operations).toHaveLength(0);
});
// Owner, 2026-10-16: "nothing was sent to swello". The earliest slot the door
// allowed (now + 3h) reached authorization 0.2 s later and was refused.
it("accepts the earliest door slot a moment after the save", async () => {
  f.source.scheduledAt = new Date(Date.now() + 3 * 3_600_000 - 1_000).toISOString();
  await expect(run()).resolves.toMatchObject({ replayed: false });
});
it("still refuses a lead past the five-minute pipeline grace", async () => {
  f.source.scheduledAt = new Date(Date.now() + 3 * 3_600_000 - 6 * 60_000).toISOString();
  await expect(run()).rejects.toMatchObject({ reason: "LEAD_TIME" });
});
it.each(["version", "total", "allocation"])("persisted parser fails closed on corrupt %s", async corruption => {
  await run();
  if (corruption === "version") f.stamp.credit.billing.version = 99;
  if (corruption === "total") f.stamp.credit.required = 1.5;
  if (corruption === "allocation") f.stamp.credit.billing.targetCredits.ig = 0.5;
  expect(parseSwelloScheduleAuthorization(f.stamp)).toBeNull();
  await expect(run()).rejects.toMatchObject({ reason: "PRIOR_OPERATION" });
  expect(f.debit).toHaveBeenCalledOnce();
});

// ─── Snapchat costs 0.5 like every platform (owner 2026-10-19); D5 an ineligible trial reel is refused, never billed ──
const SNAP = { targetId: "sc", connectedAccountId: "sc", accountMappingId: "sc", remoteAccountId: 747, platform: "SNAPCHAT" };
it("a Snapchat-only post debits 0.5 at authorization: one billed unit", async () => {
  f.source.targets = [SNAP];
  expect(await run()).toMatchObject({ operationIds: ["op-sc"], replayed: false });
  expect(f.debit).toHaveBeenCalledOnce();
  expect(f.debit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ unitCount: 1 }));
  expect(f.stamp.credit).toMatchObject({ accountId: "credit", required: 0.5, billing: { version: 1, rateVersion: 3, targetCredits: { sc: 0.5 } } });
  expect(parseSwelloScheduleAuthorization(f.stamp)).not.toBeNull();
});
it("a post whose only target is a refused trial reel debits nothing: the funded stamp requires 0 with a 0 billing share", async () => {
  settle.refuse.mockClear();
  f.source.targets = [{ ...f.source.targets[0], trialReel: true, trialReelRefused: true }];
  await run();
  expect(f.debit).not.toHaveBeenCalled();
  expect(f.stamp.credit).toEqual({ accountId: "credit", required: 0, charged: 0, refunded: 0, billing: { version: 1, rateVersion: 3, targetCredits: { ig: 0 } } });
  expect(parseSwelloScheduleAuthorization(f.stamp)).not.toBeNull();
});
it("a required-0 stamp WITHOUT billing on a funded account is not authority", async () => {
  settle.refuse.mockClear();
  f.source.targets = [{ ...f.source.targets[0], trialReel: true, trialReelRefused: true }];
  await run();
  const { billing: _billing, ...credit } = f.stamp.credit;
  expect(parseSwelloScheduleAuthorization({ ...f.stamp, credit })).toBeNull();
});
it("Instagram + Facebook + Snapchat charges three units: 1.5 credits", async () => {
  f.source.targets = [f.source.targets[0], SNAP];
  await run();
  expect(f.debit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ unitCount: 3 }));
  expect(f.stamp.credit).toMatchObject({ required: 1.5, billing: { targetCredits: { ig: 1, sc: 0.5 } } });
});
it("a legacy pre-funded post holds one unit per target, Snapchat included", async () => {
  f.source.targets = [f.source.targets[1], SNAP];
  f.funding = f.charged = 1;
  await run();
  expect(f.debit).not.toHaveBeenCalled();
  expect(f.stamp.credit).toEqual({ accountId: "credit", required: 1, charged: 1, refunded: 0 });
  expect(parseSwelloScheduleAuthorization(f.stamp)).not.toBeNull();
});
it("M1: a post pre-funded while Snapchat was free keeps its historic 0.5 charge, never FUNDING_CHANGED", async () => {
  f.source.targets = [f.source.targets[1], SNAP];
  f.funding = f.charged = 0.5;
  await run();
  expect(f.debit).not.toHaveBeenCalled();
  expect(f.stamp.credit).toEqual({ accountId: "credit", required: 0.5, charged: 0.5, refunded: 0 });
  expect(parseSwelloScheduleAuthorization(f.stamp)).not.toBeNull();
});
it("D5: an ineligible trial reel is refused on its own operation before any send, priced 0; the rest is charged and sent", async () => {
  settle.refuse.mockClear(); settle.notify.mockClear();
  Object.assign(f.source.targets[0], { trialReel: true, trialReelRefused: true });
  const result = await run();
  // TikTok + YouTube only; Instagram's Facebook unit is not charged either.
  expect(f.debit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ unitCount: 2 }));
  expect(f.stamp.credit).toMatchObject({ required: 1, billing: { targetCredits: { ig: 0, tt: 0.5, yt: 0.5 } } });
  expect(f.operations).toHaveLength(3);
  expect(f.operations[0].requestBody).toMatchObject({ trial_reel: true });
  expect(settle.refuse).toHaveBeenCalledOnce();
  expect(settle.refuse).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "op-ig", accountMappingId: "ig" }), expect.objectContaining({ refusalCode: "TRIAL_REEL_NOT_ELIGIBLE", level: "WARN" }));
  expect(result).toMatchObject({ replayed: false, refused: [{ operationId: "op-ig", code: "TRIAL_REEL_NOT_ELIGIBLE", creditsBack: false }] });
  expect(settle.notify).toHaveBeenCalledOnce();
  expect(settle.notify).toHaveBeenCalledWith(expect.objectContaining({ operationId: "op-ig", code: "TRIAL_REEL_NOT_ELIGIBLE" }));
});
it("an eligible trial reel costs like a normal reel and is sent as one", async () => {
  settle.refuse.mockClear();
  Object.assign(f.source.targets[0], { trialReel: true });
  await run();
  expect(f.stamp.credit).toMatchObject({ required: 2, billing: { targetCredits: { ig: 1, tt: 0.5, yt: 0.5 } } });
  expect(f.operations[0].requestBody).toMatchObject({ trial_reel: true, facebook_crosspost: true });
  expect(f.operations[1].requestBody).not.toHaveProperty("trial_reel");
  expect(settle.refuse).not.toHaveBeenCalled();
});
it("D6: a pre-funded post whose trial reel became ineligible returns that unit and still sends the rest", async () => {
  settle.refuse.mockClear();
  Object.assign(f.source.targets[0], { trialReel: true, trialReelRefused: true });
  f.funding = f.charged = 1.5; // one legacy unit each for IG, TikTok, YouTube
  const result = await run();
  expect(f.debit).not.toHaveBeenCalled();
  expect(f.refund).toHaveBeenCalledOnce();
  expect(f.refund).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ credits: 0.5, refId: "post", idempotencyKey: "swello:trial-reel-refused:post:r1" }));
  expect(f.stamp.credit).toEqual({ accountId: "credit", required: 1, charged: 1.5, refunded: 0.5 });
  expect(result).toMatchObject({ replayed: false, refused: [{ operationId: "op-ig", code: "TRIAL_REEL_NOT_ELIGIBLE", creditsBack: true }] });
  // F3: the PostLog line says the unit came back.
  expect(settle.refuse).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ message: expect.stringContaining("and the credits for it are back") }));
  expect(await run()).toMatchObject({ replayed: true });
  expect(f.refund).toHaveBeenCalledOnce();
});
it("N4: an exempt, partly-funded post keeps its held unit for the siblings: no trial reel refund unless the funding is exactly sibling price + refused unit", async () => {
  settle.refuse.mockClear();
  Object.assign(f.source.targets[0], { trialReel: true, trialReelRefused: true });
  // Funded 0.5 before the owner became exempt; TikTok + YouTube now cost 1.
  f.exempt = true; f.funding = f.charged = 0.5;
  const result = await run();
  expect(f.refund).not.toHaveBeenCalled();
  expect(f.debit).not.toHaveBeenCalled();
  expect(f.stamp.credit).toEqual({ exempt: true, accountId: "credit", required: 0.5, charged: 0.5, refunded: 0 });
  expect(result).toMatchObject({ replayed: false, refused: [{ operationId: "op-ig", code: "TRIAL_REEL_NOT_ELIGIBLE" }] });
});
it("AUTH-NOTICE: the refusal is logged without a credits claim, and a replay re-sends a notice the crash lost", async () => {
  settle.refuse.mockClear(); settle.notify.mockReset();
  Object.assign(f.source.targets[0], { trialReel: true, trialReelRefused: true });
  // The process dies after the commit, before the notice is written.
  settle.notify.mockRejectedValueOnce(Error("crash after commit"));
  await expect(run()).rejects.toThrow("crash after commit");
  expect(settle.refuse).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ message: "Boosted posting: Instagram hasn't turned on trial reels for this account yet, so this one wasn't posted. Your other platforms still post." }));
  // Mark the op as the refusal left it, then replay.
  Object.assign(f.operations[0], { state: "REFUSED", refusalCode: "TRIAL_REEL_NOT_ELIGIBLE", remoteContentId: null, remotePostId: null });
  settle.notify.mockResolvedValue(undefined);
  expect(await run()).toMatchObject({ replayed: true, refused: [{ operationId: "op-ig", code: "TRIAL_REEL_NOT_ELIGIBLE", creditsBack: false }] });
  // F6: the replay itself sends it (the first, crashed call does not count).
  expect(settle.notify).toHaveBeenCalledTimes(2);
  expect(settle.notify).toHaveBeenLastCalledWith(expect.objectContaining({ operationId: "op-ig", code: "TRIAL_REEL_NOT_ELIGIBLE", scheduledPostId: "post" }));
  expect(f.debit).toHaveBeenCalledOnce();
});
