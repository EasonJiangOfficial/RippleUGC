/**
 * Owner, 2026-10-16: "Reschedule" on a FAILED Boosted post that never reached
 * Swello answered "This post is managed by its publishing provider." The fix
 * must never clear SWELLO_PENDING: a refused request would otherwise hand the
 * FAILED premium row to legacy recovery and the per-target PFM Retry.
 */
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  gate: null as unknown, user: vi.fn(), trial: vi.fn(), targets: vi.fn(), postLog: vi.fn(), check: vi.fn(), assert: vi.fn(), limits: vi.fn(), submit: vi.fn(),
  tx: { scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() }, $queryRaw: vi.fn(), swelloOperation: { count: vi.fn() }, postTarget: { updateMany: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  user: { findUnique: m.user }, postTarget: { findMany: m.targets }, postLog: { create: m.postLog },
  $transaction: (cb: (t: typeof m.tx) => unknown) => cb(m.tx),
} }));
vi.mock("../boosted-slot-guard", async (orig) => ({ ...(await orig<typeof import("../boosted-slot-guard")>()), checkBoostedSlot: m.check, assertBoostedSlotInTx: m.assert }));
vi.mock("../capabilities", () => ({ getBoostedLimits: m.limits }));
vi.mock("@/lib/trial-gate", async (orig) => ({ ...(await orig<typeof import("@/lib/trial-gate")>()), unpaidTrialOverAt: m.trial }));
vi.mock("../ready-post", () => ({ submitReadySwelloPost: m.submit }));

import { rescheduleNeverSentPending } from "../reschedule-never-sent";
import { BoostedSlotRefusal } from "../boosted-slot-guard";

const LATER = () => new Date(Date.now() + 4 * 3_600_000);
const run = (scheduledAt = LATER()) => rescheduleNeverSentPending({ scheduledPostId: "p1", userId: "u1", scheduledAt });

beforeEach(() => {
  vi.clearAllMocks();
  m.user.mockResolvedValue({ adminRole: "ADMIN", trialEndsAt: null });
  m.trial.mockReturnValue(false);
  m.targets.mockResolvedValue([{ connectedAccountId: "ig" }, { connectedAccountId: "tt" }]);
  m.check.mockResolvedValue(null);
  m.assert.mockResolvedValue(undefined);
  m.limits.mockResolvedValue({});
  m.submit.mockResolvedValue({ status: "RECEIPT_PENDING", groupId: "g", operations: [] });
  m.postLog.mockResolvedValue({});
  m.gate = { creatorRequireApproval: false, campaign: { id: "c1", brandId: null, requireApproval: false, approvalMode: "NONE", brand: null } };
  m.tx.scheduledPost.findUnique.mockImplementation(async (args: { select: Record<string, unknown> }) => ("creatorRequireApproval" in args.select ? m.gate : { campaignId: "c1" }));
  m.tx.$queryRaw.mockResolvedValue([]);
  m.tx.swelloOperation.count.mockResolvedValue(0);
  m.tx.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  m.tx.postTarget.updateMany.mockResolvedValue({ count: 0 });
});

it("writes the new time FAILED -> SCHEDULED under the lock, keeps SWELLO_PENDING, then submits", async () => {
  const at = LATER();
  await expect(run(at)).resolves.toMatchObject({ status: "RESCHEDULED", submit: { status: "RECEIPT_PENDING" } });
  expect(m.tx.$queryRaw).toHaveBeenCalledTimes(3); // User, Campaign, ScheduledPost
  expect(m.assert).toHaveBeenCalledOnce();
  const cas = m.tx.scheduledPost.updateMany.mock.calls[0][0];
  expect(cas.where).toMatchObject({ id: "p1", userId: "u1", status: "FAILED", premiumRail: true, publishTransport: "SWELLO_PENDING", publishJobId: null, publishHandoff: null });
  expect(cas.data).toEqual({ scheduledAt: at, status: "SCHEDULED" });
  expect(cas.data).not.toHaveProperty("publishTransport");
  expect(m.submit).toHaveBeenCalledWith({ userId: "u1", scheduledPostId: "p1" });
});

