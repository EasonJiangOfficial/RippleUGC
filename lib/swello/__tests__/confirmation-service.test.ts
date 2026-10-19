import { afterEach, beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ proof: vi.fn(), send: vi.fn(), owned: vi.fn(), attempt: null as any, operation: null as any, updates: vi.fn(), transactions: Promise.resolve(), strandedSiblings: [] as Array<{ id: string }>, ledger: [] as string[], hideOuterOnce: false }));
vi.mock("../authorized-claim", () => ({ validateSwelloScheduleClaimInTx: f.proof }));
vi.mock("../confirmation-sender", () => ({ sendSwelloConfirmation: f.send }));
const settle = vi.hoisted(() => ({ refuse: vi.fn(async (_tx: unknown, op: any) => { op.state = "REFUSED"; return { userId: "owner", refundedCredits: 0.5 }; }), notify: vi.fn(async () => undefined) }));
vi.mock("../unknown-schedule-reconciliation", () => ({ NOT_RECEIVED: "NOT_RECEIVED", refuseSwelloScheduleInTx: settle.refuse, notifySwelloScheduleRefused: settle.notify }));
vi.mock("@/lib/prisma", () => {
  const tx = { $queryRaw: vi.fn(), postLog: { create: vi.fn(async () => ({})) }, swelloConfirmationAttempt: {
    findUnique: async () => f.attempt, findFirst: async () => f.attempt,
    create: async ({ data }: any) => { if (f.attempt) throw Error("unique operation"); return f.attempt = { id: "attempt", state: "ATTEMPTING", ...data }; },
    update: async ({ data }: any) => Object.assign(f.attempt, data),
  }, swelloOperation: {
    findFirst: async () => f.operation,
    findMany: async ({ where }: any) => where.refusalCode === "SIBLING_REFUSED" ? f.strandedSiblings : [],
    updateMany: async ({ where, data }: any) => { if (f.operation.version !== where.version || f.operation.state !== where.state || f.operation.attemptToken !== where.attemptToken) return { count: 0 }; f.updates(data); Object.assign(f.operation, data, { version: f.operation.version + 1 }); return { count: 1 }; },
    update: async ({ data }: any) => { f.updates(data); return Object.assign(f.operation, data, { version: f.operation.version + 1 }); },
  } };
  return { prisma: { creditLedgerEntry: { findMany: async ({ where }: any) => where.idempotencyKey.in.filter((key: string) => f.ledger.includes(key)).map(() => ({ amountCredits: { toNumber: () => 0.5 } })) }, swelloConfirmationAttempt: { findFirst: async ({ where }: any) => { if (f.hideOuterOnce) { f.hideOuterOnce = false; return null; } return where.userId === "owner" ? f.attempt : null; } }, swelloOperation: { findFirst: f.owned },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => { const result = f.transactions.then(() => fn(tx)); f.transactions = result.then(() => undefined, () => undefined); return result; },
  } };
});
import { confirmSwelloWarnings } from "../confirmation-service";
const input = { userId: "owner", scheduledPostId: "post", operationId: "op", expectedVersion: 2 };
afterEach(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.clearAllMocks(); f.transactions = Promise.resolve(); f.attempt = null; f.strandedSiblings = []; f.ledger = ["swello:share:op"];
  vi.stubEnv("SWELLO_API_KEY", "synthetic"); vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
  f.operation = { id: "op", accountMappingId: "mapping", scheduledPostId: "post", state: "CONFIRMATION_REQUIRED", version: 2, attemptToken: "original", requestHash: "hash", requestBody: { caption: "original" }, confirmationWarningEvidence: { codes: ["duplicate_video"], attemptToken: "original", requestHash: "hash", version: 2 } };
  f.owned.mockImplementation(async ({ where }) => where.scheduledPost.userId === "owner" ? { id: "op" } : null);
  f.proof.mockImplementation(async () => ({ current: { ...f.operation }, source: { targets: [{ accountMappingId: "mapping", platform: "INSTAGRAM" }] } }));
  f.send.mockResolvedValue({ status: "UNKNOWN" });
});
it("two racing clicks commit one attempt before one send, then remain nonretryable", async () => {
  f.send.mockImplementation(async (operation) => {
    expect(f.attempt).not.toBeNull(); expect(f.operation.state).toBe("ATTEMPTING");
    expect(operation.attemptToken).not.toBe("original");
    return { status: "UNKNOWN" };
  });
  await Promise.all([confirmSwelloWarnings(input), confirmSwelloWarnings(input)]);
  await confirmSwelloWarnings(input);
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.attempt.state).toBe("UNKNOWN");
  expect(f.operation.requestBody).toEqual({ caption: "original" });
  expect(f.operation.confirmationWarningEvidence.attemptToken).toBe("original");
  expect(f.updates.mock.calls.every(([data]) => !Object.keys(data).some(key => /credit|request|confirmationWarningEvidence/i.test(key)))).toBe(true);
});
it("a crash-left attempt never sends again", async () => {
  f.attempt = { state: "ATTEMPTING", createdAt: new Date(Date.now() - 60_000) };
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "UNKNOWN" }); expect(f.send).not.toHaveBeenCalled();
});
it("foreign owners cannot read attempt status or send", async () => {
  f.attempt = { state: "RECEIPT_PENDING", createdAt: new Date() };
  await expect(confirmSwelloWarnings({ ...input, userId: "foreign" })).rejects.toMatchObject({ reason: "NOT_FOUND" }); expect(f.send).not.toHaveBeenCalled();
});
it.each([1, 3])("stale acknowledged version %s cannot claim", async expectedVersion => {
  await expect(confirmSwelloWarnings({ ...input, expectedVersion })).rejects.toMatchObject({ reason: "STALE_CONFIRMATION" }); expect(f.send).not.toHaveBeenCalled();
});
it("locked validation refusal never creates an attempt or sends", async () => {
  f.proof.mockRejectedValue(Error("source or funding changed"));
  await expect(confirmSwelloWarnings(input)).rejects.toThrow(); expect(f.attempt).toBeNull(); expect(f.send).not.toHaveBeenCalled();
});
it.each(["UNKNOWN", "RECEIPT_PENDING", "RECEIPT_CONFIRMED"])("preserves concurrent %s receipt evidence over the forced response", async state => {
  f.send.mockImplementation(async () => {
    Object.assign(f.operation, { state, remotePostId: "existing", remoteContentId: 42, remoteScheduledFor: new Date("2026-09-12T00:00:00Z"), receiptObservedAt: new Date() });
    return { status: "RECEIPT_PENDING", remotePostId: "different", remoteContentId: 99, remoteScheduledFor: new Date() };
  });
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "RECEIPT_PENDING" });
  expect(f.operation.remotePostId).toBe("existing");
  expect(f.operation.remoteContentId).toBe(42);
  expect(f.operation.state).toBe(state);
  expect(f.attempt.state).toBe("RECEIPT_PENDING");
});
it("B4: a validated forced receipt is confirmed at once, so edit, cancel and status sync can use it", async () => {
  const scheduledFor = new Date("2026-09-12T00:17:00Z");
  f.send.mockResolvedValue({ status: "RECEIPT_PENDING", remoteContentId: 77, remotePostId: "instagram_77", remoteScheduledFor: scheduledFor });
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "RECEIPT_PENDING" });
  expect(f.operation).toMatchObject({ state: "RECEIPT_CONFIRMED", remoteContentId: 77, remotePostId: "instagram_77", remoteScheduledFor: scheduledFor, receiptConfirmedAt: expect.any(Date), receiptObservedAt: expect.any(Date) });
  expect(f.attempt.state).toBe("RECEIPT_PENDING");
});
it("an uncertain forced send is never confirmed", async () => {
  f.send.mockResolvedValue({ status: "UNKNOWN" });
  await confirmSwelloWarnings(input);
  expect(f.operation.state).toBe("UNKNOWN"); expect(f.operation.receiptConfirmedAt).toBeUndefined();
});
it("D6: a trial reel refused on the forced resend settles that target as a trial reel refusal and tells the creator", async () => {
  Object.assign(f.operation, { remoteContentId: null, remotePostId: null, receiptObservedAt: null });
  f.send.mockResolvedValue({ status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP" });
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP", creditsBack: true });
  expect(settle.refuse).toHaveBeenCalledOnce();
  expect(settle.refuse).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "op" }), expect.objectContaining({ refusalCode: "TRIAL_REEL_DAILY_CAP", level: "WARN" }));
  expect(f.attempt.state).toBe("REFUSED");
  expect(settle.notify).toHaveBeenCalledWith(expect.objectContaining({ operationId: "op", code: "TRIAL_REEL_DAILY_CAP" }));
});
it("D6: a trial reel refusal never settles over receipt evidence reconciliation already holds", async () => {
  Object.assign(f.operation, { remoteContentId: 5, remotePostId: "instagram_1", receiptObservedAt: new Date() });
  f.send.mockResolvedValue({ status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP" });
  // The post exists at Swello: the attempt records that instead of staying ATTEMPTING (N1).
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "RECEIPT_PENDING" });
  expect(f.attempt.state).toBe("RECEIPT_PENDING");
  expect(settle.refuse).not.toHaveBeenCalled(); expect(settle.notify).not.toHaveBeenCalled();
});
it("N1: a trial reel refusal still settles when lease recovery moved the op to UNKNOWN mid-send", async () => {
  f.send.mockImplementation(async () => {
    Object.assign(f.operation, { state: "UNKNOWN", remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptObservedAt: null });
    return { status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP" };
  });
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP", creditsBack: true });
  expect(settle.refuse).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "op" }), expect.objectContaining({ refusalCode: "TRIAL_REEL_DAILY_CAP" }));
  expect(f.attempt.state).toBe("REFUSED");
  expect(settle.notify).toHaveBeenCalledOnce();
});
it("N1-test-gap: a jittered time alone (remoteScheduledFor) is receipt evidence: no refusal settle", async () => {
  f.send.mockImplementation(async () => {
    Object.assign(f.operation, { state: "UNKNOWN", remoteContentId: null, remotePostId: null, remoteScheduledFor: new Date("2026-10-19T15:00:00Z"), receiptObservedAt: null });
    return { status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP" };
  });
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "RECEIPT_PENDING" });
  expect(settle.refuse).not.toHaveBeenCalled(); expect(settle.notify).not.toHaveBeenCalled();
  expect(f.attempt.state).toBe("RECEIPT_PENDING");
});
it("N1 ordering: reconciliation commits NOT_RECEIVED first; the trial reel code overrides it so the siblings still go", async () => {
  f.send.mockImplementation(async () => {
    // Reconciliation's transaction commits while the forced resend is on the wire.
    Object.assign(f.operation, { state: "REFUSED", refusalCode: "NOT_RECEIVED", remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptObservedAt: null });
    return { status: "REFUSED", code: "TRIAL_REEL_NOT_ELIGIBLE" };
  });
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "REFUSED", code: "TRIAL_REEL_NOT_ELIGIBLE", creditsBack: true });
  expect(f.operation).toMatchObject({ state: "REFUSED", refusalCode: "TRIAL_REEL_NOT_ELIGIBLE" });
  // Already settled (target FAILED, share back) by reconciliation: never twice.
  expect(settle.refuse).not.toHaveBeenCalled();
  expect(f.attempt).toMatchObject({ state: "REFUSED", completedAt: expect.any(Date) });
  expect(settle.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operationId: "op", code: "TRIAL_REEL_NOT_ELIGIBLE" }));
});
it.each([
  ["REFUSED", "SIBLING_REFUSED", { status: "REFUSED", code: "SIBLING_REFUSED", creditsBack: true }, "REFUSED"],
  ["CANCELLED", null, { status: "UNKNOWN" }, "UNKNOWN"],
] as const)("F4: the op is already terminal (%s %s): the answer is the op's real state, the op is left alone", async (state, refusalCode, answer, attemptState) => {
  f.send.mockImplementation(async () => {
    Object.assign(f.operation, { state, refusalCode, remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptObservedAt: null });
    return { status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP" };
  });
  expect(await confirmSwelloWarnings(input)).toEqual(answer);
  expect(f.operation).toMatchObject({ state, refusalCode });
  expect(f.attempt).toMatchObject({ state: attemptState, completedAt: expect.any(Date) });
  expect(settle.refuse).not.toHaveBeenCalled(); expect(settle.notify).not.toHaveBeenCalled();
});
it("F4: a refusal whose share is NOT on the ledger (refund blocked) says creditsBack false", async () => {
  f.ledger = [];
  f.send.mockResolvedValue({ status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP" });
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP", creditsBack: false });
});
it("F8: NOT_RECEIVED already stranded a sibling: the code is NOT rewritten, the answer is NOT_RECEIVED", async () => {
  f.strandedSiblings = [{ id: "sibling" }];
  f.send.mockImplementation(async () => {
    Object.assign(f.operation, { state: "REFUSED", refusalCode: "NOT_RECEIVED", remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptObservedAt: null });
    return { status: "REFUSED", code: "TRIAL_REEL_NOT_ELIGIBLE" };
  });
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "REFUSED", code: "NOT_RECEIVED", creditsBack: true });
  expect(f.operation).toMatchObject({ state: "REFUSED", refusalCode: "NOT_RECEIVED" });
  expect(f.attempt).toMatchObject({ state: "REFUSED" });
  expect(settle.notify).not.toHaveBeenCalled();
});
it("N2: a reload of a refused attempt shows it refused, with its reason, never UNKNOWN", async () => {
  f.attempt = { state: "REFUSED", operationId: "op", createdAt: new Date(Date.now() - 60_000), operation: { refusalCode: "TRIAL_REEL_NOT_ELIGIBLE" } };
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "REFUSED", code: "TRIAL_REEL_NOT_ELIGIBLE", creditsBack: true });
  expect(f.send).not.toHaveBeenCalled();
});
it("F7: a refused prior attempt found inside the claim keeps its trial reel code", async () => {
  // The first lookup misses (a click committed between the read and the claim).
  f.hideOuterOnce = true;
  f.attempt = { state: "REFUSED", operationId: "op", createdAt: new Date(Date.now() - 60_000), operation: { refusalCode: "TRIAL_REEL_DAILY_CAP" } };
  expect(await confirmSwelloWarnings(input)).toEqual({ status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP", creditsBack: true });
  expect(f.send).not.toHaveBeenCalled();
});
