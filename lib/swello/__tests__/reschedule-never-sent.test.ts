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

// Clear of both floors: 3h unheld, 4h10 held (lead-time.ts HELD_BOOSTED_MIN_LEAD_MS).
const LATER = () => new Date(Date.now() + 5 * 3_600_000);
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
  m.gate = { status: "FAILED", creatorRequireApproval: false, campaign: { id: "c1", brandId: null, requireApproval: false, approvalMode: "NONE", brand: null } };
  m.tx.scheduledPost.findUnique.mockImplementation(async (args: { select: Record<string, unknown> }) => ("creatorRequireApproval" in args.select ? m.gate : { campaignId: "c1" }));
  m.tx.$queryRaw.mockResolvedValue([]);
  m.tx.swelloOperation.count.mockResolvedValue(0);
  m.tx.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  m.tx.postTarget.updateMany.mockResolvedValue({ count: 0 });
});

it("writes the new time FAILED -> SCHEDULED under the lock, keeps SWELLO_PENDING, then submits", async () => {
  const at = LATER();
  await expect(run(at)).resolves.toMatchObject({ status: "RESCHEDULED", held: false, submit: { status: "RECEIPT_PENDING" } });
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

// B7: the BLOCKED reason is persisted by the submit itself (ready-post.ts),
// and "retries automatically" is never said for LEAD_TIME.
it("does not write its own 'retries automatically' log for a BLOCKED submit", async () => {
  m.submit.mockResolvedValue({ status: "BLOCKED", reason: "LEAD_TIME" });
  await expect(run()).resolves.toMatchObject({ status: "RESCHEDULED", submit: { status: "BLOCKED" } });
  expect(m.postLog).not.toHaveBeenCalled();
});
it("an unexpected submit failure is logged as a real automatic retry", async () => {
  m.submit.mockRejectedValue(new Error("db"));
  await expect(run()).resolves.toMatchObject({ status: "RESCHEDULED", submit: { status: "ERROR" } });
  expect(m.postLog).toHaveBeenCalledWith({ data: expect.objectContaining({ scheduledPostId: "p1", message: expect.stringContaining("tries again") }) });
});

// Spec §2.1 (owner, 2026-10-16): "Even without approval, it should still
// schedule it with Swello". The old re-hold dropped to a null transport and
// waited for approval to send, so a long approval missed the 3-hour window.
it("re-holds a FAILED post that needs approval AND schedules it with Swello: stays SWELLO_PENDING", async () => {
  m.gate = { status: "FAILED", creatorRequireApproval: true, campaign: { id: "c1", brandId: null, requireApproval: false, approvalMode: "NONE", brand: null } };
  const at = LATER();
  await expect(run(at)).resolves.toMatchObject({ status: "RESCHEDULED", held: true, submit: { status: "RECEIPT_PENDING" } });
  const cas = m.tx.scheduledPost.updateMany.mock.calls[0][0];
  expect(cas.where).toMatchObject({ status: "FAILED", publishTransport: "SWELLO_PENDING" });
  expect(cas.data).toEqual({ scheduledAt: at, status: "PENDING_APPROVAL" });
  expect(cas.data).not.toHaveProperty("publishTransport");
  expect(m.tx.postTarget.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "PENDING_APPROVAL" } }));
  expect(m.submit).toHaveBeenCalledWith({ userId: "u1", scheduledPostId: "p1" });
});

// B5: a SCHEDULED or held SWELLO_PENDING row with zero operations could not be
// rescheduled at all ("even when I try to schedule ahead").
it.each([
  ["SCHEDULED", false],
  ["PENDING_APPROVAL", true],
])("reschedules a never-sent %s row in place and submits it", async (status, held) => {
  m.gate = { status, creatorRequireApproval: true, campaign: { id: "c1", brandId: null, requireApproval: false, approvalMode: "NONE", brand: null } };
  const at = LATER();
  await expect(run(at)).resolves.toMatchObject({ status: "RESCHEDULED", held });
  const cas = m.tx.scheduledPost.updateMany.mock.calls[0][0];
  expect(cas.where).toMatchObject({ status, publishTransport: "SWELLO_PENDING" });
  expect(cas.data).toEqual({ scheduledAt: at, status: held ? "PENDING_APPROVAL" : "SCHEDULED" });
  expect(m.submit).toHaveBeenCalledOnce();
});
it("is not eligible from a terminal status", async () => {
  m.gate = { status: "PUBLISHED", creatorRequireApproval: false, campaign: null };
  await expect(run()).resolves.toEqual({ status: "NOT_ELIGIBLE" });
  expect(m.tx.scheduledPost.updateMany).not.toHaveBeenCalled();
});

it("refuses a time past the 120-day horizon before any write", async () => {
  await expect(run(new Date(Date.now() + 121 * 86_400_000))).resolves.toMatchObject({ status: "REFUSED", httpStatus: 400, body: { code: "BOOSTED_MAX_LEAD_TIME" } });
  expect(m.tx.scheduledPost.updateMany).not.toHaveBeenCalled();
});

// Ruling 2026-10-17: a HELD Boosted post needs 4 hours, refused under the lock
// before the CAS, so nothing is written, sent or charged.
it.each([
  ["PENDING_APPROVAL", true],
  ["FAILED", true],
  ["SCHEDULED", false],
])("a %s row at now+3h30 (held: %s): held refused before any write, unheld rescheduled", async (status, held) => {
  m.gate = { status, creatorRequireApproval: true, campaign: { id: "c1", brandId: null, requireApproval: false, approvalMode: "NONE", brand: null } };
  const res = await run(new Date(Date.now() + 3.5 * 3_600_000));
  if (held) {
    expect(res).toMatchObject({ status: "REFUSED", httpStatus: 400, body: { code: "BOOSTED_HELD_MIN_LEAD_TIME", error: expect.stringContaining("at least 4 hours away") } });
    expect(m.tx.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(m.submit).not.toHaveBeenCalled();
  } else {
    expect(res).toMatchObject({ status: "RESCHEDULED", held: false });
  }
});
it("a held row at now+4h15 is rescheduled and stays held", async () => {
  m.gate = { status: "PENDING_APPROVAL", creatorRequireApproval: true, campaign: { id: "c1", brandId: null, requireApproval: false, approvalMode: "NONE", brand: null } };
  await expect(run(new Date(Date.now() + 4 * 3_600_000 + 15 * 60_000))).resolves.toMatchObject({ status: "RESCHEDULED", held: true });
});
