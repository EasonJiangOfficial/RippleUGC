import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
const f = vi.hoisted(() => ({ transaction: vi.fn(), patch: vi.fn(), posts: vi.fn(), lock: vi.fn(), authorize: vi.fn(), dispatch: vi.fn(), retire: vi.fn(), stamp: null as any, operations: [] as any[], post: null as any, tx: null as any }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: f.transaction, swelloOperation: { updateMany: (...args: any[]) => f.tx.swelloOperation.updateMany(...args), findUniqueOrThrow: (...args: any[]) => f.tx.swelloOperation.findUniqueOrThrow(...args), findUnique: (...args: any[]) => f.tx.swelloOperation.findUniqueOrThrow(...args) } } }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: () => ({ apiKey: "synthetic" }), swelloConfig: () => null }));
vi.mock("../client", () => ({ SwelloClient: class { patch = f.patch; posts = f.posts; } }));
vi.mock("../authorization", () => ({ parseSwelloScheduleAuthorization: (value: unknown) => value ?? f.stamp, authorizeSwelloSchedule: f.authorize, SwelloAuthorizationRefusal: class extends Error { constructor(readonly reason: string) { super(reason); } } }));
vi.mock("../dispatcher", () => ({ dispatchSwelloSchedule: f.dispatch }));
vi.mock("../remote-cancellation", () => ({ retireDeadSwelloGroupInTx: f.retire }));
vi.mock("../capabilities", () => ({ getBoostedLimits: async () => null }));
vi.mock("@/lib/credits/effective-plan", () => ({ CREDIT_EFFECTIVE_PLAN_SELECT: { id: true }, loadEffectivePlan: async () => "MAX" }));
vi.mock("../operation-journal", async importOriginal => {
  const original = await importOriginal<any>();
  return { ...original, lockSwelloOperationScopeInTx: f.lock,
    prepareSwelloOperationInTx: async (_tx: any, input: any) => {
      const schedule = f.operations.find(row => row.action === "SCHEDULE" && row.accountMappingId === input.accountMappingId && row.id === input.requestBody.scheduleOperationId);
      const op = { ...input, id: `edit-${input.revision}`, state: "INTENT", version: 0, remoteContentId: schedule.remoteContentId, remotePostId: schedule.remotePostId, remoteAccountId: schedule.remoteAccountId, requestHash: createHash("sha256").update(original.canonicalSwelloRequest(input.requestBody)).digest("hex") };
      f.operations.push(op); return op;
    },
    claimSwelloOperationInTx: async (_tx: any, id: string) => {
      const op = f.operations.find(row => row.id === id);
      if (op.state !== "INTENT") return null;
      Object.assign(op, { state: "ATTEMPTING", firstAttemptAt: new Date(), attemptToken: "attempt", version: op.version + 1 });
      return { ...op };
    },
  };
});
import { canonicalSwelloRequest } from "../operation-journal";
import { editRemoteSwelloPost, reconcileRemoteSwelloEdit } from "../remote-edit";
import { SwelloError } from "../errors";
import { SwelloAuthorizationRefusal } from "../authorization";
const scope = { userId: "owner", scheduledPostId: "local" };
const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const later = () => new Date(Date.now() + 5 * 3_600_000).toISOString();
const schedule = (over: Record<string, unknown> = {}) => ({ id: "schedule", scheduledPostId: "local", accountMappingId: "mapping", action: "SCHEDULE", revision: 1, state: "RECEIPT_CONFIRMED", remoteContentId: 11, remotePostId: "post-1", remoteAccountId: 22, remoteScheduledFor: new Date(Date.now() + 86400000), receiptObservedAt: new Date(), receiptConfirmedAt: new Date(), requestBody: { caption: "old" }, requestHash: hash({ caption: "old" }), authorizationSnapshot: f.stamp, ...over });
beforeEach(() => {
  vi.clearAllMocks();
  f.post = { id: "local", userId: "owner", campaignId: "campaign", status: "SCHEDULED", publishTransport: "SWELLO", publishJobId: null, publishHandoff: null, description: "old", hashtags: null };
  f.stamp = { source: { userId: "owner", campaignId: "campaign", scheduledPostId: "local", targets: [{ targetId: "target", accountMappingId: "mapping", connectedAccountId: "account", remoteAccountId: 22, platform: "INSTAGRAM" }] }, expectedOperationCount: 1, operationIds: ["schedule"], operationHashes: { schedule: hash({ caption: "old" }) } };
  f.operations = [schedule()];
  const update = vi.fn(async ({ where, data }: any) => {
    const row = f.operations.find(op => op.id === where.id);
    if (!row || Object.entries(where).some(([key, value]) => row[key] !== value)) return { count: 0 };
    Object.assign(row, { ...data, ...(data.version ? { version: row.version + data.version.increment } : {}) }); return { ...row, count: 1 };
  });
  f.tx = { $queryRaw: vi.fn(), scheduledPost: { findUnique: vi.fn(async () => ({ ...f.post })), findUniqueOrThrow: vi.fn(async () => ({ ...f.post })), update: vi.fn(async ({ data }: any) => Object.assign(f.post, data)), updateMany: vi.fn(async ({ data }: any) => { Object.assign(f.post, data); return { count: 1 }; }) }, campaign: { findUnique: vi.fn(async () => ({ userId: "owner", defaultHashtags: null })) }, postTarget: { findMany: vi.fn(async () => [{ id: "target", connectedAccountId: "account", status: "SCHEDULED" }]), updateMany: vi.fn(async () => ({ count: 1 })) }, postLog: { create: vi.fn() }, swelloAccountMapping: { findUnique: vi.fn(async () => ({ creatorMappingId: "cm", connectedAccountId: "account" })) }, swelloOperation: { findMany: vi.fn(async () => f.operations.map(row => ({ ...row }))), findUniqueOrThrow: vi.fn(async ({ where }: any) => ({ ...f.operations.find(row => row.id === where.id) })), update, updateMany: update } };
  let queue = Promise.resolve();
  f.transaction.mockImplementation(fn => { const work = queue.then(() => fn(f.tx)); queue = work.catch(() => {}); return work; });
  f.lock.mockResolvedValue({ remoteAccountId: 22, connectedAccountId: "account", platform: "INSTAGRAM" });
  f.tx.user = { findUnique: vi.fn(async () => ({ plan: "MAX", stripeSubscriptionId: "paid", trialEndsAt: null })) };
  f.patch.mockReset().mockResolvedValue({ undocumented: true });
  f.posts.mockResolvedValue({ data: { posts: [], has_more: false } });
  f.retire.mockResolvedValue({ retired: 1, refundedCredits: 0.5 });
});

