import { beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
const f = vi.hoisted(() => ({ transaction: vi.fn(), patch: vi.fn(), posts: vi.fn(), lock: vi.fn(), stamp: null as any, operations: [] as any[], post: null as any, tx: null as any }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: f.transaction, swelloOperation: { updateMany: (...args: any[]) => f.tx.swelloOperation.updateMany(...args), findUniqueOrThrow: (...args: any[]) => f.tx.swelloOperation.findUniqueOrThrow(...args) } } }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: () => ({ apiKey: "synthetic" }), swelloConfig: () => null }));
vi.mock("../client", () => ({ SwelloClient: class { patch = f.patch; posts = f.posts; } }));
vi.mock("../authorization", () => ({ parseSwelloScheduleAuthorization: () => f.stamp }));
vi.mock("@/lib/credits/effective-plan", () => ({ CREDIT_EFFECTIVE_PLAN_SELECT: { id: true }, loadEffectivePlan: async () => "MAX" }));
vi.mock("../operation-journal", async importOriginal => {
  const original = await importOriginal<any>();
  return { ...original, lockSwelloOperationScopeInTx: f.lock,
    prepareSwelloOperationInTx: async (_tx: any, input: any) => {
      const schedule = f.operations.find(row => row.action === "SCHEDULE" && row.accountMappingId === input.accountMappingId);
      const op = { ...input, id: `${input.accountMappingId === "mapping" ? "edit" : "editB"}-${input.revision}`, state: "INTENT", version: 0, remoteContentId: schedule.remoteContentId, remotePostId: schedule.remotePostId, remoteAccountId: schedule.remoteAccountId, requestHash: createHash("sha256").update(original.canonicalSwelloRequest(input.requestBody)).digest("hex") };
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
const scope = { userId: "owner", scheduledPostId: "local" };
const edit = { description: "new" };
const hash = (value: unknown) => createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
beforeEach(() => {
  vi.clearAllMocks();
  f.post = { id: "local", userId: "owner", campaignId: "campaign", status: "SCHEDULED", publishTransport: "SWELLO", publishJobId: null, publishHandoff: null, description: "old", hashtags: null };
  f.stamp = { source: { userId: "owner", campaignId: "campaign", scheduledPostId: "local", targets: [{ targetId: "target", accountMappingId: "mapping", connectedAccountId: "account", remoteAccountId: 22, platform: "INSTAGRAM" }] }, expectedOperationCount: 1, operationIds: ["schedule"], operationHashes: { schedule: hash({ caption: "old" }) } };
  f.operations = [{ id: "schedule", scheduledPostId: "local", accountMappingId: "mapping", action: "SCHEDULE", revision: 1, state: "RECEIPT_CONFIRMED", remoteContentId: 11, remotePostId: "post-1", remoteAccountId: 22, remoteScheduledFor: new Date(Date.now() + 86400000), receiptConfirmedAt: new Date(), requestBody: { caption: "old" }, requestHash: f.stamp.operationHashes.schedule, authorizationSnapshot: f.stamp }];
  const update = vi.fn(async ({ where, data }: any) => {
    const row = f.operations.find(op => op.id === where.id);
    if (!row || Object.entries(where).some(([key, value]) => row[key] !== value)) return { count: 0 };
    Object.assign(row, { ...data, ...(data.version ? { version: row.version + data.version.increment } : {}) }); return { ...row, count: 1 };
  });
  f.tx = { $queryRaw: vi.fn(), scheduledPost: { findUnique: vi.fn(async () => ({ ...f.post })), findUniqueOrThrow: vi.fn(async () => ({ ...f.post })), update: vi.fn(async ({ data }: any) => Object.assign(f.post, data)) }, campaign: { findUnique: vi.fn(async () => ({ userId: "owner", defaultHashtags: null })) }, postTarget: { findMany: vi.fn(async () => [{ id: "target", connectedAccountId: "account", status: "SCHEDULED" }]) }, swelloOperation: { findMany: vi.fn(async () => f.operations.map(row => ({ ...row }))), findUniqueOrThrow: vi.fn(async ({ where }: any) => ({ ...f.operations.find(row => row.id === where.id) })), update, updateMany: update } };
  // Serialize mocked transactions to model the parent-row lock, without PostgreSQL.
  let queue = Promise.resolve();
  f.transaction.mockImplementation(fn => { const work = queue.then(() => fn(f.tx)); queue = work.catch(() => {}); return work; });
  f.lock.mockResolvedValue({ remoteAccountId: 22, connectedAccountId: "account", platform: "INSTAGRAM" });
  f.tx.user = { findUnique: vi.fn(async () => ({ plan: "MAX", stripeSubscriptionId: "paid", trialEndsAt: null })) };
  f.patch.mockResolvedValue({ undocumented: true });
  f.posts.mockResolvedValue({ data: { posts: [{ id: "post-1", content_id: 11, platform: "instagram", status: "queued", caption: "old" }], has_more: false } });
});
it("durably journals before HTTP; timeout and retries never resend or confirm an old caption", async () => {
  f.patch.mockImplementation(async () => { expect(f.operations[1]).toMatchObject({ state: "ATTEMPTING", requestBody: { patch: { caption: "new" } } }); throw new Error("timeout"); });
  expect(await editRemoteSwelloPost(scope, edit)).toMatchObject({ results: [{ status: "UNKNOWN" }] });
  await editRemoteSwelloPost(scope, edit);
  expect(f.patch).toHaveBeenCalledTimes(1);
  expect(f.tx.scheduledPost.update).not.toHaveBeenCalled();
});
it("concurrent identical edits share one send", async () => {
  await Promise.all([editRemoteSwelloPost(scope, edit), editRemoteSwelloPost(scope, edit)]);
  expect(f.patch).toHaveBeenCalledTimes(1);
});
it("an edit Swello answered but has not shown yet is superseded by a different edit; a cancellation marker still refuses with no HTTP", async () => {
  await editRemoteSwelloPost(scope, edit);
  expect(f.operations[1]).toMatchObject({ state: "RECEIPT_PENDING" });
  // Owner, 2026-10-17: "An earlier change to this post is still being confirmed" on every later edit.
  await editRemoteSwelloPost(scope, { description: "different" });
  expect(f.patch).toHaveBeenCalledTimes(2);
  expect(f.operations[1]).toMatchObject({ state: "REFUSED", refusalCode: "SUPERSEDED", leaseExpiresAt: null });
  expect(f.patch.mock.calls[1][1]).toEqual({ caption: "different" });
  f.operations.push({ action: "CANCEL" });
  await expect(editRemoteSwelloPost(scope, edit)).rejects.toThrow("CANCELLATION_REQUESTED");
  expect(f.patch).toHaveBeenCalledTimes(2);
});
it("rechecks stale owner and capability before sending", async () => {
  f.post.userId = "other";
  await expect(editRemoteSwelloPost(scope, edit)).rejects.toThrow("NOT_FOUND");
  expect(f.patch).not.toHaveBeenCalled();
  f.post.userId = "owner"; f.lock.mockRejectedValue(new Error("SCOPE_CHANGED"));
  await expect(editRemoteSwelloPost(scope, edit)).rejects.toThrow("SCOPE_CHANGED");
  expect(f.patch).not.toHaveBeenCalled();
});
it("does not overwrite a newer receipt while GET is in flight", async () => {
  await editRemoteSwelloPost(scope, edit);
  f.posts.mockImplementation(async () => { f.operations[1].version++; return { data: { posts: [{ id: "post-1", content_id: 11, platform: "instagram", status: "queued", caption: "new" }], has_more: false } }; });
  expect(await reconcileRemoteSwelloEdit(scope, "edit-1")).toMatchObject({ status: "STALE" });
  expect(f.tx.scheduledPost.update).not.toHaveBeenCalled();
});
it("keeps a stronger local terminal receipt and never marks edit confirmed", async () => {
  await editRemoteSwelloPost(scope, edit);
  f.tx.postTarget.findMany.mockResolvedValue([{ id: "target", connectedAccountId: "account", status: "PUBLISHED", providerPostId: "post-1" }]);
  f.posts.mockResolvedValue({ data: { posts: [{ id: "post-1", content_id: 11, platform: "instagram", status: "queued", caption: "new" }], has_more: false } });
  expect(await reconcileRemoteSwelloEdit(scope, "edit-1")).toMatchObject({ status: "RECEIPT_PENDING" });
  expect(f.tx.scheduledPost.update).not.toHaveBeenCalled();
});
it("does not confirm an older cached caption from an earlier revision", async () => {
  f.posts.mockResolvedValue({ data: { posts: [{ id: "post-1", content_id: 11, platform: "instagram", status: "queued", caption: "new" }], has_more: false } });
  await editRemoteSwelloPost(scope, edit);
  f.posts.mockResolvedValue({ data: { posts: [{ id: "post-1", content_id: 11, platform: "instagram", status: "queued", caption: "old" }], has_more: false } });
  expect(await editRemoteSwelloPost(scope, { description: "old" })).toMatchObject({ results: [{ status: "RECEIPT_PENDING" }] });
});
it.each([0, 3 * 60 * 60_000])("refuses a reschedule beyond the locked unpaid trial (%i)", async remaining => {
  f.tx.user.findUnique.mockResolvedValue({ plan: "MAX", stripeSubscriptionId: null, trialEndsAt: new Date(Date.now() + remaining), trialDecisionMade: false });
  await expect(editRemoteSwelloPost(scope, { scheduledAt: new Date(Date.now() + 86400000).toISOString() })).rejects.toThrow("BOOSTED_BEYOND_TRIAL");
  expect(f.patch).not.toHaveBeenCalled(); expect(f.operations).toHaveLength(1);
});
it("exposes a provider lock racing preflight, without replay or generic pending", async () => {
  f.patch.mockRejectedValue(new SwelloError("HTTP", "UNKNOWN_COMMIT", 423, null, { error: { code: "locked", message: "private" } }));
  expect(await editRemoteSwelloPost(scope, edit)).toMatchObject({ results: [{ status: "REFUSED", reason: "LOCKED" }] });
  await editRemoteSwelloPost(scope, edit); expect(f.patch).toHaveBeenCalledTimes(1);
});
it("rotates ambiguous and network-error receipts without changing intent or resending", async () => {
  await editRemoteSwelloPost(scope, edit);
  const before = { ...f.operations[1] };
  f.posts.mockRejectedValue(new Error("network"));
  await reconcileRemoteSwelloEdit(scope, "edit-1");
  expect(f.operations[1].version).toBeGreaterThan(before.version);
  expect(f.operations[1]).toMatchObject({ requestHash: before.requestHash, requestBody: before.requestBody, attemptToken: before.attemptToken, state: before.state });
  expect(f.patch).toHaveBeenCalledTimes(1);
});
it("confirms after rotation without invalidating the immutable receipt binding", async () => {
  await editRemoteSwelloPost(scope, edit);
  f.posts.mockResolvedValue({ data: { posts: [{ id: "post-1", content_id: 11, platform: "instagram", status: "queued", caption: "new" }], has_more: false } });
  expect(await reconcileRemoteSwelloEdit(scope, "edit-1")).toMatchObject({ status: "RECEIPT_CONFIRMED" });
  expect(f.post.description).toBe("new"); expect(f.patch).toHaveBeenCalledTimes(1);
});
it("returns accepted A and unsent refused B when scope changes mid-group", async () => {
  f.stamp.source.targets.push({ ...f.stamp.source.targets[0], targetId: "targetB", accountMappingId: "mappingB", connectedAccountId: "accountB", remoteAccountId: 23 });
  f.stamp.expectedOperationCount = 2; f.stamp.operationIds.push("scheduleB"); f.stamp.operationHashes.scheduleB = f.stamp.operationHashes.schedule;
  f.operations.push({ ...f.operations[0], id: "scheduleB", accountMappingId: "mappingB", remoteContentId: 12, remotePostId: "post-2", remoteAccountId: 23 });
  f.tx.postTarget.findMany.mockResolvedValue([{ id: "target", connectedAccountId: "account", status: "SCHEDULED" }, { id: "targetB", connectedAccountId: "accountB", status: "SCHEDULED" }]);
  f.lock.mockImplementation(async (_tx, _postId, mapping) => {
    if (mapping === "mappingB" && f.operations.find(row => row.id === "edit-1")?.state === "RECEIPT_CONFIRMED") return { remoteAccountId: 999 };
    return mapping === "mapping" ? { remoteAccountId: 22, connectedAccountId: "account", platform: "INSTAGRAM" } : { remoteAccountId: 23, connectedAccountId: "accountB", platform: "INSTAGRAM" };
  });
  f.posts.mockResolvedValue({ data: { posts: [{ id: "post-1", content_id: 11, platform: "instagram", status: "queued", caption: "new" }], has_more: false } });
  expect(await editRemoteSwelloPost(scope, edit)).toMatchObject({ results: [{ operationId: "edit-1", status: "RECEIPT_CONFIRMED" }, { operationId: "editB-1", status: "INTENT", reason: "TARGET_CHANGED" }] });
  expect(f.patch).toHaveBeenCalledTimes(1);
  expect(f.operations.find(row => row.id === "editB-1")).toMatchObject({ state: "INTENT" });
});

// ─── Defect A (owner, 2026-10-16): a held post at Swello takes a Change Time ──
const confirmedCaption = () => f.posts.mockResolvedValue({ data: { posts: [{ id: "post-1", content_id: 11, platform: "instagram", status: "queued", caption: "new" }], has_more: false } });
it("a held post at Swello is PATCHed, its readback confirms, and it STAYS held", async () => {
  f.post.status = "PENDING_APPROVAL";
  f.tx.postTarget.findMany.mockResolvedValue([{ id: "target", connectedAccountId: "account", status: "PENDING_APPROVAL" }]);
  confirmedCaption();
  expect(await editRemoteSwelloPost(scope, edit)).toMatchObject({ results: [{ operationId: "edit-1", status: "RECEIPT_CONFIRMED" }] });
  expect(f.patch).toHaveBeenCalledTimes(1);
  expect(f.post).toMatchObject({ status: "PENDING_APPROVAL", description: "new" });
});
it.each([
  ["a published post", { status: "PUBLISHED" }, "SCHEDULED", null],
  ["a cancelled post", { status: "CANCELLED" }, "CANCELLED", null],
  ["a failed post", { status: "FAILED" }, "FAILED", null],
  ["a held post whose target was published", { status: "PENDING_APPROVAL" }, "PUBLISHED", null],
  ["a post Swello reports in progress", { status: "SCHEDULED" }, "SCHEDULED", "in progress"],
] as const)("still refuses TERMINAL for %s, with no HTTP", async (_label, post, targetStatus, remoteStatus) => {
  Object.assign(f.post, post);
  f.operations[0].remoteStatus = remoteStatus;
  f.tx.postTarget.findMany.mockResolvedValue([{ id: "target", connectedAccountId: "account", status: targetStatus }]);
  await expect(editRemoteSwelloPost(scope, edit)).rejects.toThrow("TERMINAL");
  expect(f.patch).not.toHaveBeenCalled();
});

// ─── Defect B: 429/503 park the PATCH for the resend pass ───────────────────
it.each([[503, "temporarily_unavailable", "TEMPORARILY_UNAVAILABLE", 30_000], [429, "rate_limited", "RATE_LIMITED", 1_000]] as const)("HTTP %i parks the edit until its Retry-After (REFUSED, settled for later edits and cancels)", async (status, code, refusalCode, retryAfterMs) => {
  f.patch.mockRejectedValue(new SwelloError("HTTP", "UNKNOWN_COMMIT", status, retryAfterMs, { error: { code, message: "private" } }));
  const before = Date.now();
  expect(await editRemoteSwelloPost(scope, edit)).toMatchObject({ results: [{ status: "REFUSED", reason: refusalCode }] });
  const op = f.operations.find(row => row.id === "edit-1");
  expect(op).toMatchObject({ state: "REFUSED", refusalCode });
  expect(op.leaseExpiresAt.getTime()).toBeGreaterThanOrEqual(before + retryAfterMs);
  expect(op.leaseExpiresAt.getTime()).toBeLessThanOrEqual(Date.now() + retryAfterMs);
});
it("a definitive 400 is refused but never parked", async () => {
  f.patch.mockRejectedValue(new SwelloError("HTTP", "UNKNOWN_COMMIT", 400, null, { error: { code: "scheduled_too_soon", message: "private" } }));
  await editRemoteSwelloPost(scope, edit);
  const op = f.operations.find(row => row.id === "edit-1");
  expect(op).toMatchObject({ state: "REFUSED", refusalCode: "SCHEDULED_TOO_SOON" });
  const { isParkedSwelloEdit } = await import("../approval-deadline");
  expect(isParkedSwelloEdit(op)).toBe(false);
});

// ─── A group with one account refused at save (owner: GROUP_NOT_CONFIRMED) ──
function twoAccounts(sibling: Record<string, unknown>) {
  f.stamp.source.targets.push({ ...f.stamp.source.targets[0], targetId: "targetB", accountMappingId: "mappingB", connectedAccountId: "accountB", remoteAccountId: 23, platform: "TIKTOK" });
  f.stamp.expectedOperationCount = 2; f.stamp.operationIds.push("scheduleB"); f.stamp.operationHashes.scheduleB = f.stamp.operationHashes.schedule;
  f.operations.push({ ...f.operations[0], id: "scheduleB", accountMappingId: "mappingB", remoteAccountId: 23, ...sibling });
  f.tx.swelloAccountMapping = { findUnique: vi.fn(async () => ({ creatorMappingId: "creator-map", connectedAccountId: "accountB" })) };
  f.tx.connectedAccount = { findMany: vi.fn(async () => [{ id: "accountB", platform: "TIKTOK", username: "fixture_tiktok" }]) };
}
it("edits the live accounts only; the refused one stays off and is named", async () => {
  twoAccounts({ state: "REFUSED", refusalCode: "ACCOUNT_UNSCHEDULABLE", remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptConfirmedAt: null });
  f.tx.postTarget.findMany.mockResolvedValue([{ id: "target", connectedAccountId: "account", status: "SCHEDULED" }, { id: "targetB", connectedAccountId: "accountB", status: "FAILED" }]);
  confirmedCaption();
  expect(await editRemoteSwelloPost(scope, edit)).toEqual({ status: "RESULTS", results: [{ operationId: "edit-1", status: "RECEIPT_CONFIRMED" }], offAccounts: [{ platform: "TIKTOK", username: "fixture_tiktok" }] });
  expect(f.patch).toHaveBeenCalledTimes(1);
  expect(f.operations.filter(row => row.action === "PATCH").map(row => row.accountMappingId)).toEqual(["mapping"]);
  const { swelloOffAccountsCopy } = await import("../remote-edit");
  expect(swelloOffAccountsCopy([{ platform: "TIKTOK", username: "fixture_tiktok" }])).toBe("@fixture_tiktok on TikTok stays off this post");
  expect(swelloOffAccountsCopy([{ platform: "TIKTOK", username: "a" }, { platform: "YOUTUBE", username: null }])).toBe("@a on TikTok and One account on YouTube stay off this post");
});
it.each(["INTENT", "ATTEMPTING", "UNKNOWN", "CONFIRMATION_REQUIRED"])("keeps GROUP_NOT_CONFIRMED while a sibling is %s", async state => {
  twoAccounts({ state, remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptConfirmedAt: null });
  f.tx.postTarget.findMany.mockResolvedValue([{ id: "target", connectedAccountId: "account", status: "SCHEDULED" }, { id: "targetB", connectedAccountId: "accountB", status: "SCHEDULED" }]);
  await expect(editRemoteSwelloPost(scope, edit)).rejects.toThrow("GROUP_NOT_CONFIRMED");
  expect(f.patch).not.toHaveBeenCalled();
});
