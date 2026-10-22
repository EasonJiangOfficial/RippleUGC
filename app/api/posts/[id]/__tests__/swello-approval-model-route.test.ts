/**
 * The approval model at the PATCH/DELETE door (spec §2.8, B5, B6, B12).
 *
 * Owner, 2026-10-16: "When I hit 'Require Approval,' it gives me this toast
 * notification error for some reason, but 'Require Approval' is not tied to
 * Swello at all." The toggle on a Swello-owned post answered the transport-
 * owned 409 ("This post is managed by its publishing provider...").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const f = vi.hoisted(() => ({
  session: vi.fn(), impersonation: vi.fn(), find: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), campaign: vi.fn(), user: vi.fn(),
  ops: vi.fn(), targets: vi.fn(), decide: vi.fn(), toggleLink: vi.fn(), cancelPending: vi.fn(), event: vi.fn(), queue: vi.fn(), edit: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: f.session }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: f.impersonation }));
vi.mock("@/lib/prisma", () => {
  const prisma: any = {
    scheduledPost: { findFirst: f.find, findUnique: f.findUnique, updateMany: f.updateMany, update: f.updateMany },
    campaign: { findUnique: f.campaign },
    user: { findUnique: f.user },
    swelloOperation: { findMany: f.ops, count: vi.fn(async () => 0) },
    postTarget: { updateMany: f.targets },
    $queryRaw: vi.fn(async () => []),
  };
  prisma.$transaction = async (fn: any) => fn(prisma);
  return { prisma };
});
vi.mock("@/lib/messaging", () => ({ handleApprovalDecision: f.decide, notifyApprovalRequest: vi.fn() }));
vi.mock("@/lib/review-link/approval-toggle", () => ({ applyApprovalToggleToReviewLinkSafe: f.toggleLink }));
vi.mock("@/lib/swello/cancel-pending", () => ({ cancelPendingSwelloPost: f.cancelPending }));
vi.mock("@/lib/swello/remote-edit", async original => ({ ...await original<any>(), editRemoteSwelloPost: f.edit }));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: f.event }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: f.queue, getJob: f.queue }, engagementQueue: { add: f.queue, getJob: f.queue }, cancelWarmupJobs: f.queue, cancelPostReminderJob: f.queue, enqueuePostReminder: f.queue }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
import { DELETE, PATCH } from "../route";
import { APPROVAL_DEADLINE_LEAD_MS } from "@/lib/swello/approval-deadline";

const H = 3_600_000;
let row: Record<string, any>;
const patch = (body: Record<string, unknown>) => PATCH(new NextRequest("http://localhost:3100/api/posts/p1", { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ id: "p1" }) });
const del = () => DELETE(new NextRequest("http://localhost:3100/api/posts/p1", { method: "DELETE" }), { params: Promise.resolve({ id: "p1" }) });
const atSwello = (remoteAt: Date) => [{ id: "s1", action: "SCHEDULE", state: "RECEIPT_CONFIRMED", revision: 1, accountMappingId: "m1", remoteContentId: 7, remotePostId: "p7", receiptObservedAt: new Date(), receiptConfirmedAt: new Date(), requestBody: { scheduled_for: remoteAt.toISOString() }, remoteScheduledFor: remoteAt }];

beforeEach(() => {
  vi.clearAllMocks();
  f.session.mockResolvedValue({ userId: "owner" }); f.impersonation.mockResolvedValue(null);
  row = { id: "p1", userId: "owner", campaignId: null, status: "PENDING_APPROVAL", publishTransport: "SWELLO", premiumRail: true, creatorRequireApproval: true, reviewDecidedVideoId: null, scheduledAt: new Date(Date.now() + 8 * H), description: "c", plannedEditRequests: [], batchEditRequest: null, _count: { targets: 1, plannedEditRequests: 0, editAssets: 0 }, videoId: "v" };
  f.find.mockImplementation(async () => ({ ...row }));
  f.findUnique.mockImplementation(async () => ({ ...row }));
  f.updateMany.mockImplementation(async ({ data }: any) => { Object.assign(row, data); return { count: 1 }; });
  f.targets.mockResolvedValue({ count: 1 });
  f.campaign.mockResolvedValue(null);
  f.user.mockResolvedValue({ name: "Creator" });
  f.ops.mockResolvedValue(atSwello(new Date(Date.now() + 8 * H)));
  f.decide.mockImplementation(async () => { row.status = "SCHEDULED"; return { success: true, swello: "AT_SWELLO" }; });
  f.toggleLink.mockResolvedValue(undefined);
});



// B5: a held post is selected for Swello at save now, so its caption must stay
// editable while nothing has been sent.

describe("B6: cancel or delete a FAILED never-sent Boosted post", () => {
  beforeEach(() => Object.assign(row, { status: "FAILED", publishTransport: "SWELLO_PENDING" }));
  it("DELETE cancels it: 200", async () => {
    f.cancelPending.mockResolvedValue({ status: "CANCELLED", duplicate: false, refundedCredits: 0 });
    const res = await del();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, cancelled: true });
  });
  it("a refusal answers in its own words, never the transport-owned 409", async () => {
    f.cancelPending.mockResolvedValue({ status: "BLOCKED", reason: "EDITOR_ACTIVE" });
    const res = await del();
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ code: "EDITOR_ACTIVE" });
    expect(body.error).toMatch(/editor/);
    expect(body.error).not.toMatch(/publishing provider/);
  });
  it("PATCH cancel answers the same way", async () => {
    f.cancelPending.mockResolvedValue({ status: "BLOCKED", reason: "OPERATIONS_EXIST" });
    const body = await (await patch({ status: "CANCELLED" })).json();
    expect(body.code).toBe("OPERATIONS_EXIST");
    expect(body.error).not.toMatch(/publishing provider/);
  });
});

