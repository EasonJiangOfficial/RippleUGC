import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), updateMany: vi.fn(), submit: vi.fn(), postLogCreate: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { scheduledPost: { findMany: mocks.findMany, updateMany: mocks.updateMany }, postLog: { create: mocks.postLogCreate } } }));
vi.mock("../ready-post", () => ({ submitReadySwelloPost: mocks.submit }));
const notify = vi.fn();
vi.mock("@/lib/notification-service", () => ({ createNotification: (...args: unknown[]) => notify(...args) }));

import { retryPendingDriveSwelloPosts } from "../retry-pending-drive";

beforeEach(() => {
  mocks.findMany.mockReset().mockResolvedValue([{ id: "drive-post", userId: "creator", scheduledAt: new Date("2099-01-01T00:00:00Z") }]);
  mocks.submit.mockReset().mockResolvedValue({ status: "RECEIPT_PENDING" });
  mocks.postLogCreate.mockReset().mockResolvedValue({});
  mocks.updateMany.mockReset().mockResolvedValue({ count: 1 });
  notify.mockReset().mockResolvedValue({});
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
      userId: "creator", status: "SCHEDULED", publishTransport: "SWELLO_PENDING",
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
      status: "SCHEDULED",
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
