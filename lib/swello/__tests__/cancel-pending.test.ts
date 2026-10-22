/**
 * B6: a FAILED never-sent Boosted post ("2099 format": FAILED, SWELLO_PENDING,
 * 0 operations) could not be cancelled or deleted: cancelPendingSwelloPost
 * answered BLOCKED STATE_CHANGED and the route turned it into the misleading
 * "managed by its publishing provider" 409.
 */
import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ post: {} as any, targets: [] as any[], ops: [] as any[], refund: vi.fn(), writes: [] as any[] }));
/** Just enough of Prisma's where for the operation reads: equals, in, notIn, gt, null, OR. */
const matches = (row: any, where: any): boolean => Object.entries(where).every(([key, want]: [string, any]) =>
  key === "OR" ? want.some((alt: any) => matches(row, alt))
    : want === null ? row[key] == null
    : typeof want !== "object" ? row[key] === want
    : ("in" in want ? want.in.includes(row[key]) : true) &&
      ("notIn" in want ? !want.notIn.includes(row[key]) : true) &&
      ("gt" in want ? row[key] != null && row[key] > want.gt : true));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: async (fn: (tx: unknown) => unknown) => fn({
  $queryRaw: async () => [],
  scheduledPost: { findUnique: async () => f.post, update: async (args: any) => { f.writes.push(["post", args.data]); return {}; } },
  postEditAsset: { count: async () => 0 },
  swelloOperation: {
    count: async ({ where }: any) => f.ops.filter(op => matches(op, where)).length,
    findMany: async ({ where }: any) => f.ops.filter(op => matches(op, where)),
  },
  postTarget: { findMany: async () => f.targets, updateMany: async (args: any) => { f.writes.push(["targets", args.data]); return { count: f.targets.length }; } },
  editRequest: { findMany: async () => [], findUnique: async () => null },
}) } }));
vi.mock("@/lib/credits/refund", () => ({ refundCreditsInTx: (...args: unknown[]) => f.refund(...args) }));
vi.mock("@/lib/posts/editor-hold", () => ({ EDIT_HOLD_REQUEST_SELECT: {}, isOutAtEditor: () => false, hasOpenPaidEditRequest: () => false }));
import { cancelPendingSwelloPost } from "../cancel-pending";
const input = { userId: "creator", scheduledPostId: "post" };
const target = (status: string) => ({ status, providerPostId: null, platformPostId: null, publishedAt: null });
beforeEach(() => {
  f.post = { id: "post", userId: "creator", campaignId: null, status: "FAILED", publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null, videoId: "video", batchEditRequestId: null };
  f.targets = [target("SCHEDULED"), target("FAILED")];
  f.ops = []; f.writes = [];
  f.refund.mockReset().mockResolvedValue({ ok: true, refundedCredits: 0 });
});
it("cancels a FAILED never-sent post (today: BLOCKED STATE_CHANGED)", async () => {
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "CANCELLED", duplicate: false, refundedCredits: 0 });
  expect(f.writes).toContainEqual(["post", { status: "CANCELLED" }]);
  expect(f.writes).toContainEqual(["targets", { status: "CANCELLED" }]);
  // The marker never leaves SWELLO_PENDING, so nothing can send it anywhere.
  expect(f.writes.some(([, data]) => "publishTransport" in data)).toBe(false);
});
// SPEC CHANGE (owner 2026-10-21, credits = "Editing only, no refund").
it("never refunds credits when it closes a Boosted post out", async () => {
  f.refund.mockResolvedValue({ ok: true, refundedCredits: 12 });
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "CANCELLED", duplicate: false, refundedCredits: 0 });
  expect(f.refund).not.toHaveBeenCalled();
});
it("closes out a REJECTED never-sent post", async () => {
  f.post.status = "REJECTED"; f.targets = [target("REJECTED")];
  expect(await cancelPendingSwelloPost(input)).toMatchObject({ status: "CANCELLED" });
});
it("cancels a HELD never-sent post too", async () => {
  f.post.status = "PENDING_APPROVAL"; f.targets = [target("PENDING_APPROVAL")];
  expect(await cancelPendingSwelloPost(input)).toMatchObject({ status: "CANCELLED" });
});
// SPEC CHANGE (owner 2026-10-21: "swello is disconinuiign services"). An
// operation journal no longer blocks the LOCAL close-out: nothing reads it any
// more, so the row could otherwise never leave the planner.
// One account mapping, the schedule made two hours ago, unless a case says otherwise.
const op = (extra: Record<string, unknown>) => ({ scheduledPostId: "post", accountMappingId: "am-1", createdAt: new Date(Date.now() - 2 * 3_600_000), action: "SCHEDULE", state: "RECEIPT_CONFIRMED", remoteStatus: null, remoteScheduledFor: null, remotePostedAt: null, ...extra });
const future = () => new Date(Date.now() + 48 * 3_600_000);
const past = () => new Date(Date.now() - 2 * 3_600_000);
const cancelledNow = (extra: Record<string, unknown> = {}) => op({ action: "CANCEL", state: "CANCEL_CONFIRMED", createdAt: new Date(), ...extra });
it("closes out locally even with a Swello operation journal", async () => {
  f.ops = [op({ state: "REFUSED", remoteScheduledFor: future() }), op({ remoteScheduledFor: new Date(Date.now() - 3_600_000) }), op({ action: "CANCEL", state: "CANCEL_LOCKED" })];
  expect(await cancelPendingSwelloPost(input)).toMatchObject({ status: "CANCELLED", duplicate: false });
});
// Review F4: there is no remote cancel any more, so a schedule Swello accepted
// for the future would still publish under a local CANCELLED.
it.each([
  ["an accepted future SCHEDULE", op({ remoteScheduledFor: future() })],
  ["an accepted future PATCH", op({ action: "PATCH", state: "PATCH_CONFIRMED", remoteScheduledFor: future() })],
])("refuses while %s may still publish, and writes nothing", async (_label, live) => {
  f.ops = [live];
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "BLOCKED", reason: "OPERATIONS_EXIST" });
  expect(f.writes).toEqual([]);
});
// SPEC CHANGE (review F4, 2026-10-22): the CANCEL must be for the same account
// mapping and made after the schedule. The fixture now says which account.
it("closes out once a CANCEL for that schedule's account was confirmed at Swello", async () => {
  f.ops = [op({ remoteScheduledFor: future() }), cancelledNow()];
  expect(await cancelPendingSwelloPost(input)).toMatchObject({ status: "CANCELLED" });
});
// Review F2: Swello's own non-terminal status is live whatever remoteScheduledFor says.
it.each(["scheduled", "queued", "assigned", "in progress"])("refuses while Swello reports %s, even past the slot", async (remoteStatus) => {
  f.ops = [op({ remoteStatus, remoteScheduledFor: past() })];
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "BLOCKED", reason: "OPERATIONS_EXIST" });
  expect(f.writes).toEqual([]);
});
it.each(["failed", "cancelled"])("a schedule Swello reports %s does not block, even with a future slot", async (remoteStatus) => {
  f.ops = [op({ remoteStatus, remoteScheduledFor: future() })];
  expect(await cancelPendingSwelloPost(input)).toMatchObject({ status: "CANCELLED" });
});
// Review F4: operations are per account mapping.
it("refuses when only ANOTHER account's schedule was cancelled", async () => {
  f.ops = [op({ remoteScheduledFor: future() }), op({ accountMappingId: "am-2", remoteScheduledFor: future() }), cancelledNow()];
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "BLOCKED", reason: "OPERATIONS_EXIST" });
  expect(f.writes).toEqual([]);
});
it("refuses when the confirmed CANCEL is older than the live schedule", async () => {
  f.ops = [cancelledNow({ createdAt: new Date(Date.now() - 5 * 3_600_000) }), op({ remoteScheduledFor: future() })];
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "BLOCKED", reason: "OPERATIONS_EXIST" });
});
it("a future schedule that already posted does not block", async () => {
  f.ops = [op({ remoteScheduledFor: future(), remotePostedAt: new Date() })];
  expect(await cancelPendingSwelloPost(input)).toMatchObject({ status: "CANCELLED" });
});
it("still refuses once a target went out", async () => {
  f.targets = [{ ...target("PUBLISHED"), publishedAt: new Date() }];
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "BLOCKED", reason: "STATE_CHANGED" });
  f.targets = [target("SCHEDULED")]; f.post.status = "PUBLISHING";
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "BLOCKED", reason: "STATE_CHANGED" });
});
