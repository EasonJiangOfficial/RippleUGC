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
const m = vi.hoisted(() => ({ cancelGroup: vi.fn(), event: vi.fn(), email: vi.fn(), feedback: vi.fn(), queueAdd: vi.fn(), select: vi.fn() }));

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
// lib/swello/ready-post is unreachable from live code (__tests__/boosted-retired-guard.test.ts), so it needs no mock.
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
  m.cancelGroup.mockResolvedValue({ status: "CANCELLED", refundedCredits: 1 });
  coverage.load.mockResolvedValue({ boosted: true, covered: true, reason: null });
  seed();
});

// ⛳ OWNER 2026-10-19: "u cant post more vids unless u switch it back to normal
// campaign". Decided on the owner's behalf: a held post Swello ALREADY holds was
// authorized and paid before the plan changed, so approving it releases it. A
// held post NOT yet with Swello would be a new Boosted send, so it is refused.

describe("APPROVE a held Boosted post that is at Swello", () => {
  it("a cut swapped since the read is never approved", async () => {
    const original = store.post;
    vi.mocked((await import("@/lib/prisma")).prisma.scheduledPost.findUnique).mockResolvedValueOnce({ ...original, videoId: "old-cut" } as never);
    expect((await handleApprovalDecision("held", null, "APPROVED", "creator", "Creator")).success).toBe(false);
    expect(store.post.status).toBe("PENDING_APPROVAL");
  });
});


// SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
// the board for everyone, swello is disconinuiign services". A held Swello post
// is never released or sent again, and Swello is never called: approval is
// refused (it must not go out, nor to the creator's own accounts) and a denial
// is recorded locally. These replace the at-Swello approve/deny tests above.
describe("boosted posting has ended — a held Swello post is decided locally", () => {
  it.each(["SWELLO", "SWELLO_PENDING"])("APPROVE of a held %s post is refused and changes nothing", async (publishTransport) => {
    seed({ publishTransport });
    expect(await handleApprovalDecision("held", null, "APPROVED", "creator", "Creator")).toEqual({ success: false, error: "Boosted posting has ended" });
    expect(store.post).toMatchObject({ status: "PENDING_APPROVAL", publishTransport });
    expect(store.targets[0].status).toBe("PENDING_APPROVAL");
    for (const fn of [m.select, m.cancelGroup, m.queueAdd]) expect(fn).not.toHaveBeenCalled();
  });

  it.each(["SWELLO", "SWELLO_PENDING"])("DENY of a held %s post is recorded locally, keeps its transport, and calls no Swello", async (publishTransport) => {
    seed({ publishTransport });
    expect(await handleApprovalDecision("held", null, "REJECTED", "brand", "Acme", undefined, { reason: "Off brief" })).toMatchObject({ success: true });
    expect(store.post).toMatchObject({ status: "REJECTED", rejectionReason: "Off brief", reviewDecidedVideoId: "vid", publishTransport });
    expect(store.targets[0].status).toBe("REJECTED");
    for (const fn of [m.select, m.cancelGroup, m.queueAdd]) expect(fn).not.toHaveBeenCalled();
  });
});
