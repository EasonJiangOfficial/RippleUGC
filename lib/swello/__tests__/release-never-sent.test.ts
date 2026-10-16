/**
 * Owner, 2026-10-16: "Reschedule" on a FAILED Boosted post that never reached
 * Swello answered "This post is managed by its publishing provider."
 */
import { beforeEach, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({ $queryRaw: vi.fn(), swelloOperation: { count: vi.fn() }, scheduledPost: { updateMany: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (cb: (t: typeof tx) => unknown) => cb(tx) } }));

import { releaseNeverSentPendingTransport } from "../release-never-sent";

beforeEach(() => {
  vi.clearAllMocks();
  tx.$queryRaw.mockResolvedValue([]);
  tx.swelloOperation.count.mockResolvedValue(0);
  tx.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
});

it("releases a FAILED, never-sent pending row under the row lock", async () => {
  await expect(releaseNeverSentPendingTransport({ scheduledPostId: "p1", userId: "u1" })).resolves.toBe(true);
  expect(tx.$queryRaw).toHaveBeenCalledOnce();
  expect(tx.scheduledPost.updateMany).toHaveBeenCalledWith({
    where: { id: "p1", userId: "u1", status: "FAILED", publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null },
    data: { publishTransport: null },
  });
});

it("never releases a row that has any Swello operation", async () => {
  tx.swelloOperation.count.mockResolvedValue(1);
  await expect(releaseNeverSentPendingTransport({ scheduledPostId: "p1", userId: "u1" })).resolves.toBe(false);
  expect(tx.scheduledPost.updateMany).not.toHaveBeenCalled();
});

it("reports false when the row changed under the lock (CAS missed)", async () => {
  tx.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
  await expect(releaseNeverSentPendingTransport({ scheduledPostId: "p1", userId: "u1" })).resolves.toBe(false);
});
