import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), log: vi.fn(), notify: vi.fn(), cancel: vi.fn(), ops: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  scheduledPost: { findMany: m.findMany, findFirst: m.findFirst, updateMany: m.updateMany },
  swelloOperation: { findMany: m.ops },
  postLog: { create: m.log },
} }));
vi.mock("@/lib/notification-service", () => ({ createNotification: m.notify }));
vi.mock("../remote-cancellation", () => ({ cancelSwelloGroupAndRefund: m.cancel }));
const e = vi.hoisted(() => ({ reconcile: vi.fn(), close: vi.fn() }));
vi.mock("../remote-edit", () => ({ reconcileRemoteSwelloEdit: e.reconcile, closeUnsentSwelloEdit: e.close }));
import { APPROVAL_DEADLINE_LEAD_MS, approvalDeadlineForPost, cancelHeldBoostedPastDeadline, isApprovalTooLate, isParkedSwelloEdit, isPendingSwelloEdit, swelloApprovalDeadline, SWELLO_MAX_JITTER_MS } from "../approval-deadline";

const slot = new Date("2026-10-20T18:00:00Z");
const schedule = (over: Record<string, unknown> = {}) => ({ id: "s1", action: "SCHEDULE", state: "RECEIPT_CONFIRMED", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: slot, receiptConfirmedAt: slot, requestBody: { scheduled_for: slot.toISOString() }, remoteScheduledFor: new Date(slot.getTime() - 20 * 60_000), ...over }) as any;