describe("B4: a validated POST receipt is editable at once", () => {
  it("a group whose receipt is still pending (remote IDs known) is PATCHed, not refused GROUP_NOT_CONFIRMED", async () => {
    f.operations = [schedule({ state: "RECEIPT_PENDING", receiptConfirmedAt: null })];
    const result = await editRemoteSwelloPost(scope, { scheduledAt: later() });
    expect(f.patch).toHaveBeenCalledTimes(1);
    expect(f.patch.mock.calls[0][0]).toBe(11);
    expect(result.results).toHaveLength(1);
  });
  it("a group without remote IDs is still refused GROUP_NOT_CONFIRMED", async () => {
    f.operations = [schedule({ state: "UNKNOWN", remoteContentId: null, remotePostId: null, receiptConfirmedAt: null, receiptObservedAt: null })];
    await expect(editRemoteSwelloPost(scope, { scheduledAt: later() })).rejects.toMatchObject({ reason: "GROUP_NOT_CONFIRMED" });
    expect(f.patch).not.toHaveBeenCalled();
  });
});

describe("B3: documented PATCH errors settle the edit, so the next edit is allowed", () => {
  it.each([
    [503, { error: { code: "temporarily_unavailable" } }, "TEMPORARILY_UNAVAILABLE"],
    [429, { error: { code: "rate_limited" } }, "RATE_LIMITED"],
    [400, { error: { code: "scheduled_too_soon" } }, "SCHEDULED_TOO_SOON"],
    [404, { error: { code: "not_found" } }, "REMOTE_NOT_FOUND"],
    [409, { error: { code: "needs_confirmation" }, warnings: [{ code: "posts_too_close" }] }, "NEEDS_CONFIRMATION"],
  ])("HTTP %s is REFUSED (%s); a different edit is allowed after it, never MUTATION_PENDING", async (status, envelope, code) => {
    f.patch.mockRejectedValueOnce(new SwelloError("HTTP", "UNKNOWN_COMMIT", status, null, envelope));
    expect(await editRemoteSwelloPost(scope, { description: "new" })).toMatchObject({ results: [{ status: "REFUSED", reason: code }] });
    await editRemoteSwelloPost(scope, { description: "different" });
    expect(f.patch).toHaveBeenCalledTimes(2);
  });
  it("after a refusal the SAME edit is a fresh attempt, not a replay of the refusal", async () => {
    f.patch.mockRejectedValueOnce(new SwelloError("HTTP", "UNKNOWN_COMMIT", 503, null, { error: { code: "temporarily_unavailable" } }));
    await editRemoteSwelloPost(scope, { description: "new" });
    await editRemoteSwelloPost(scope, { description: "new" });
    expect(f.patch).toHaveBeenCalledTimes(2);
  });
  it("a LOCKED refusal of the same edit still replays without another PATCH", async () => {
    f.patch.mockRejectedValueOnce(new SwelloError("HTTP", "UNKNOWN_COMMIT", 423, null, { error: { code: "locked" } }));
    expect(await editRemoteSwelloPost(scope, { description: "new" })).toMatchObject({ results: [{ status: "REFUSED", reason: "LOCKED" }] });
    await editRemoteSwelloPost(scope, { description: "new" });
    expect(f.patch).toHaveBeenCalledTimes(1);
  });
  it("a timeout stays UNKNOWN and holds a different edit off for 2 minutes with the real wait, then the newer edit supersedes it", async () => {
    f.patch.mockRejectedValueOnce(new SwelloError("TIMEOUT", "UNKNOWN_COMMIT"));
    expect(await editRemoteSwelloPost(scope, { scheduledAt: later() })).toMatchObject({ results: [{ status: "UNKNOWN" }] });
    const attempt = f.operations[1].firstAttemptAt.getTime();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(attempt + 30_000);
      await expect(editRemoteSwelloPost(scope, { description: "different" })).rejects.toMatchObject({ reason: "MUTATION_PENDING", waitMs: 90_000 });
      vi.setSystemTime(attempt + 2 * 60_000);
      await editRemoteSwelloPost(scope, { description: "different" });
    } finally { vi.useRealTimers(); }
    expect(f.patch).toHaveBeenCalledTimes(2);
    expect(f.operations[1]).toMatchObject({ state: "REFUSED", refusalCode: "SUPERSEDED" });
    // The lost time rides on the newer PATCH.
    expect(f.patch.mock.calls[1][1]).toEqual({ scheduled_for: f.operations[1].requestBody.patch.scheduled_for, caption: "different" });
  });
});

