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
  expect(f.writes).toContainEqual(["post", { status: "CANCELLED", publishTransport: null }]);
  expect(f.writes).toContainEqual(["targets", { status: "CANCELLED" }]);
  // The marker never leaves SWELLO_PENDING for good.
  expect(f.writes.at(-1)).toEqual(["post", { publishTransport: "SWELLO_PENDING" }]);
});
it("cancels a HELD never-sent post too", async () => {
  f.post.status = "PENDING_APPROVAL"; f.targets = [target("PENDING_APPROVAL")];
  expect(await cancelPendingSwelloPost(input)).toMatchObject({ status: "CANCELLED" });
});
it("still refuses once anything reached Swello, or a target went out", async () => {
  f.ops = 1;
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "BLOCKED", reason: "OPERATIONS_EXIST" });
  f.ops = 0; f.targets = [{ ...target("PUBLISHED"), publishedAt: new Date() }];
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "BLOCKED", reason: "STATE_CHANGED" });
  f.targets = [target("SCHEDULED")]; f.post.status = "PUBLISHING";
  expect(await cancelPendingSwelloPost(input)).toEqual({ status: "BLOCKED", reason: "STATE_CHANGED" });
});