it("refuses a time inside the 3-hour door before any write", async () => {
  const res = await run(new Date(Date.now() + 2 * 3_600_000));
  expect(res).toMatchObject({ status: "REFUSED", httpStatus: 400, body: { code: "BOOSTED_MIN_LEAD_TIME" } });
  expect(m.tx.scheduledPost.updateMany).not.toHaveBeenCalled();
  expect(m.submit).not.toHaveBeenCalled();
});

it("refuses a boosted time past an unpaid trial before any write (admins exempt)", async () => {
  m.user.mockResolvedValue({ adminRole: null, trialEndsAt: new Date(Date.now() + 3_600_000) });
  m.trial.mockReturnValue(true);
  await expect(run()).resolves.toMatchObject({ status: "REFUSED", httpStatus: 403, body: { code: "BOOSTED_BEYOND_TRIAL" } });
  expect(m.tx.scheduledPost.updateMany).not.toHaveBeenCalled();
  expect(m.submit).not.toHaveBeenCalled();

  m.user.mockResolvedValue({ adminRole: "ADMIN", trialEndsAt: new Date(Date.now() + 3_600_000) });
  await expect(run()).resolves.toMatchObject({ status: "RESCHEDULED" });
});

it("refuses a slot clash before any write, and a clash found under the lock", async () => {
  m.check.mockResolvedValueOnce({ code: "BOOSTED_POSTS_TOO_CLOSE", message: "too close", nextAllowedAt: null });
  await expect(run()).resolves.toMatchObject({ status: "REFUSED", httpStatus: 409 });
  expect(m.tx.scheduledPost.updateMany).not.toHaveBeenCalled();

  m.assert.mockRejectedValueOnce(new BoostedSlotRefusal({ code: "BOOSTED_POSTS_TOO_CLOSE", message: "too close", nextAllowedAt: null }));
  await expect(run()).resolves.toMatchObject({ status: "REFUSED", httpStatus: 409 });
  expect(m.tx.scheduledPost.updateMany).not.toHaveBeenCalled();
  expect(m.submit).not.toHaveBeenCalled();
});

it("is not eligible once Swello has any operation, or the row changed under the lock", async () => {
  m.tx.swelloOperation.count.mockResolvedValueOnce(1);
  await expect(run()).resolves.toEqual({ status: "NOT_ELIGIBLE" });
  expect(m.tx.scheduledPost.updateMany).not.toHaveBeenCalled();

  m.tx.scheduledPost.updateMany.mockResolvedValueOnce({ count: 0 });
  await expect(run()).resolves.toEqual({ status: "NOT_ELIGIBLE" });
  expect(m.submit).not.toHaveBeenCalled();
});

it("logs a BLOCKED submit on the post (the sweep retries it)", async () => {
  m.submit.mockResolvedValue({ status: "BLOCKED", reason: "LEAD_TIME" });
  await expect(run()).resolves.toMatchObject({ status: "RESCHEDULED", submit: { status: "BLOCKED" } });
  expect(m.postLog).toHaveBeenCalledWith({ data: expect.objectContaining({ scheduledPostId: "p1", level: "WARN", message: expect.stringContaining("LEAD_TIME") }) });
});

// Owner's own post has "Require approval before publishing" on.
it("re-holds a post that needs approval: PENDING_APPROVAL, held-boosted shape, no submit", async () => {
  m.gate = { creatorRequireApproval: true, campaign: { id: "c1", brandId: null, requireApproval: false, approvalMode: "NONE", brand: null } };
  const at = LATER();
  await expect(run(at)).resolves.toEqual({ status: "HELD" });
  const cas = m.tx.scheduledPost.updateMany.mock.calls[0][0];
  expect(cas.where).toMatchObject({ status: "FAILED", publishTransport: "SWELLO_PENDING" });
  expect(cas.data).toEqual({ scheduledAt: at, status: "PENDING_APPROVAL", publishTransport: null });
  expect(m.tx.postTarget.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "PENDING_APPROVAL" } }));
  expect(m.submit).not.toHaveBeenCalled();
});

it("refuses a time past the 120-day horizon before any write", async () => {
  await expect(run(new Date(Date.now() + 121 * 86_400_000))).resolves.toMatchObject({ status: "REFUSED", httpStatus: 400, body: { code: "BOOSTED_MAX_LEAD_TIME" } });
  expect(m.tx.scheduledPost.updateMany).not.toHaveBeenCalled();
});