describe("owner 2026-10-17: a newer edit supersedes an answered or lost one and carries its fields", () => {
  it("the newer PATCH carries the older unconfirmed time; that carried time gets no new 3h lead check", async () => {
    // A moved the post to just over 3h out; Swello answered, the GET still shows the old time.
    const soon = new Date(Date.now() + 3 * 3_600_000 + 60_000).toISOString();
    await editRemoteSwelloPost(scope, { scheduledAt: soon });
    expect(f.operations[1]).toMatchObject({ state: "RECEIPT_PENDING" });
    // Minutes later the creator fixes the caption: the carried time is now under 3h away.
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + 5 * 60_000);
    try {
      await editRemoteSwelloPost(scope, { description: "fixed" });
    } finally { vi.useRealTimers(); }
    expect(f.patch.mock.calls[1][1]).toEqual({ scheduled_for: soon, caption: "fixed" });
    expect(f.operations[2].requestBody).toMatchObject({ carried: ["scheduled_for"], edit: { scheduledAt: soon, description: "fixed" } });
    expect(f.operations[1]).toMatchObject({ state: "REFUSED", refusalCode: "SUPERSEDED" });
  });
});

describe("B2: a refused group is rescheduled as a new revision (refund, then recharge)", () => {
  const dead = () => { f.operations = [schedule({ state: "REFUSED", refusalCode: "BOOSTED_POSTS_TOO_CLOSE", remoteContentId: null, remotePostId: null, receiptConfirmedAt: null, receiptObservedAt: null })]; f.post.status = "FAILED"; f.tx.postTarget.findMany.mockResolvedValue([{ id: "target", connectedAccountId: "account", status: "FAILED" }]); };
  it("retires and refunds the dead group, re-opens the post at the new time, authorizes revision 2 and sends it", async () => {
    dead();
    const at = later();
    f.authorize.mockImplementation(async () => { f.operations.push({ id: "schedule-2", action: "SCHEDULE", revision: 2, state: "RECEIPT_CONFIRMED" }); return { operationIds: ["schedule-2"], groupId: "g2", replayed: false }; });
    const result = await editRemoteSwelloPost(scope, { scheduledAt: at });
    expect(f.retire).toHaveBeenCalledWith(f.tx, scope);
    // The account rows are locked inside the group read, before the slot lock.
    const locked = f.tx.$queryRaw.mock.calls.map((call: any) => call[0].join("?"));
    const mappingLock = locked.findIndex((sql: string) => sql.includes('"SwelloAccountMapping"'));
    expect(mappingLock).toBeGreaterThanOrEqual(0);
    expect(mappingLock).toBeLessThan(locked.findIndex((sql: string) => sql.includes('"PostTarget"')));
    expect(f.tx.scheduledPost.update).toHaveBeenCalledWith({ where: { id: "local" }, data: { scheduledAt: new Date(at), status: "SCHEDULED" } });
    expect(f.tx.postTarget.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "SCHEDULED" } }));
    expect(f.authorize).toHaveBeenCalledWith({ ...scope, revision: 2, transport: "SWELLO" });
    expect(f.retire.mock.invocationCallOrder[0]).toBeLessThan(f.authorize.mock.invocationCallOrder[0]);
    expect(f.dispatch).toHaveBeenCalledWith({ operationId: "schedule-2", userId: "owner" }, { fetch: undefined });
    expect(result).toMatchObject({ status: "RESULTS", rescheduled: true, results: [{ operationId: "schedule-2", status: "RECEIPT_CONFIRMED" }] });
    expect(f.patch).not.toHaveBeenCalled();
  });
  it("a held post stays held at its new time", async () => {
    dead(); f.post.status = "PENDING_APPROVAL";
    f.authorize.mockResolvedValue({ operationIds: [], groupId: "g2", replayed: false });
    await editRemoteSwelloPost(scope, { scheduledAt: later() });
    expect(f.tx.scheduledPost.update.mock.calls[0][0].data.status).toBe("PENDING_APPROVAL");
  });
  it("a refused re-authorization sends nothing: the post goes back to FAILED with the reason", async () => {
    dead();
    f.authorize.mockRejectedValue(new SwelloAuthorizationRefusal("CREDIT_REFUSED" as never));
    await expect(editRemoteSwelloPost(scope, { scheduledAt: later() })).rejects.toMatchObject({ reason: "CREDIT_REFUSED" });
    expect(f.tx.scheduledPost.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "FAILED" } }));
    expect(f.tx.postLog.create.mock.calls.at(-1)[0].data.message).toContain("enough credits");
    expect(f.dispatch).not.toHaveBeenCalled();
  });
  it("a caption-only edit of a dead group asks for a new time", async () => {
    dead();
    await expect(editRemoteSwelloPost(scope, { description: "new" })).rejects.toMatchObject({ reason: "RESCHEDULE_REQUIRED" });
    expect(f.retire).not.toHaveBeenCalled(); expect(f.authorize).not.toHaveBeenCalled();
  });
  it("a group with anything published is terminal, never re-sent", async () => {
    dead(); f.tx.postTarget.findMany.mockResolvedValue([{ id: "target", connectedAccountId: "account", status: "PUBLISHED" }]);
    await expect(editRemoteSwelloPost(scope, { scheduledAt: later() })).rejects.toMatchObject({ reason: "TERMINAL" });
    expect(f.authorize).not.toHaveBeenCalled();
  });
});

it("an uncertain edit of a superseded revision is settled SUPERSEDED without any read", async () => {
  f.stamp.operationIds = ["schedule-2"]; f.stamp.operationHashes = { "schedule-2": hash({ caption: "old" }) };
  f.operations = [
    schedule({ state: "REFUSED", remoteContentId: 11, remotePostId: "post-1" }),
    { id: "old-edit", action: "PATCH", revision: 1, state: "UNKNOWN", accountMappingId: "mapping", firstAttemptAt: new Date(), requestBody: { scheduleOperationId: "schedule", patch: { caption: "x" } }, requestHash: hash({ scheduleOperationId: "schedule", patch: { caption: "x" } }) },
    schedule({ id: "schedule-2", revision: 2, remoteContentId: 12, remotePostId: "post-2" }),
  ];
  expect(await reconcileRemoteSwelloEdit(scope, "old-edit")).toMatchObject({ status: "REFUSED", reason: "SUPERSEDED" });
  expect(f.posts).not.toHaveBeenCalled();
});
