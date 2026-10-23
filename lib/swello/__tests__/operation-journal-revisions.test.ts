import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ rows: [] as any[], previous: null as any, current: null as any, created: vi.fn(), updated: vi.fn() }));
const mapping = { id: "map", creatorMappingId: "cm", connectedAccountId: "acct", remoteAccountId: 287, platform: "INSTAGRAM", schedulable: true,
  creatorMapping: { campaignId: "camp", revokedAt: null, creatorUserId: "user", campaign: { userId: "user", archivedAt: null, fulfilment: "BOOSTED" }, creator: { role: "CREATOR" } },
  connectedAccount: { disconnectedAt: null, userId: "user", campaignId: "camp", provider: "PARTNER", accessToken: "", providerAccountId: "287", platformUserId: "partner:swello:287", platform: "INSTAGRAM" } };
const tx = {
  $queryRaw: vi.fn(), $executeRaw: vi.fn(),
  swelloAccountMapping: { findUnique: async () => mapping },
  scheduledPost: { findUnique: async () => ({ userId: "user", campaignId: "camp" }) },
  swelloOperation: {
    findUnique: async ({ where }: any) => where.id ? f.current : f.previous,
    findUniqueOrThrow: async () => f.current,
    findMany: async () => f.rows,
    create: async ({ data }: any) => { f.created(data); return { id: "new", ...data }; },
    update: async ({ data }: any) => { f.updated(data); return { ...f.current, ...data }; },
  },
};
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (t: unknown) => unknown) => fn(tx) } }));
import { prepareSwelloOperationInTx, recordSwelloAttempt, releaseSwelloRetryInTx } from "../operation-journal";

const input = (over: Record<string, unknown> = {}) => ({ userId: "user", scheduledPostId: "post", accountMappingId: "map", action: "SCHEDULE" as const, revision: 2, requestBody: { accounts: [287], caption: "c" }, ...over });
const schedule = (over: Record<string, unknown> = {}) => ({ id: "s1", action: "SCHEDULE", revision: 1, state: "REFUSED", accountMappingId: "map", remoteContentId: null, remotePostId: null, receiptObservedAt: null, receiptConfirmedAt: null, requestBody: {}, ...over });
beforeEach(() => { vi.clearAllMocks(); f.rows = []; f.previous = null; f.current = null; });

describe("B2: a new SCHEDULE revision replaces only dead schedules", () => {
  it("allowed when every older schedule was refused with nothing at Swello", async () => {
    f.rows = [schedule()];
    await prepareSwelloOperationInTx(tx as never, input());
    expect(f.created).toHaveBeenCalledWith(expect.objectContaining({ action: "SCHEDULE", revision: 2 }));
    expect(f.created.mock.calls[0][0].remoteContentId).toBeUndefined();
  });
  it("allowed over a schedule cancelled at Swello with proof", async () => {
    f.rows = [schedule({ state: "RECEIPT_CONFIRMED", remoteContentId: 9, remotePostId: "p", receiptConfirmedAt: new Date() }), { id: "c1", action: "CANCEL", revision: 1, state: "CANCEL_CONFIRMED", accountMappingId: "map", requestBody: { scheduleOperationId: "s1" } }];
    await prepareSwelloOperationInTx(tx as never, input());
    expect(f.created).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["a live receipt", [schedule({ state: "RECEIPT_CONFIRMED", remoteContentId: 9, remotePostId: "p", receiptConfirmedAt: new Date() })]],
    ["a POST receipt still pending", [schedule({ state: "RECEIPT_PENDING", remoteContentId: 9, remotePostId: "p", receiptObservedAt: new Date() })]],
    ["an uncertain send", [schedule({ state: "UNKNOWN" })]],
    ["an unsent intent", [schedule({ state: "INTENT" })]],
    ["an unfinished cancel", [schedule({ state: "RECEIPT_CONFIRMED", remoteContentId: 9, remotePostId: "p", receiptConfirmedAt: new Date() }), { id: "c1", action: "CANCEL", revision: 1, state: "CANCEL_UNKNOWN", accountMappingId: "map", requestBody: { scheduleOperationId: "s1" } }]],
    ["a newer revision", [schedule({ revision: 3 })]],
  ])("refused over %s: never a second remote publication", async (_label, rows) => {
    f.rows = rows;
    await expect(prepareSwelloOperationInTx(tx as never, input())).rejects.toMatchObject({ reason: "OPERATION_PENDING" });
    expect(f.created).not.toHaveBeenCalled();
  });
});

