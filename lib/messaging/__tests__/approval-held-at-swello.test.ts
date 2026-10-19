/**
 * Spec §2.2/§2.4/§2.5 (owner, 2026-10-16): "Even without approval, it should
 * still schedule it with Swello, and then, obviously, if it's not approved,
 * don't post it. That should be the gate."
 *
 * A held Boosted post is ALREADY at Swello when someone approves it. Every
 * approval door goes through handleApprovalDecision, which used to refuse any
 * row whose transport was not null ("This post cannot be changed through this
 * approval action.").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19): covered unless a case says not.
const coverage = vi.hoisted(() => ({ load: vi.fn(async () => ({ boosted: true, covered: true, reason: null as null | "PLAN" | "UNPAID" })) }));
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: coverage.load, loadBoostedCoverageForUser: async () => null }));

const store = vi.hoisted(() => ({ post: null as any, targets: [] as any[], ops: [] as any[], logs: [] as any[] }));
const m = vi.hoisted(() => ({ submit: vi.fn(), cancelGroup: vi.fn(), event: vi.fn(), email: vi.fn(), feedback: vi.fn(), queueAdd: vi.fn(), select: vi.fn() }));

vi.mock("@/lib/prisma", () => {
  const match = (row: any, where: any): boolean => Object.entries(where ?? {}).every(([k, v]: [string, any]) => {
    if (k === "plannedEditRequests" || k === "batchEditRequest" || k === "scheduledPost") return true;
    if (v && typeof v === "object" && !(v instanceof Date) && "in" in v) return v.in.includes(row[k]);
    if (v instanceof Date) return row[k] instanceof Date && row[k].getTime() === v.getTime();
    return row[k] === v;
  });
  const prisma: any = {
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: any) => fn(prisma)),
    scheduledPost: {
      findUnique: vi.fn(async () => (store.post ? { ...store.post } : null)),
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (!store.post || !match(store.post, where)) return { count: 0 };
        Object.assign(store.post, data, { updatedAt: new Date(store.post.updatedAt.getTime() + 1) });
        return { count: 1 };
      }),
    },
    postTarget: { updateMany: vi.fn(async ({ where, data }: any) => { let count = 0; for (const t of store.targets) if (match(t, where)) { Object.assign(t, data); count++; } return { count }; }) },
    swelloOperation: { findMany: vi.fn(async () => store.ops), count: vi.fn(async () => store.ops.length) },
    postLog: { create: vi.fn(async ({ data }: any) => { store.logs.push(data); return data; }) },
    approvalRecord: { findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })), findFirst: vi.fn(async () => null) },
    user: { findUnique: vi.fn(async () => null) },
  };
  return { prisma };
});
vi.mock("@/lib/swello/ready-post", () => ({ submitReadySwelloPost: m.submit }));
vi.mock("@/lib/swello/transport-selection", () => ({ selectSwelloTransportInTx: m.select }));
vi.mock("@/lib/swello/remote-cancellation", async (orig) => ({ ...(await orig<typeof import("@/lib/swello/remote-cancellation")>()), cancelSwelloGroupAndRefund: m.cancelGroup }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: m.event }));
vi.mock("@/lib/email/approval-decision", () => ({ sendApprovalDecisionEmail: m.email }));
vi.mock("../feedback", () => ({ postSharedRejectionFeedback: m.feedback }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: m.queueAdd } }));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

import { handleApprovalDecision } from "@/lib/messaging";
import { SwelloCancellationRefusal } from "@/lib/swello/remote-cancellation";
import { APPROVAL_DEADLINE_LEAD_MS } from "@/lib/swello/approval-deadline";

const at = (ms: number) => new Date(Date.now() + ms);
const H = 3_600_000;
function seed(over: Record<string, unknown> = {}, swelloAt = at(6 * H)) {
  store.post = {
    id: "held", userId: "creator", campaignId: "camp", status: "PENDING_APPROVAL", publishTransport: "SWELLO", premiumRail: true,
    scheduledAt: at(6 * H), videoId: "vid", creativePhase: "READY", editedVideoId: null, editClaimDueAt: null, editDeliveryDueAt: null,
    plannedEditRequests: [], batchEditRequest: null, user: null, rejectionReason: null, reviewDecidedVideoId: null, updatedAt: new Date(1_000),
    ...over,
  };
  store.targets = [{ id: "t1", scheduledPostId: "held", status: "PENDING_APPROVAL", providerPostId: null, publishedAt: null }];
  store.ops = [{ id: "s1", action: "SCHEDULE", state: "RECEIPT_CONFIRMED", revision: 1, accountMappingId: "m1", remoteContentId: 7, remotePostId: "p7", receiptObservedAt: new Date(), receiptConfirmedAt: new Date(), requestBody: { scheduled_for: swelloAt.toISOString() }, remoteScheduledFor: swelloAt }];
  store.logs = [];
}
beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.POSTING_PAUSED;
  m.submit.mockResolvedValue({ status: "RECEIPT_PENDING", groupId: "g", operations: [] });
  m.cancelGroup.mockResolvedValue({ status: "CANCELLED", refundedCredits: 1 });
  coverage.load.mockResolvedValue({ boosted: true, covered: true, reason: null });
  seed();
});

// ⛳ OWNER 2026-10-19: "u cant post more vids unless u switch it back to normal
// campaign". Decided on the owner's behalf: a held post Swello ALREADY holds was
// authorized and paid before the plan changed, so approving it releases it. A
// held post NOT yet with Swello would be a new Boosted send, so it is refused.
describe("APPROVE on a boosted UGC deal the plan no longer covers", () => {
  it("releases a held post the posting partner already holds", async () => {
    coverage.load.mockResolvedValue({ boosted: true, covered: false, reason: "PLAN" });
    expect(await handleApprovalDecision("held", null, "APPROVED", "creator", "Creator")).toEqual({ success: true, swello: "AT_SWELLO" });
    expect(store.post.status).toBe("SCHEDULED");
  });

  it("refuses a held post not yet with the posting partner, with the unpaid reason's own sentence", async () => {
    coverage.load.mockResolvedValue({ boosted: true, covered: false, reason: "UNPAID" });
    seed({ publishTransport: "SWELLO_PENDING" });
    const res = await handleApprovalDecision("held", null, "APPROVED", "creator", "Creator");
    expect(res).toMatchObject({ success: false });
    expect((res as { error: string }).error).toMatch(/monthly charge of 30 credits/);
    expect(store.post.status).toBe("PENDING_APPROVAL");
  });
});

describe("APPROVE a held Boosted post that is at Swello", () => {
  it("flips the row and its targets to SCHEDULED, keeps the time, and sends NOTHING new", async () => {
    const before = store.post.scheduledAt;
    expect(await handleApprovalDecision("held", null, "APPROVED", "creator", "Creator")).toEqual({ success: true, swello: "AT_SWELLO" });
    expect(store.post).toMatchObject({ status: "SCHEDULED", publishTransport: "SWELLO", reviewDecidedVideoId: "vid" });
    expect(store.post.publishJobId).toBeUndefined();
    expect(store.post.scheduledAt).toBe(before);
    expect(store.targets[0].status).toBe("SCHEDULED");
    expect(m.submit).not.toHaveBeenCalled();
    expect(m.select).not.toHaveBeenCalled();
    expect(m.queueAdd).not.toHaveBeenCalled();
    expect(m.event).toHaveBeenCalledWith("held", { status: "SCHEDULED" });
    expect(m.email).toHaveBeenCalledOnce();
  });
  it("approves through the public review link the same way (no 30-minute re-time)", async () => {
    const before = store.post.scheduledAt;
    expect(await handleApprovalDecision("held", null, "APPROVED", "PUBLIC_LINK", "Reviewer", undefined, { viaPublicLink: true })).toMatchObject({ success: true, swello: "AT_SWELLO" });
    expect(store.post.scheduledAt).toBe(before);
  });
  it("refuses after the deadline with BOOSTED_APPROVAL_TOO_LATE and the spec's sentence; the post stays held", async () => {
    // Swello's jittered time is 2h10m out: the 3h deadline already passed.
    seed({}, at(2 * H + 10 * 60_000));
    const res = await handleApprovalDecision("held", null, "APPROVED", "creator", "Creator");
    expect(res).toEqual({ success: false, error: "Approval came after the deadline, so this post was taken off the schedule. Pick a new time.", code: "BOOSTED_APPROVAL_TOO_LATE" });
    expect(store.post.status).toBe("PENDING_APPROVAL");
    expect(store.targets[0].status).toBe("PENDING_APPROVAL");
    expect(m.email).not.toHaveBeenCalled();
  });
  it("approves just before the deadline", async () => {
    seed({}, at(APPROVAL_DEADLINE_LEAD_MS + 60_000));
    expect((await handleApprovalDecision("held", null, "APPROVED", "creator", "Creator")).success).toBe(true);
  });
  it("refuses once the deadline sweep took it off the schedule (nothing left at Swello)", async () => {
    store.ops.push({ id: "c1", action: "CANCEL", state: "CANCEL_CONFIRMED", revision: 1, accountMappingId: "m1", remoteContentId: 7, remotePostId: "p7", receiptObservedAt: null, receiptConfirmedAt: new Date(), requestBody: { scheduleOperationId: "s1" }, remoteScheduledFor: null });
    store.targets[0].status = "CANCELLED";
    expect(await handleApprovalDecision("held", null, "APPROVED", "creator", "Creator")).toMatchObject({ success: false, code: "BOOSTED_APPROVAL_TOO_LATE" });
  });
  it("a selected post not at Swello yet keeps the 3-hour rule (B1), then is submitted now", async () => {
    seed({ publishTransport: "SWELLO_PENDING", scheduledAt: at(H) });
    store.ops = [];
    expect(await handleApprovalDecision("held", null, "APPROVED", "creator", "Creator")).toMatchObject({ success: false, code: "BOOSTED_MIN_LEAD_TIME" });
    expect(store.post.status).toBe("PENDING_APPROVAL");
    seed({ publishTransport: "SWELLO_PENDING" });
    store.ops = [];
    expect(await handleApprovalDecision("held", null, "APPROVED", "creator", "Creator")).toEqual({ success: true, swello: "RECEIPT_PENDING" });
    expect(store.post.status).toBe("SCHEDULED");
    expect(m.submit).toHaveBeenCalledWith({ userId: "creator", scheduledPostId: "held" });
  });
  it("finding (3): a send that asked for confirmation says the creator must confirm in Ripple, never 'waiting for them'", async () => {
    const approveWith = async (results: Array<Record<string, unknown>>) => {
      seed({ publishTransport: "SWELLO_PENDING" });
      store.ops = [];
      m.submit.mockResolvedValueOnce({ status: "PENDING_CONFIRMATION", groupId: "g", operations: results.map((result, i) => ({ operationId: `op${i}`, result })) });
      return handleApprovalDecision("held", null, "APPROVED", "creator", "Creator");
    };
    const asked = { status: "CONFIRMATION_REQUIRED" };
    const blocked = { status: "SKIPPED", reason: "NOT_AUTHORIZED", detail: "INVALID_AUTHORIZATION" };
    // The siblings were never sent: nothing posts until the creator confirms.
    const none = await approveWith([asked, blocked, blocked]);
    expect(none).toMatchObject({ success: true, swello: "PENDING_CONFIRMATION" });
    expect(none.scheduleWarning).toBe("Approved. The posting partner asked you to confirm this post first. Open the post in Ripple to review it and confirm, or pick a new time. Nothing posts until you confirm.");
    // An account already accepted will post on its own: never claim nothing posts.
    const some = await approveWith([{ status: "RECEIPT_PENDING" }, asked, blocked]);
    expect(some.scheduleWarning).toContain("Open the post in Ripple to review it and confirm");
    expect(some.scheduleWarning).toContain("The accounts waiting on your confirmation do not post until you confirm.");
    expect(some.scheduleWarning).not.toContain("Nothing posts");
    for (const res of [none, some]) expect(res.scheduleWarning).not.toMatch(/waiting for them|swello/i);
    // No confirmation asked (a timed-out send): the old sentence is still true.
    expect((await approveWith([{ status: "RECEIPT_PENDING" }, { status: "UNKNOWN" }])).scheduleWarning).toBe("Approved and sent to the posting partner. Waiting for them to confirm.");
  });
  it("a cut swapped since the read is never approved", async () => {
    const original = store.post;
    vi.mocked((await import("@/lib/prisma")).prisma.scheduledPost.findUnique).mockResolvedValueOnce({ ...original, videoId: "old-cut" } as never);
    expect((await handleApprovalDecision("held", null, "APPROVED", "creator", "Creator")).success).toBe(false);
    expect(store.post.status).toBe("PENDING_APPROVAL");
  });
});

describe("DENY a held Boosted post that is at Swello (spec §2.5)", () => {
  it("cancels at Swello first, refunds, then records the denial", async () => {
    m.cancelGroup.mockImplementation(async () => {
      // The cancellation needs the held status; the denial lands after it.
      expect(store.post.status).toBe("PENDING_APPROVAL");
      store.post.status = "CANCELLED"; store.targets[0].status = "CANCELLED";
      return { status: "CANCELLED", refundedCredits: 1 };
    });
    expect(await handleApprovalDecision("held", null, "REJECTED", "brand", "Acme", undefined, { reason: "Off brief" })).toEqual({ success: true, swello: "CANCELLED" });
    expect(m.cancelGroup).toHaveBeenCalledWith({ userId: "creator", scheduledPostId: "held" });
    expect(store.post).toMatchObject({ status: "REJECTED", rejectionReason: "Off brief", reviewDecidedVideoId: "vid" });
    expect(store.targets[0].status).toBe("REJECTED");
    expect(store.logs.at(-1).message).toMatch(/1 credits were returned/);
    expect(m.event).toHaveBeenCalledWith("held", { status: "REJECTED" });
  });
  it("a never-sent selected post is denied locally and hands back its marker, so it can be resubmitted", async () => {
    seed({ publishTransport: "SWELLO_PENDING" });
    store.ops = [];
    expect(await handleApprovalDecision("held", null, "REJECTED", "brand", "Acme", undefined, { reason: "Off brief" })).toEqual({ success: true, swello: "NOT_SENT" });
    expect(store.post).toMatchObject({ status: "REJECTED", publishTransport: null, rejectionReason: "Off brief", reviewDecidedVideoId: "vid" });
    expect(store.targets[0].status).toBe("REJECTED");
    expect(m.cancelGroup).not.toHaveBeenCalled();
  });
  it("a selected post that reached Swello meanwhile is cancelled there", async () => {
    seed({ publishTransport: "SWELLO_PENDING" });
    const { prisma } = await import("@/lib/prisma");
    vi.mocked(prisma.swelloOperation.count).mockImplementationOnce((async () => { store.post.publishTransport = "SWELLO"; return 1; }) as never);
    expect(await handleApprovalDecision("held", null, "REJECTED", "brand", "Acme")).toMatchObject({ success: true, swello: "CANCELLED" });
    expect(m.cancelGroup).toHaveBeenCalledOnce();
  });
  it("a refused cancellation denies nothing and gives the ticket back, in plain words", async () => {
    m.cancelGroup.mockRejectedValue(new SwelloCancellationRefusal("MUTATION_PENDING"));
    const res = await handleApprovalDecision("held", null, "REJECTED", "brand", "Acme", undefined, { reason: "x" });
    expect(res).toMatchObject({ success: false, code: "MUTATION_PENDING" });
    expect(res.error).not.toMatch(/[A-Z]{3,}_[A-Z]+/);
    expect(store.post).toMatchObject({ status: "PENDING_APPROVAL", rejectionReason: null });
  });
  it("exactly one of two concurrent denials runs the cancel", async () => {
    const stale = { ...store.post };
    vi.mocked((await import("@/lib/prisma")).prisma.scheduledPost.findUnique).mockImplementation((async () => ({ ...stale })) as never);
    const [a, b] = await Promise.all([
      handleApprovalDecision("held", null, "REJECTED", "brand", "Acme"),
      handleApprovalDecision("held", null, "REJECTED", "brand", "Acme"),
    ]);
    expect([a.success, b.success].filter(Boolean)).toHaveLength(1);
    expect(m.cancelGroup).toHaveBeenCalledOnce();
  });
});
