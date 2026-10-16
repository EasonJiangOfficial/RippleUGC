import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), log: vi.fn(), notify: vi.fn(), cancel: vi.fn(), ops: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  scheduledPost: { findMany: m.findMany, findFirst: m.findFirst, updateMany: m.updateMany },
  swelloOperation: { findMany: m.ops },
  postLog: { create: m.log },
} }));
vi.mock("@/lib/notification-service", () => ({ createNotification: m.notify }));
vi.mock("../remote-cancellation", () => ({ cancelSwelloGroupAndRefund: m.cancel }));
import { APPROVAL_DEADLINE_LEAD_MS, approvalDeadlineForPost, cancelHeldBoostedPastDeadline, isApprovalTooLate, swelloApprovalDeadline, SWELLO_MAX_JITTER_MS } from "../approval-deadline";

const slot = new Date("2026-10-20T18:00:00Z");
const schedule = (over: Record<string, unknown> = {}) => ({ id: "s1", action: "SCHEDULE", state: "RECEIPT_CONFIRMED", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: slot, receiptConfirmedAt: slot, requestBody: { scheduled_for: slot.toISOString() }, remoteScheduledFor: new Date(slot.getTime() - 20 * 60_000), ...over }) as any;

describe("swelloApprovalDeadline", () => {
  it("is the EARLIEST jittered Swello time minus 2h15m", () => {
    const ops = [schedule(), schedule({ id: "s2", accountMappingId: "m2", remoteContentId: 10, remotePostId: "p10", remoteScheduledFor: new Date(slot.getTime() - 50 * 60_000) })];
    expect(swelloApprovalDeadline({ scheduledAt: slot }, ops)).toEqual(new Date(slot.getTime() - 50 * 60_000 - APPROVAL_DEADLINE_LEAD_MS));
    expect(APPROVAL_DEADLINE_LEAD_MS).toBe(135 * 60_000);
  });
  it("assumes the earliest possible jitter while Swello's time is unknown", () => {
    const ops = [schedule({ state: "UNKNOWN", remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptConfirmedAt: null })];
    expect(swelloApprovalDeadline({ scheduledAt: slot }, ops)).toEqual(new Date(slot.getTime() - SWELLO_MAX_JITTER_MS - APPROVAL_DEADLINE_LEAD_MS));
  });
  it("uses a confirmed remote edit's re-jittered time", () => {
    const ops = [schedule(), { id: "e1", action: "PATCH", state: "RECEIPT_CONFIRMED", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: slot, receiptConfirmedAt: slot, requestBody: { scheduleOperationId: "s1" }, remoteScheduledFor: new Date(slot.getTime() + 3_600_000) } as any];
    expect(swelloApprovalDeadline({ scheduledAt: slot }, ops)).toEqual(new Date(slot.getTime() + 3_600_000 - APPROVAL_DEADLINE_LEAD_MS));
  });
  it("is null once nothing is left at Swello (cancelled for no approval)", () => {
    const ops = [schedule(), { id: "c1", action: "CANCEL", state: "CANCEL_CONFIRMED", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: null, receiptConfirmedAt: slot, requestBody: { scheduleOperationId: "s1" }, remoteScheduledFor: null } as any];
    expect(swelloApprovalDeadline({ scheduledAt: slot }, ops)).toBeNull();
    expect(isApprovalTooLate({ scheduledAt: slot }, ops, new Date(0))).toBe(true);
  });
  it("a never-sent held post uses its own time minus the jitter", () => {
    expect(swelloApprovalDeadline({ scheduledAt: slot }, [])).toEqual(new Date(slot.getTime() - SWELLO_MAX_JITTER_MS - APPROVAL_DEADLINE_LEAD_MS));
  });
  it("is too late at and after the deadline, not before", () => {
    const deadline = swelloApprovalDeadline({ scheduledAt: slot }, [schedule()])!;
    expect(isApprovalTooLate({ scheduledAt: slot }, [schedule()], new Date(deadline.getTime() - 1))).toBe(false);
    expect(isApprovalTooLate({ scheduledAt: slot }, [schedule()], deadline)).toBe(true);
  });
});

