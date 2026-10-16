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

describe("the 'Require approval' toggle on a Swello-owned Boosted post (spec §2.8)", () => {
  it("OFF on a held post at Swello releases it exactly like Approve: nothing new sent, never the transport-owned 409", async () => {
    const res = await patch({ creatorRequireApproval: false });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ held: false, swello: "AT_SWELLO", creatorRequireApproval: false, status: "SCHEDULED" });
    expect(body.code).not.toBe("POST_TRANSPORT_OWNED");
    expect(f.decide).toHaveBeenCalledWith("p1", null, "APPROVED", "owner", "Creator");
    expect(f.edit).not.toHaveBeenCalled();
    expect(f.toggleLink).toHaveBeenCalledWith("p1", false);
  });
  it("OFF after the approval deadline is refused with BOOSTED_APPROVAL_TOO_LATE and leaves the flag on", async () => {
    f.decide.mockResolvedValue({ success: false, error: "Approval came after the deadline, so this post was taken off the schedule. Pick a new time.", code: "BOOSTED_APPROVAL_TOO_LATE" });
    const res = await patch({ creatorRequireApproval: false });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "BOOSTED_APPROVAL_TOO_LATE" });
    expect(row.creatorRequireApproval).toBe(true);
  });
  it("OFF while a brand still gates the post only saves the flag", async () => {
    row.campaignId = "c1";
    f.campaign.mockResolvedValue({ id: "c1", brandId: "b1", requireApproval: true, approvalMode: "ON_SITE", brand: { orgType: "AGENCY" } });
    const res = await patch({ creatorRequireApproval: false });
    expect(res.status).toBe(200);
    expect(f.decide).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({ held: true, creatorRequireApproval: false });
  });
  it("ON on a SCHEDULED post at Swello holds it without touching Swello", async () => {
    Object.assign(row, { status: "SCHEDULED", creatorRequireApproval: false });
    const res = await patch({ creatorRequireApproval: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ held: true, status: "PENDING_APPROVAL", creatorRequireApproval: true });
    expect(f.targets).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: "SCHEDULED" }), data: { status: "PENDING_APPROVAL" } }));
    expect(f.edit).not.toHaveBeenCalled();
    expect(f.decide).not.toHaveBeenCalled();
    expect(f.event).toHaveBeenCalledWith("p1", { status: "PENDING_APPROVAL" });
  });
  it("ON inside the approval deadline is refused with an honest sentence and stays scheduled", async () => {
    Object.assign(row, { status: "SCHEDULED", creatorRequireApproval: false });
    f.ops.mockResolvedValue(atSwello(new Date(Date.now() + APPROVAL_DEADLINE_LEAD_MS - 60_000)));
    const res = await patch({ creatorRequireApproval: true });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ code: "BOOSTED_APPROVAL_TOO_LATE" });
    expect(body.error).toMatch(/stays scheduled/);
    expect(row).toMatchObject({ status: "SCHEDULED", creatorRequireApproval: false });
  });
  it("on a never-sent (SWELLO_PENDING) post the toggle is a Ripple setting too", async () => {
    Object.assign(row, { status: "SCHEDULED", publishTransport: "SWELLO_PENDING", creatorRequireApproval: false });
    f.ops.mockResolvedValue([]);
    const res = await patch({ creatorRequireApproval: true });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ held: true, status: "PENDING_APPROVAL" });
    expect(body.code).toBeUndefined();
  });
});

describe("the toggle keeps the legacy editable-status rule", () => {
  it("a published post answers the editable-status 409, not the transport-owned one", async () => {
    Object.assign(row, { status: "PUBLISHED", creatorRequireApproval: false });
    const res = await patch({ creatorRequireApproval: true });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/Only scheduled, pending, failed, or rejected posts/);
    expect(body.code).toBeUndefined();
  });
});

// B5: a held post is selected for Swello at save now, so its caption must stay
// editable while nothing has been sent.
describe("the caption of a never-sent (SWELLO_PENDING) post", () => {
  beforeEach(() => Object.assign(row, { status: "PENDING_APPROVAL", publishTransport: "SWELLO_PENDING" }));
  it("is saved under the lock while no Swello operation exists", async () => {
    const res = await patch({ description: "new caption" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ description: "new caption", held: true });
  });
  it("is refused in words once Swello has an operation", async () => {
    const { prisma } = await import("@/lib/prisma");
    vi.mocked(prisma.swelloOperation.count).mockResolvedValueOnce(1 as never);
    const res = await patch({ description: "new caption" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "OPERATIONS_EXIST" });
    expect(row.description).toBe("c");
  });
});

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

describe("a reschedule of a Swello post", () => {
  it("refuses a denied post instead of sending the denied cut again", async () => {
    Object.assign(row, { status: "REJECTED" });
    const res = await patch({ scheduledAt: new Date(Date.now() + 8 * H).toISOString() });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "POST_REJECTED" });
    expect(f.edit).not.toHaveBeenCalled();
  });
  it("holds a FAILED post that needs approval BEFORE its dead group is re-sent, so it stays behind the gate", async () => {
    Object.assign(row, { status: "FAILED", creatorRequireApproval: true });
    f.ops.mockResolvedValue([{ ...atSwello(new Date())[0], state: "REFUSED", remoteContentId: null, remotePostId: null, receiptConfirmedAt: null, receiptObservedAt: null, remoteScheduledFor: null }]);
    f.edit.mockImplementation(async () => {
      expect(row.status).toBe("PENDING_APPROVAL");
      return { status: "RESULTS", rescheduled: true, groupId: "g2", results: [{ operationId: "s2", status: "RECEIPT_PENDING" }] };
    });
    const res = await patch({ scheduledAt: new Date(Date.now() + 8 * H).toISOString() });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ held: true, swello: "RESULTS" });
  });
  it("gives the hold back when the re-send is refused", async () => {
    const { SwelloEditRefusal } = await import("@/lib/swello/remote-edit");
    Object.assign(row, { status: "FAILED", creatorRequireApproval: true });
    f.ops.mockResolvedValue([{ ...atSwello(new Date())[0], state: "REFUSED", remoteContentId: null, remotePostId: null, receiptConfirmedAt: null, receiptObservedAt: null, remoteScheduledFor: null }]);
    f.edit.mockRejectedValue(new SwelloEditRefusal("CREDIT_REFUSED"));
    const res = await patch({ scheduledAt: new Date(Date.now() + 8 * H).toISOString() });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/credits/);
    expect(row.status).toBe("FAILED");
  });
});
