import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), updateMany: vi.fn(), submit: vi.fn(), postLogCreate: vi.fn(), targetUpdateMany: vi.fn(), lastBlock: vi.fn(), deadlineSweep: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { scheduledPost: { findMany: mocks.findMany, updateMany: mocks.updateMany }, postTarget: { updateMany: mocks.targetUpdateMany }, postLog: { create: mocks.postLogCreate } } }));
vi.mock("../ready-post", () => ({ submitReadySwelloPost: mocks.submit, lastSwelloBlockReason: mocks.lastBlock, isLastingSwelloBlock: (reason: string) => !["SOURCE_CHANGED", "DISABLED"].includes(reason), isPostSettingsSwelloBlock: (reason: string) => ["UNSUPPORTED_SETTINGS", "UNSUPPORTED_FACEBOOK"].includes(reason) }));
vi.mock("../approval-deadline", async (original) => ({ ...(await original<typeof import("../approval-deadline")>()), cancelHeldBoostedPastDeadline: mocks.deadlineSweep }));
const notify = vi.fn();
vi.mock("@/lib/notification-service", () => ({ createNotification: (...args: unknown[]) => notify(...args) }));

import { retryPendingDriveSwelloPosts } from "../retry-pending-drive";

beforeEach(() => {
  mocks.findMany.mockReset().mockResolvedValue([{ id: "drive-post", userId: "creator", scheduledAt: new Date("2099-01-01T00:00:00Z") }]);
  mocks.submit.mockReset().mockResolvedValue({ status: "RECEIPT_PENDING" });
  mocks.postLogCreate.mockReset().mockResolvedValue({});
  mocks.updateMany.mockReset().mockResolvedValue({ count: 1 });
  notify.mockReset().mockResolvedValue({});
  mocks.targetUpdateMany.mockReset().mockResolvedValue({ count: 1 });
  mocks.lastBlock.mockReset().mockResolvedValue(null);
  mocks.deadlineSweep.mockReset().mockResolvedValue([]);
});

it("records an actionable state when a retry is now inside the three-hour window", async () => {
  mocks.findMany.mockResolvedValue([{ id: "drive-post", userId: "creator", scheduledAt: new Date(Date.now() + 60_000) }]);
  await retryPendingDriveSwelloPosts({ userId: "creator" });
  expect(mocks.postLogCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
    scheduledPostId: "drive-post",
    message: expect.stringContaining("Pick a later time"),
  }) });
  // Moved 2026-10-16: the key is per slot, so a second too-late slot notifies again.
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ dedupeKey: expect.stringMatching(/^swello-drive-lead-time:drive-post:\d+$/) }));
  expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "FAILED" } }));
});

it("isolates a too-soon CAS failure and continues with later siblings", async () => {
  mocks.findMany.mockResolvedValue([
    { id: "late", userId: "creator", scheduledAt: new Date(Date.now() + 60_000) },
    { id: "future", userId: "creator", scheduledAt: new Date("2099-01-01") },
  ]);
  mocks.updateMany.mockRejectedValueOnce(new Error("temporary CAS failure"));
  const result = await retryPendingDriveSwelloPosts();
  expect(result[0]).toEqual({ postId: "late", result: { status: "ERROR" } });
  expect(result[1]).toEqual({ postId: "future", result: { status: "RECEIPT_PENDING" } });
});

it("selects exact pending Drive ownership, or a row never authorized, and retries the same post", async () => {
  await expect(retryPendingDriveSwelloPosts({ userId: "creator" })).resolves.toEqual([
    { postId: "drive-post", result: { status: "RECEIPT_PENDING" } },
  ]);
  // Moved 2026-10-16: the sweep was Drive-only; a never-authorized row of any
  // source is now retried too (owner: "nothing was sent to swello").
  expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({
      userId: "creator", status: { in: ["SCHEDULED", "PENDING_APPROVAL"] }, publishTransport: "SWELLO_PENDING",
      publishJobId: null, publishHandoff: null,
      OR: [
        { video: { is: { driveFileId: { not: null } } } },
        { swelloOperations: { none: {} } },
      ],
    }),
  }));
  expect(mocks.findMany.mock.calls[0][0].take).toBe(10);
  expect(mocks.submit).toHaveBeenCalledWith({ userId: "creator", scheduledPostId: "drive-post" });
});

