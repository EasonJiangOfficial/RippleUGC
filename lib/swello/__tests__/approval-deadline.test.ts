import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), log: vi.fn(), notify: vi.fn(), cancel: vi.fn(), ops: vi.fn(), ledger: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  scheduledPost: { findMany: m.findMany, findFirst: m.findFirst, updateMany: m.updateMany },
  swelloOperation: { findMany: m.ops },
  postLog: { create: m.log },
  creditLedgerEntry: { findMany: m.ledger },
} }));
vi.mock("@/lib/notification-service", () => ({ createNotification: m.notify }));
vi.mock("../remote-cancellation", () => ({ cancelSwelloGroupAndRefund: m.cancel }));
const e = vi.hoisted(() => ({ reconcile: vi.fn(), close: vi.fn() }));
vi.mock("../remote-edit", () => ({ reconcileRemoteSwelloEdit: e.reconcile, closeUnsentSwelloEdit: e.close }));
import { APPROVAL_DEADLINE_LEAD_MS, APPROVAL_DEADLINE_RETRY_MS, approvalDeadlineForPost, cancelHeldBoostedPastDeadline, isApprovalTooLate, isParkedSwelloEdit, isPendingSwelloEdit, isSwelloCancelStarted, swelloApprovalDeadline, SWELLO_MAX_JITTER_MS } from "../approval-deadline";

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
  it("moved LATER, outcome unknown (it may never land): the old (earlier) time still decides", () => {
    const to = new Date(slot.getTime() + 5 * H).toISOString();
    for (const state of ["INTENT", "ATTEMPTING", "UNKNOWN"]) expect(swelloApprovalDeadline({ scheduledAt: slot }, [schedule(), edit({ to, state })])).toEqual(new Date(jittered - APPROVAL_DEADLINE_LEAD_MS));
  });
  it("moved LATER and answered by Swello (2xx) while its cached readback still shows the old time: the new time decides (K10)", () => {
    const to = new Date(slot.getTime() + 5 * H).toISOString();
    const deadline = new Date(Date.parse(to) - SWELLO_MAX_JITTER_MS - APPROVAL_DEADLINE_LEAD_MS);
    expect(swelloApprovalDeadline({ scheduledAt: slot }, [schedule(), edit({ to })])).toEqual(deadline);
    expect(isApprovalTooLate({ scheduledAt: slot }, [schedule(), edit({ to })], new Date(jittered - APPROVAL_DEADLINE_LEAD_MS + 61_000))).toBe(false);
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

describe("isSwelloCancelStarted (K15)", () => {
  const cancel = (state: string, scheduleOperationId = "s1") => ({ id: `c-${state}`, action: "CANCEL", state, revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: null, receiptConfirmedAt: null, requestBody: { scheduleOperationId }, remoteScheduledFor: null }) as any;
  it("is true from the first CANCEL row of the live group, whatever its state", () => {
    expect(isSwelloCancelStarted([schedule()])).toBe(false);
    for (const state of ["INTENT", "CANCEL_ATTEMPTING", "CANCEL_UNKNOWN", "CANCEL_CONFIRMED"]) expect(isSwelloCancelStarted([schedule(), cancel(state)])).toBe(true);
  });
  it("ignores an older revision's cancellation", () => {
    const rev2 = schedule({ id: "s2", revision: 2 });
    expect(isSwelloCancelStarted([schedule(), cancel("CANCEL_CONFIRMED"), rev2])).toBe(false);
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
    expect(await approvalDeadlineForPost({ id: "p", status: "PENDING_APPROVAL", premiumRail: true, publishTransport: "SWELLO", scheduledAt: slot }, new Date("2026-10-20T00:00:00Z"))).toEqual({
      approvalDeadline: new Date(slot.getTime() - 20 * 60_000 - APPROVAL_DEADLINE_LEAD_MS).toISOString(), tooLate: false,
    });
  });
});

describe("cancelHeldBoostedPastDeadline (the 2-minute sweep)", () => {
  const row = (id: string, ops = [schedule()]) => ({ id, userId: "creator", scheduledAt: slot, swelloOperations: ops.map(op => ({ createdAt: slot, ...op })), logs: [] as Array<{ createdAt: Date }> });
  const deadline = new Date(slot.getTime() - 20 * 60_000 - APPROVAL_DEADLINE_LEAD_MS);
  const after = () => new Date(deadline.getTime() + 61_000);
  const cancelRow = (state: string, over: Record<string, unknown> = {}) => ({ id: `c-${state}`, action: "CANCEL", state, revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: null, receiptConfirmedAt: slot, requestBody: { scheduleOperationId: "s1" }, remoteScheduledFor: null, createdAt: slot, ...over });
  const takenOff = [schedule(), cancelRow("CANCEL_CONFIRMED")];
  beforeEach(() => {
    vi.clearAllMocks();
    m.findMany.mockResolvedValue([row("held")]);
    m.findFirst.mockResolvedValue({ id: "held" });
    m.cancel.mockResolvedValue({ status: "PENDING", results: [] });
    m.ops.mockResolvedValue(takenOff);
    m.ledger.mockResolvedValue([{ amountCredits: { toNumber: () => 1 } }]);
    m.updateMany.mockResolvedValue({ count: 1 });
    m.log.mockResolvedValue({});
    m.notify.mockResolvedValue({ ok: true });
  });
  it("cancels at Swello held-only, keeps the post held (no status write), and tells the creator once with the live group's refund", async () => {
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "held", status: "CANCELLED", refundedCredits: 1 }]);
    expect(m.findMany.mock.calls[0][0].where).toMatchObject({ status: "PENDING_APPROVAL", premiumRail: true, publishTransport: "SWELLO" });
    expect(m.findMany.mock.calls[0][0].where.OR[0]).toMatchObject({ targets: { some: { status: "PENDING_APPROVAL" } } });
    expect(m.cancel).toHaveBeenCalledWith({ userId: "creator", scheduledPostId: "held", heldOnly: true }, { fetch: undefined });
    // K16: no CANCELLED -> PENDING_APPROVAL re-hold write exists any more.
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.ledger.mock.calls[0][0].where.idempotencyKey.in).toEqual(["swello:remote-cancel:c-CANCEL_CONFIRMED", "swello:pristine-cancel:held"]);
    expect(m.notify).toHaveBeenCalledOnce();
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: "creator", dedupeKey: "swello-approval-deadline:held:1", body: expect.stringContaining("1 credits were returned") }));
    expect(m.notify.mock.calls[0][0].body).toMatch(/ET/);
    // The PostLog (the announced marker) is written after the notice.
    expect(m.log.mock.invocationCallOrder[0]).toBeGreaterThan(m.notify.mock.invocationCallOrder[0]);
  });
  it("leaves a post alone before its deadline (and inside the sweep grace)", async () => {
    await cancelHeldBoostedPastDeadline({ now: () => new Date(deadline.getTime() + 30_000) });
    expect(m.cancel).not.toHaveBeenCalled();
  });
  it("never cancels or announces a post approved since the read (the cancel refuses NOT_HELD under the lock)", async () => {
    m.cancel.mockResolvedValue({ status: "NOT_HELD" });
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([]);
    expect(m.notify).not.toHaveBeenCalled();
  });
  it("does not announce a cancellation Swello has not proven", async () => {
    m.ops.mockResolvedValue([schedule()]);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "held", status: "PENDING" }]);
    expect(m.notify).not.toHaveBeenCalled();
  });
  it("never announces a post someone else decided meanwhile (a creator Cancel, a denial)", async () => {
    m.findFirst.mockResolvedValue(null);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([]);
    expect(m.notify).not.toHaveBeenCalled();
    expect(m.log).not.toHaveBeenCalled();
  });
  it("finds a held post whose unconfirmed Change Time may have moved it earlier, and one taken off but not announced", async () => {
    await cancelHeldBoostedPastDeadline({ now: after });
    const where = m.findMany.mock.calls[0][0].where;
    expect(where.OR[0].OR).toEqual([
      { scheduledAt: { lte: expect.any(Date) } },
      { swelloOperations: { some: { action: "PATCH", OR: [{ state: { in: ["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING"] } }, { state: "REFUSED", refusalCode: { in: ["RATE_LIMITED", "TEMPORARILY_UNAVAILABLE"] }, leaseExpiresAt: { not: null } }] } } },
    ]);
    expect(where.OR[1]).toEqual({ targets: { none: { status: "PENDING_APPROVAL" } }, swelloOperations: { some: { action: "CANCEL", state: "CANCEL_CONFIRMED", updatedAt: { gte: expect.any(Date) } } } });
  });
  it("K16: announces a take-off a failed notice left unannounced, once; never one already announced", async () => {
    m.findMany.mockResolvedValue([row("off", takenOff)]);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "off", status: "CANCELLED", refundedCredits: 1 }]);
    expect(m.cancel).not.toHaveBeenCalled();
    expect(m.notify).toHaveBeenCalledOnce();
    vi.clearAllMocks();
    m.findMany.mockResolvedValue([{ ...row("off", takenOff), logs: [{ createdAt: new Date(slot.getTime() + 1) }] }]);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([]);
    expect(m.notify).not.toHaveBeenCalled();
  });
  it("K16: a notice that was not recorded is an error, retried later (the PostLog marker is not written)", async () => {
    m.notify.mockResolvedValue({ ok: false, error: "db" });
    m.findMany.mockResolvedValue([row("silent")]);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "silent", status: "ERROR" }]);
    expect(m.log).not.toHaveBeenCalled();
  });
  it("reads an in-flight Change Time (outcome unknown) back before cancelling; confirmed later, the post is left alone", async () => {
    const later = new Date(slot.getTime() + 6 * 3_600_000);
    const pending = { id: "e1", action: "PATCH", state: "UNKNOWN", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: null, receiptConfirmedAt: null, refusalCode: null, leaseExpiresAt: null, remoteScheduledFor: null, requestBody: { scheduleOperationId: "s1", patch: { scheduled_for: later.toISOString() } } };
    m.findMany.mockResolvedValue([row("held", [schedule(), pending])]);
    m.ops.mockResolvedValue([schedule(), { ...pending, state: "RECEIPT_CONFIRMED", receiptConfirmedAt: slot, remoteScheduledFor: later }]);
    e.reconcile.mockResolvedValue({ status: "RECEIPT_CONFIRMED" });
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([]);
    expect(e.reconcile).toHaveBeenCalledWith({ userId: "creator", scheduledPostId: "held" }, "e1", { fetch: undefined });
    expect(m.cancel).not.toHaveBeenCalled();
  });
  it("K10: a Change Time Swello answered (RECEIPT_PENDING) to a later time is not cancelled at the old deadline, and needs no readback", async () => {
    const later = new Date(slot.getTime() + 6 * 3_600_000);
    const answered = { id: "e1", action: "PATCH", state: "RECEIPT_PENDING", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: null, receiptConfirmedAt: null, refusalCode: null, leaseExpiresAt: null, remoteScheduledFor: null, requestBody: { scheduleOperationId: "s1", patch: { scheduled_for: later.toISOString() } } };
    m.findMany.mockResolvedValue([row("held", [schedule(), answered])]);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([]);
    expect(e.reconcile).not.toHaveBeenCalled();
    expect(m.cancel).not.toHaveBeenCalled();
  });
  it("closes a Change Time journalled but never sent (death between journal and claim), then cancels on time", async () => {
    const stranded = { id: "e1", action: "PATCH", state: "INTENT", revision: 1, accountMappingId: "m1", remoteContentId: 9, remotePostId: "p9", receiptObservedAt: null, receiptConfirmedAt: null, refusalCode: null, leaseExpiresAt: null, remoteScheduledFor: null, requestBody: { scheduleOperationId: "s1", patch: { caption: "new" } } };
    m.findMany.mockResolvedValue([row("held", [schedule(), stranded])]);
    m.ops.mockResolvedValueOnce([schedule(), { ...stranded, state: "REFUSED", refusalCode: "NOT_SENT" }]).mockResolvedValue([...takenOff, { ...stranded, state: "REFUSED", refusalCode: "NOT_SENT" }]);
    e.close.mockResolvedValue(true);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "held", status: "CANCELLED", refundedCredits: 1 }]);
    expect(e.close).toHaveBeenCalledWith({ userId: "creator", scheduledPostId: "held" }, "e1", new Date(after().getTime() - 60_000));
    expect(e.reconcile).not.toHaveBeenCalled();
    expect(m.cancel).toHaveBeenCalledOnce();
  });
  it("counts a sibling the take-off retired unsent, never a refused sibling's share (returned and told at its refusal)", async () => {
    m.ops.mockResolvedValue([schedule(), cancelRow("CANCEL_CONFIRMED"), schedule({ id: "s2", accountMappingId: "m2", state: "REFUSED", refusalCode: "CANCELLED_BEFORE_SEND", remoteContentId: null, remotePostId: null }), schedule({ id: "s3", accountMappingId: "m3", state: "REFUSED", refusalCode: "VIDEO_UNREACHABLE", remoteContentId: null, remotePostId: null })]);
    await cancelHeldBoostedPastDeadline({ now: after });
    expect(m.ledger.mock.calls[0][0].where.idempotencyKey.in).toEqual(["swello:remote-cancel:c-CANCEL_CONFIRMED", "swello:share:s2", "swello:pristine-cancel:held"]);
  });
  it("announces a pristine group (never sent) taken off at once, with no CANCEL rows", async () => {
    m.cancel.mockResolvedValue({ status: "CANCELLED", refundedCredits: 1 });
    m.ops.mockResolvedValue([schedule({ state: "INTENT", remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptConfirmedAt: null, receiptObservedAt: null })]);
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "held", status: "CANCELLED", refundedCredits: 1 }]);
    expect(m.notify).toHaveBeenCalledOnce();
  });
  it("one refusal never blocks the next held post", async () => {
    m.findMany.mockResolvedValue([row("a"), row("b")]);
    m.cancel.mockRejectedValueOnce(new Error("MUTATION_PENDING"));
    expect(await cancelHeldBoostedPastDeadline({ now: after })).toEqual([{ postId: "a", status: "ERROR" }, { postId: "b", status: "CANCELLED", refundedCredits: 1 }]);
  });
  it("K1: a refusing row backs off; a stuck one (every live DELETE locked, waiting out its Retry-After, refused outright or already posted) is skipped; neither takes a batch slot from the next post", async () => {
    const stuck = (state: string, over: Record<string, unknown> = {}, name = state) => row(`stuck-${name}`, [schedule(), cancelRow(state, { receiptConfirmedAt: null, ...over })]);
    m.findMany.mockResolvedValue([
      stuck("CANCEL_LOCKED"),
      stuck("CANCEL_UNKNOWN", { leaseExpiresAt: new Date(after().getTime() + 30 * 60_000) }, "waiting"),
      stuck("CANCEL_UNKNOWN", { refusalCode: "REFUSED:UNAUTHORIZED", leaseExpiresAt: null }, "refused"),
      stuck("CANCEL_UNCHANGED"), row("refusing"), row("next"),
    ]);
    m.cancel.mockImplementation(async ({ scheduledPostId }: { scheduledPostId: string }) => { if (scheduledPostId === "refusing") throw new Error("INVALID_GROUP"); return { status: "PENDING", results: [] }; });
    expect(await cancelHeldBoostedPastDeadline({ now: after, limit: 1 })).toEqual([{ postId: "refusing", status: "ERROR" }]);
    expect(await cancelHeldBoostedPastDeadline({ now: after, limit: 1 })).toEqual([{ postId: "next", status: "CANCELLED", refundedCredits: 1 }]);
    expect(m.cancel.mock.calls.map(([input]) => input.scheduledPostId)).toEqual(["refusing", "next"]);
    // After the backoff the refusing row is tried again.
    m.cancel.mockClear();
    await cancelHeldBoostedPastDeadline({ now: () => new Date(after().getTime() + APPROVAL_DEADLINE_RETRY_MS + 1), limit: 1 });
    expect(m.cancel.mock.calls.map(([input]) => input.scheduledPostId)).toEqual(["refusing"]);
  });
  it("K2: a DELETE with no clear answer is not stuck: once its lease or Retry-After ran out the sweep calls the cancel again, which re-sends it", async () => {
    const lost = (name: string, over: Record<string, unknown>) => row(name, [schedule(), cancelRow("CANCEL_UNKNOWN", { receiptConfirmedAt: null, ...over })]);
    m.findMany.mockResolvedValue([lost("no-lease", { leaseExpiresAt: null }), lost("lease-over", { leaseExpiresAt: new Date(after().getTime() - 1) }), lost("crashed", { state: "CANCEL_ATTEMPTING", leaseExpiresAt: new Date(after().getTime() - 1) })]);
    m.cancel.mockResolvedValue({ status: "PENDING", results: [] });
    await cancelHeldBoostedPastDeadline({ now: after });
    expect(m.cancel.mock.calls.map(([input]) => input.scheduledPostId)).toEqual(["no-lease", "lease-over", "crashed"]);
  });
});