describe("swelloApprovalDeadline", () => {
  it("is the EARLIEST jittered Swello time minus 3h", () => {
    const ops = [schedule(), schedule({ id: "s2", accountMappingId: "m2", remoteContentId: 10, remotePostId: "p10", remoteScheduledFor: new Date(slot.getTime() - 50 * 60_000) })];
    expect(swelloApprovalDeadline({ scheduledAt: slot }, ops)).toEqual(new Date(slot.getTime() - 50 * 60_000 - APPROVAL_DEADLINE_LEAD_MS));
    expect(APPROVAL_DEADLINE_LEAD_MS).toBe(3 * 60 * 60_000);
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

// Owner, 2026-10-17: "if permission is not giving until 3 hours before posting
// time then u can cancel swello". Literal clock times, so a lead other than
// exactly 3h fails here even if every other test moves with the constant.
describe("the 3-hour cutoff, on an injected clock", () => {
  const post = { scheduledAt: new Date("2026-10-20T18:00:00Z") };
  const ops = [schedule({ remoteScheduledFor: new Date("2026-10-20T17:25:00Z") }), schedule({ id: "s2", accountMappingId: "m2", remoteContentId: 10, remotePostId: "p10", remoteScheduledFor: new Date("2026-10-20T18:40:00Z") })];
  it("is exactly 3h before the earliest per-platform posting time", () => {
    expect(swelloApprovalDeadline(post, ops)).toEqual(new Date("2026-10-20T14:25:00Z"));
    expect(isApprovalTooLate(post, ops, new Date("2026-10-20T14:24:59.999Z"))).toBe(false);
    expect(isApprovalTooLate(post, ops, new Date("2026-10-20T14:25:00Z"))).toBe(true);
    // An hour still left before Swello's 2h lock.
    expect(Date.parse("2026-10-20T17:25:00Z") - 2 * 3_600_000 - Date.parse("2026-10-20T14:25:00Z")).toBe(3_600_000);
  });
  it("while Swello's time is unknown: the requested time minus the full jitter minus 3h", () => {
    expect(swelloApprovalDeadline(post, [])).toEqual(new Date("2026-10-20T14:00:00Z"));
    // Saved at the 3h minimum lead: the cutoff already passed at save.
    expect(isApprovalTooLate(post, [], new Date("2026-10-20T15:00:00Z"))).toBe(true);
  });
  it("edit-aware: an unconfirmed move earlier decides; a confirmed move later re-dates it", () => {
    const pending = { id: "e1", action: "PATCH", state: "RECEIPT_PENDING", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: null, receiptConfirmedAt: null, refusalCode: null, leaseExpiresAt: null, remoteScheduledFor: null, requestBody: { scheduleOperationId: "s1", patch: { scheduled_for: "2026-10-20T16:00:00Z" } } } as any;
    expect(swelloApprovalDeadline(post, [...ops, pending])).toEqual(new Date("2026-10-20T12:00:00Z"));
    const confirmedLater = { ...pending, state: "RECEIPT_CONFIRMED", receiptConfirmedAt: post.scheduledAt, remoteScheduledFor: new Date("2026-10-20T22:10:00Z"), requestBody: { scheduleOperationId: "s1", patch: { scheduled_for: "2026-10-20T22:00:00Z" } } };
    expect(swelloApprovalDeadline(post, [ops[0], confirmedLater])).toEqual(new Date("2026-10-20T19:10:00Z"));
  });
});

// Owner, 2026-10-16: "when I changed the time from 10pm to 8pm it showed
// that message". A held post's Change Time moves its deadline.
describe("the deadline follows a Change Time", () => {
  const H = 3_600_000;
  const edit = (over: Record<string, unknown>) => ({ id: "e1", action: "PATCH", state: "RECEIPT_PENDING", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: null, receiptConfirmedAt: null, refusalCode: null, leaseExpiresAt: null, remoteScheduledFor: null, ...over, requestBody: { scheduleOperationId: "s1", patch: { scheduled_for: over.to } } }) as any;
  const jittered = slot.getTime() - 20 * 60_000;
  it("moved EARLIER and still unconfirmed: the new requested time minus the full jitter decides", () => {
    const to = new Date(slot.getTime() - 5 * H).toISOString();
    expect(swelloApprovalDeadline({ scheduledAt: slot }, [schedule(), edit({ to })])).toEqual(new Date(Date.parse(to) - SWELLO_MAX_JITTER_MS - APPROVAL_DEADLINE_LEAD_MS));
  });
  it("moved LATER and still unconfirmed: the old (earlier) time still decides", () => {
    const to = new Date(slot.getTime() + 5 * H).toISOString();
    expect(swelloApprovalDeadline({ scheduledAt: slot }, [schedule(), edit({ to })])).toEqual(new Date(jittered - APPROVAL_DEADLINE_LEAD_MS));
  });
  it("moved LATER and confirmed: Swello's new jittered time decides, so the old deadline no longer cancels it", () => {
    const to = new Date(slot.getTime() + 5 * H).toISOString();
    const confirmed = edit({ to, state: "RECEIPT_CONFIRMED", receiptConfirmedAt: slot, remoteScheduledFor: new Date(Date.parse(to) - 10 * 60_000) });
    const deadline = swelloApprovalDeadline({ scheduledAt: slot }, [schedule(), confirmed])!;
    expect(deadline).toEqual(new Date(Date.parse(to) - 10 * 60_000 - APPROVAL_DEADLINE_LEAD_MS));
    expect(isApprovalTooLate({ scheduledAt: slot }, [schedule(), confirmed], new Date(jittered - APPROVAL_DEADLINE_LEAD_MS + 60_000))).toBe(false);
  });
  it("a parked 429/503 edit counts as unconfirmed; a refused (locked) one or an older edit under a newer confirmed one does not", () => {
    const to = new Date(slot.getTime() - 5 * H).toISOString();
    const early = new Date(Date.parse(to) - SWELLO_MAX_JITTER_MS - APPROVAL_DEADLINE_LEAD_MS);
    const parked = edit({ to, state: "REFUSED", refusalCode: "RATE_LIMITED", leaseExpiresAt: slot });
    expect(isParkedSwelloEdit(parked)).toBe(true);
    expect(swelloApprovalDeadline({ scheduledAt: slot }, [schedule(), parked])).toEqual(early);
    // Settled (lease cleared), or refused for good: Swello keeps the old time.
    expect(swelloApprovalDeadline({ scheduledAt: slot }, [schedule(), { ...parked, leaseExpiresAt: null }])).toEqual(new Date(jittered - APPROVAL_DEADLINE_LEAD_MS));
    expect(swelloApprovalDeadline({ scheduledAt: slot }, [schedule(), edit({ to, state: "REFUSED", refusalCode: "LOCKED" })])).toEqual(new Date(jittered - APPROVAL_DEADLINE_LEAD_MS));
    const newer = { ...edit({ to: slot.toISOString(), state: "RECEIPT_CONFIRMED", receiptConfirmedAt: slot, remoteScheduledFor: slot }), id: "e2", revision: 2 };
    expect(swelloApprovalDeadline({ scheduledAt: slot }, [schedule(), parked, newer])).toEqual(new Date(slot.getTime() - APPROVAL_DEADLINE_LEAD_MS));
    for (const state of ["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING"]) expect(isPendingSwelloEdit({ action: "PATCH", state })).toBe(true);
    for (const state of ["RECEIPT_CONFIRMED", "REFUSED"]) expect(isPendingSwelloEdit({ action: "PATCH", state })).toBe(false);
  });
});

describe("approvalDeadlineForPost (GET)", () => {
  it("tooLate reads like the approve doors: true from the deadline on, before the sweep cancels", async () => {
    m.ops.mockResolvedValue([schedule()]);
    const held = { id: "p", status: "PENDING_APPROVAL", premiumRail: true, publishTransport: "SWELLO", scheduledAt: slot };
    const deadline = new Date(slot.getTime() - 20 * 60_000 - APPROVAL_DEADLINE_LEAD_MS);
    expect(await approvalDeadlineForPost(held, new Date(deadline.getTime() - 60_000))).toEqual({ approvalDeadline: deadline.toISOString(), tooLate: false });
    expect(await approvalDeadlineForPost(held, new Date(deadline.getTime() + 60_000))).toEqual({ approvalDeadline: deadline.toISOString(), tooLate: true });
  });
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
  it("finds a held post whose unconfirmed Change Time may have moved it earlier (its scheduledAt is still the old one)", async () => {
    await cancelHeldBoostedPastDeadline({ now: after });
    expect(m.findMany.mock.calls[0][0].where.OR).toEqual([
      { scheduledAt: { lte: expect.any(Date) } },
      { swelloOperations: { some: { action: "PATCH", OR: [{ state: { in: ["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING"] } }, { state: "REFUSED", refusalCode: { in: ["RATE_LIMITED", "TEMPORARILY_UNAVAILABLE"] }, leaseExpiresAt: { not: null } }] } } },
    ]);
  });
  it("reads an in-flight Change Time back before cancelling; confirmed later, the post is left alone", async () => {
    const later = new Date(slot.getTime() + 6 * 3_600_000);
    const pending = { id: "e1", action: "PATCH", state: "RECEIPT_PENDING", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: null, receiptConfirmedAt: null, refusalCode: null, leaseExpiresAt: null, remoteScheduledFor: null, requestBody: { scheduleOperationId: "s1", patch: { scheduled_for: later.toISOString() } } };
    m.findMany.mockResolvedValue([row("held", [schedule(), pending])]);
    m.ops.mockResolvedValue([schedule(), { ...pending, state: "RECEIPT_CONFIRMED", receiptConfirmedAt: slot, remoteScheduledFor: later }]);
    e.reconcile.mockResolvedValue({ status: "RECEIPT_CONFIRMED" });
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([]);
    expect(e.reconcile).toHaveBeenCalledWith({ userId: "creator", scheduledPostId: "held" }, "e1", { fetch: undefined });
    expect(m.cancel).not.toHaveBeenCalled();
  });
  it("closes a Change Time journalled but never sent (death between journal and claim), then cancels on time", async () => {
    const stranded = { id: "e1", action: "PATCH", state: "INTENT", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: null, receiptConfirmedAt: null, refusalCode: null, leaseExpiresAt: null, remoteScheduledFor: null, requestBody: { scheduleOperationId: "s1", patch: { caption: "new" } } };
    m.findMany.mockResolvedValue([row("held", [schedule(), stranded])]);
    m.ops.mockResolvedValue([schedule(), { ...stranded, state: "REFUSED", refusalCode: "NOT_SENT" }]);
    e.close.mockResolvedValue(true);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "held", status: "CANCELLED", refundedCredits: 1 }]);
    expect(e.close).toHaveBeenCalledWith({ userId: "creator", scheduledPostId: "held" }, "e1", new Date(after().getTime() - 60_000));
    expect(e.reconcile).not.toHaveBeenCalled();
    expect(m.cancel).toHaveBeenCalledOnce();
  });
  it("one refusal never blocks the next held post", async () => {
    m.findMany.mockResolvedValue([row("a"), row("b")]);
    m.findFirst.mockImplementation(async ({ where }: any) => ({ id: where.id }));
    m.cancel.mockRejectedValueOnce(new Error("MUTATION_PENDING"));
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "a", status: "ERROR" }, { postId: "b", status: "CANCELLED", refundedCredits: 1 }]);
  });
});