it("isolates sibling failures", async () => {
  mocks.findMany.mockResolvedValue([{ id: "a", userId: "creator", scheduledAt: new Date("2099-01-01") }, { id: "b", userId: "creator", scheduledAt: new Date("2099-01-01") }]);
  mocks.submit.mockRejectedValueOnce(new Error("db")).mockResolvedValueOnce({ status: "BLOCKED", reason: "INVALID_INPUT" });
  expect(await retryPendingDriveSwelloPosts({ userId: "creator" })).toEqual([
    { postId: "a", result: { status: "ERROR" } },
    { postId: "b", result: { status: "BLOCKED", reason: "INVALID_INPUT" } },
  ]);
});

it("continues beyond the bounded batch on the next sweep", async () => {
  const first = Array.from({ length: 10 }, (_, index) => ({ id: `p${index}`, userId: "creator", scheduledAt: new Date("2099-01-01") }));
  mocks.findMany.mockResolvedValueOnce(first).mockResolvedValueOnce([{ id: "p10", userId: "creator", scheduledAt: new Date("2099-01-01") }]);
  expect(await retryPendingDriveSwelloPosts({ limit: 10 })).toHaveLength(10);
  expect(await retryPendingDriveSwelloPosts({ limit: 10 })).toHaveLength(1);
  expect(mocks.submit).toHaveBeenCalledTimes(11);
});

it("leaves a transient failure eligible for a later successful sweep", async () => {
  mocks.submit.mockRejectedValueOnce(new Error("temporary")).mockResolvedValueOnce({ status: "RECEIPT_PENDING" });
  expect((await retryPendingDriveSwelloPosts())[0].result).toEqual({ status: "ERROR" });
  expect((await retryPendingDriveSwelloPosts())[0].result).toEqual({ status: "RECEIPT_PENDING" });
  expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { updatedAt: expect.any(Date) } }));
});

// Owner, 2026-10-16: "nothing was sent to swello". A non-Drive Boosted post
// whose save-time submit was BLOCKED sat SWELLO_PENDING with nothing retrying.
it("also retries any pending Boosted row that never reached authorization", async () => {
  mocks.findMany.mockResolvedValue([{ id: "editor-cut-post", userId: "creator", scheduledAt: new Date("2099-01-01T00:00:00Z") }]);
  await retryPendingDriveSwelloPosts();
  expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({
      status: { in: ["SCHEDULED", "PENDING_APPROVAL"] },
      publishTransport: "SWELLO_PENDING",
      OR: expect.arrayContaining([{ swelloOperations: { none: {} } }]),
    }),
  }));
  expect(mocks.submit).toHaveBeenCalledWith({ userId: "creator", scheduledPostId: "editor-cut-post" });
});

it("submits, not fails, a row just under three hours out (inside the pipeline grace)", async () => {
  mocks.findMany.mockResolvedValue([{ id: "edge", userId: "creator", scheduledAt: new Date(Date.now() + 3 * 3_600_000 - 60_000) }]);
  await retryPendingDriveSwelloPosts();
  expect(mocks.submit).toHaveBeenCalledWith({ userId: "creator", scheduledPostId: "edge" });
  expect(mocks.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: "FAILED" } }));
});

// Spec §2.1 (owner, 2026-10-16): a held Boosted post is scheduled with Swello
// too, so the sweep retries a held row that never reached Swello.
it("retries a HELD pending row as well as a scheduled one", async () => {
  await retryPendingDriveSwelloPosts();
  expect(mocks.findMany.mock.calls[0][0].where.status).toEqual({ in: ["SCHEDULED", "PENDING_APPROVAL"] });
});

// B7: blocked for credits, then the slot ran out. The notice must say credits,
// not "needs 3 hours of lead time".
it("fails a too-late row with the persisted block reason, never the false lead-time copy", async () => {
  mocks.findMany.mockResolvedValue([{ id: "broke", userId: "creator", scheduledAt: new Date(Date.now() + 60_000) }]);
  mocks.lastBlock.mockResolvedValue("CREDIT_REFUSED");
  await retryPendingDriveSwelloPosts();
  const notice = notify.mock.calls[0][0];
  expect(notice.body).toMatch(/credits/);
  expect(notice.body).not.toMatch(/needs at least 3 hours of lead time/);
  expect(mocks.postLogCreate.mock.calls[0][0].data.message).toMatch(/credits/);
  // Nothing was sent, so the targets fail with the post (and can be cancelled).
  expect(mocks.targetUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "FAILED" } }));
});
it("keeps the lead-time copy when no lasting reason was persisted", async () => {
  mocks.findMany.mockResolvedValue([{ id: "late", userId: "creator", scheduledAt: new Date(Date.now() + 60_000) }]);
  mocks.lastBlock.mockResolvedValue("SOURCE_CHANGED");
  await retryPendingDriveSwelloPosts();
  expect(notify.mock.calls[0][0].body).toMatch(/3 hours of lead time/);
});