describe("approvalDeadlineForPost (GET)", () => {
  it("answers only for a held Boosted post owned by Swello", async () => {
    m.ops.mockResolvedValue([schedule()]);
    expect(await approvalDeadlineForPost({ id: "p", status: "SCHEDULED", premiumRail: true, publishTransport: "SWELLO", scheduledAt: slot })).toBeNull();
    expect(await approvalDeadlineForPost({ id: "p", status: "PENDING_APPROVAL", premiumRail: true, publishTransport: null, scheduledAt: slot })).toBeNull();
    expect(await approvalDeadlineForPost({ id: "p", status: "PENDING_APPROVAL", premiumRail: true, publishTransport: "SWELLO", scheduledAt: slot })).toEqual({
      approvalDeadline: new Date(slot.getTime() - 20 * 60_000 - APPROVAL_DEADLINE_LEAD_MS).toISOString(), tooLate: false,
    });
  });
});

describe("cancelHeldBoostedPastDeadline (the 2-minute sweep)", () => {
  const row = (id: string, ops = [schedule()]) => ({ id, userId: "creator", scheduledAt: slot, swelloOperations: ops });
  const deadline = new Date(slot.getTime() - 20 * 60_000 - APPROVAL_DEADLINE_LEAD_MS);
  const after = () => new Date(deadline.getTime() + 61_000);
  beforeEach(() => {
    vi.clearAllMocks();
    m.findMany.mockResolvedValue([row("held")]);
    m.findFirst.mockResolvedValue({ id: "held" });
    m.cancel.mockResolvedValue({ status: "CANCELLED", refundedCredits: 1 });
    m.updateMany.mockResolvedValue({ count: 1 });
    m.log.mockResolvedValue({});
    m.notify.mockResolvedValue({ ok: true });
  });
  it("cancels at Swello, refunds, keeps the post held off the schedule and tells the creator once", async () => {
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "held", status: "CANCELLED", refundedCredits: 1 }]);
    expect(m.findMany.mock.calls[0][0].where).toMatchObject({ status: "PENDING_APPROVAL", premiumRail: true, publishTransport: "SWELLO", targets: { some: { status: "PENDING_APPROVAL" } } });
    expect(m.cancel).toHaveBeenCalledWith({ userId: "creator", scheduledPostId: "held" }, { fetch: undefined });
    expect(m.updateMany).toHaveBeenCalledWith({ where: { id: "held", status: "CANCELLED", publishTransport: "SWELLO" }, data: { status: "PENDING_APPROVAL" } });
    expect(m.notify).toHaveBeenCalledOnce();
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: "creator", dedupeKey: "swello-approval-deadline:held:1", body: expect.stringContaining("1 credits were returned") }));
    expect(m.notify.mock.calls[0][0].body).toMatch(/ET/);
  });
  it("leaves a post alone before its deadline (and inside the sweep grace)", async () => {
    await cancelHeldBoostedPastDeadline({ now: () => new Date(deadline.getTime() + 30_000) });
    expect(m.cancel).not.toHaveBeenCalled();
  });
  it("never cancels a post approved since the read", async () => {
    m.findFirst.mockResolvedValue(null);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([]);
    expect(m.cancel).not.toHaveBeenCalled();
  });
  it("does not restore or announce a cancellation Swello has not proven", async () => {
    m.cancel.mockResolvedValue({ status: "PENDING", results: [] });
    m.ops.mockResolvedValue([schedule()]);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "held", status: "PENDING" }]);
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.notify).not.toHaveBeenCalled();
  });
  it("announces a group taken off Swello whose refused sibling kept the post from CANCELLED", async () => {
    m.cancel.mockResolvedValue({ status: "PENDING", results: [] });
    m.ops.mockResolvedValue([schedule(), { id: "c1", action: "CANCEL", state: "CANCEL_CONFIRMED", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: null, receiptConfirmedAt: slot, requestBody: { scheduleOperationId: "s1" }, remoteScheduledFor: null }]);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "held", status: "CANCELLED", refundedCredits: 0 }]);
    expect(m.notify).toHaveBeenCalledOnce();
  });
  it("one refusal never blocks the next held post", async () => {
    m.findMany.mockResolvedValue([row("a"), row("b")]);
    m.findFirst.mockImplementation(async ({ where }: any) => ({ id: where.id }));
    m.cancel.mockRejectedValueOnce(new Error("MUTATION_PENDING"));
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "a", status: "ERROR" }, { postId: "b", status: "CANCELLED", refundedCredits: 1 }]);
  });
});
