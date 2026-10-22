/**
 * B6: a FAILED never-sent Boosted post ("2099 format": FAILED, SWELLO_PENDING,
 * 0 operations) could not be cancelled or deleted: cancelPendingSwelloPost
 * answered BLOCKED STATE_CHANGED and the route turned it into the misleading
 * "managed by its publishing provider" 409.
 */
import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ post: {} as any, targets: [] as any[], ops: 0, refund: vi.fn(), writes: [] as any[] }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: async (fn: (tx: unknown) => unknown) => fn({
  $queryRaw: async () => [],
  scheduledPost: { findUnique: async () => f.post, update: async (args: any) => { f.writes.push(["post", args.data]); return {}; } },
  postEditAsset: { count: async () => 0 },
  swelloOperation: { count: async () => f.ops },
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
  f.ops = 0; f.writes = [];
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
it("closes out locally even with a Swello operation journal", async () => {
  f.ops = 1;
  expect(await cancelPendingSwelloPost(input)).toMatchObject({ status: "CANCELLED", duplicate: false });
});
it("still refuses once a target went out", async () => {
  f.targets = [{ ...target("PUBLISHED"), publishedAt: new Date() }];
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "BLOCKED", reason: "STATE_CHANGED" });
  f.targets = [target("SCHEDULED")]; f.post.status = "PUBLISHING";
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "BLOCKED", reason: "STATE_CHANGED" });
});