describe("B4: an edit acts on the newest schedule's receipt", () => {
  const patch = (over: Record<string, unknown> = {}) => input({ action: "PATCH", revision: 1, requestBody: { patch: { caption: "n" }, scheduleOperationId: "s1" }, ...over });
  it("a validated POST receipt (RECEIPT_PENDING with remote IDs) is editable", async () => {
    f.rows = [schedule({ state: "RECEIPT_PENDING", remoteContentId: 9, remotePostId: "p", receiptObservedAt: new Date() })];
    await prepareSwelloOperationInTx(tx as never, patch());
    expect(f.created).toHaveBeenCalledWith(expect.objectContaining({ action: "PATCH", remoteContentId: 9, remotePostId: "p" }));
  });
  it.each([
    ["no receipt", [schedule({ state: "UNKNOWN" })]],
    ["a refused schedule", [schedule()]],
    ["an unsettled earlier edit", [schedule({ state: "RECEIPT_CONFIRMED", remoteContentId: 9, remotePostId: "p", receiptConfirmedAt: new Date() }), { id: "e1", action: "PATCH", revision: 1, state: "UNKNOWN", accountMappingId: "map", requestBody: { scheduleOperationId: "s1" } }]],
    ["a cancel", [schedule({ state: "RECEIPT_CONFIRMED", remoteContentId: 9, remotePostId: "p", receiptConfirmedAt: new Date() }), { id: "c1", action: "CANCEL", revision: 1, state: "INTENT", accountMappingId: "map", requestBody: { scheduleOperationId: "s1" } }]],
  ])("refused with %s", async (_label, rows) => {
    f.rows = rows;
    await expect(prepareSwelloOperationInTx(tx as never, patch({ revision: 2 }))).rejects.toMatchObject({ reason: "OPERATION_PENDING" });
  });
  it("a refused earlier edit permits the next one; the newest revision's receipt is used", async () => {
    f.rows = [schedule(), schedule({ id: "s2", revision: 2, state: "RECEIPT_CONFIRMED", remoteContentId: 12, remotePostId: "p2", receiptConfirmedAt: new Date() }), { id: "e1", action: "PATCH", revision: 1, state: "REFUSED", accountMappingId: "map", requestBody: { scheduleOperationId: "s2" } }];
    await prepareSwelloOperationInTx(tx as never, patch({ revision: 2, requestBody: { patch: { caption: "n" }, scheduleOperationId: "s2" } }));
    expect(f.created).toHaveBeenCalledWith(expect.objectContaining({ remoteContentId: 12, remotePostId: "p2" }));
  });
});

describe("B3: a 429/503 is parked, then released only by the checked retry", () => {
  const attempting = { id: "op", action: "SCHEDULE", state: "ATTEMPTING", attemptToken: "lease", version: 1, remoteContentId: null, remotePostId: null, requestHash: "h", requestBody: {} };
  it("parks an uncertain attempt with its code and not-before time", async () => {
    f.current = attempting;
    const notBefore = new Date("2026-10-05T12:01:00Z");
    await recordSwelloAttempt({ operationId: "op", attemptToken: "lease", outcome: "UNKNOWN", retry: { code: "RATE_LIMITED", notBefore } });
    expect(f.updated).toHaveBeenCalledWith(expect.objectContaining({ state: "UNKNOWN", refusalCode: "RETRY:RATE_LIMITED", leaseExpiresAt: notBefore }));
  });
  it("a retry marker is valid only on an uncertain outcome", async () => {
    f.current = attempting;
    await expect(recordSwelloAttempt({ operationId: "op", attemptToken: "lease", outcome: "RECEIPT_PENDING", remoteContentId: 1, remotePostId: "p", retry: { code: "RATE_LIMITED", notBefore: new Date() } })).rejects.toMatchObject({ reason: "INVALID_INPUT" });
  });
  it("a plain uncertain attempt carries no retry marker", async () => {
    f.current = attempting;
    await recordSwelloAttempt({ operationId: "op", attemptToken: "lease", outcome: "UNKNOWN" });
    expect(f.updated.mock.calls[0][0].refusalCode).toBeUndefined();
  });
  const parked = { id: "op", action: "SCHEDULE", state: "UNKNOWN", version: 4, refusalCode: "RETRY:TEMPORARILY_UNAVAILABLE", remoteContentId: null, remotePostId: null, receiptObservedAt: null, leaseExpiresAt: new Date("2026-10-05T12:00:00Z") };
  const at = new Date("2026-10-05T12:00:30Z");
  it("releases a parked attempt to an untouched INTENT once Retry-After passed", async () => {
    f.current = parked;
    expect(await releaseSwelloRetryInTx(tx as never, "op", 4, at)).toBeTruthy();
    expect(f.updated).toHaveBeenCalledWith({ state: "INTENT", firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null, refusalCode: null, version: { increment: 1 } });
  });
  it.each([
    ["before Retry-After", { leaseExpiresAt: new Date("2026-10-05T12:05:00Z") }, 4],
    ["after another writer", {}, 3],
    ["a genuinely uncertain attempt", { refusalCode: null }, 4],
    ["one with remote IDs", { remotePostId: "p" }, 4],
    ["a PATCH", { action: "PATCH" }, 4],
  ])("never releases %s", async (_label, over, version) => {
    f.current = { ...parked, ...over };
    expect(await releaseSwelloRetryInTx(tx as never, "op", version, at)).toBeNull();
    expect(f.updated).not.toHaveBeenCalled();
  });
});