it("runs the approval-deadline sweep on the same tick", async () => {
  await retryPendingDriveSwelloPosts({ limit: 10 });
  expect(mocks.deadlineSweep).toHaveBeenCalledWith({ limit: 10 });
  mocks.deadlineSweep.mockRejectedValueOnce(new Error("db"));
  await expect(retryPendingDriveSwelloPosts()).resolves.toHaveLength(1);
});

// Owner, 2026-10-17: a Boosted Drive import with native TikTok choices was
// BLOCKED UNSUPPORTED_SETTINGS and retried every 2 minutes, forever, unsent.
it.each(["UNSUPPORTED_SETTINGS", "UNSUPPORTED_FACEBOOK"])("a post-settings block (%s) fails the never-sent row at once and never retries it", async reason => {
  mocks.submit.mockResolvedValue({ status: "BLOCKED", reason });
  expect(await retryPendingDriveSwelloPosts()).toEqual([{ postId: "drive-post", result: { status: "BLOCKED", reason } }]);
  // The CAS is exact: still never-sent, same slot, same owner.
  expect(mocks.updateMany).toHaveBeenCalledWith({
    where: expect.objectContaining({ id: "drive-post", userId: "creator", scheduledAt: new Date("2099-01-01T00:00:00Z"), publishTransport: "SWELLO_PENDING", status: { in: ["SCHEDULED", "PENDING_APPROVAL"] } }),
    data: { status: "FAILED" },
  });
  expect(mocks.targetUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "FAILED" } }));
  expect(mocks.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { updatedAt: expect.any(Date) } }));
  // The submit already logged and announced the fix once (recordSwelloBlock).
  expect(notify).not.toHaveBeenCalled();
  expect(mocks.postLogCreate).not.toHaveBeenCalled();
});
it("a lasting block that clears outside the post (credits) keeps rotating", async () => {
  mocks.submit.mockResolvedValue({ status: "BLOCKED", reason: "CREDIT_REFUSED" });
  await retryPendingDriveSwelloPosts();
  expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { updatedAt: expect.any(Date) } }));
  expect(mocks.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: "FAILED" } }));
});

// K8 (edge hunt 2026-10-17): sending a held row past its approval cutoff only
// creates a post the deadline sweep must cancel again, racing Swello's lock.
it("never sends a HELD row past its approval cutoff (its time minus the full jitter minus 3h): FAILED with the approval sentence", async () => {
  mocks.findMany.mockResolvedValue([{ id: "held", userId: "creator", scheduledAt: new Date(Date.now() + 3.5 * 3_600_000), status: "PENDING_APPROVAL" }]);
  mocks.lastBlock.mockResolvedValue("CREDIT_REFUSED");
  await retryPendingDriveSwelloPosts();
  expect(mocks.submit).not.toHaveBeenCalled();
  expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "FAILED" } }));
  expect(notify.mock.calls[0][0].body).toMatch(/no longer be approved in time: approval was needed by .+ ET/);
  expect(notify.mock.calls[0][0].body).not.toMatch(/credits/);
});
it("still sends a HELD row before its cutoff, and a SCHEDULED row at the same lead", async () => {
  mocks.findMany.mockResolvedValue([
    { id: "early", userId: "creator", scheduledAt: new Date(Date.now() + 5 * 3_600_000), status: "PENDING_APPROVAL" },
    { id: "approved", userId: "creator", scheduledAt: new Date(Date.now() + 3.5 * 3_600_000), status: "SCHEDULED" },
  ]);
  await retryPendingDriveSwelloPosts();
  expect(mocks.submit.mock.calls.map(([input]) => input.scheduledPostId)).toEqual(["early", "approved"]);
  expect(notify).not.toHaveBeenCalled();
});
