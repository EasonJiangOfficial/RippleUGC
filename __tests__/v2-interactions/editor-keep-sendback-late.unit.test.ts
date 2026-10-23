/**
 * Editor Keep / Send-back, raiser bind, and the late-job choice.
 *
 * Keep leaves the raiser on the job. Send-back (repool) only unbinds that
 * raiser. A late job is the creator's POST on /api/editing/requests/[id].
 * An editor session cannot spend the creator's late-choice.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const { resolveAlertMock } = vi.hoisted(() => ({
  resolveAlertMock: vi.fn(async () => 1),
}));

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));

vi.mock("@/lib/alerts/record", () => ({
  resolveAlert: resolveAlertMock,
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/editor/request-emails", () => ({
  sendEditorClaimConfirmedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendEditorClaimReturnedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestClaimedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestDeliveredEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestReturnedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestCancelledEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorPostHeldEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorPostRescheduleEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  resolveMailableUser: vi.fn(async () => null),
}));
vi.mock("@/lib/alerts/editor-releases", () => ({
  alertEditorRevisionEscalated: vi.fn(async () => undefined),
}));

const adminMock = vi.hoisted(() => ({
  requireAdmin: vi.fn(async () => ({ userId: "admin_1", error: null })),
}));
vi.mock("@/lib/admin-auth", () => adminMock);

const creatorSession = vi.hoisted(() => ({
  userId: "u_creator" as string,
}));
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: async () => ({
    userId: creatorSession.userId,
    plan: "MAX",
    creditMetered: true,
    error: null,
  }),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));

import {
  claimEditRequest,
  createEditRequest,
  escalateEditRequestByEditor,
  releaseEditRequestByEditor,
} from "@/lib/editor/requests";
import { EDITOR_FORFEIT_REASON } from "@/lib/editor/earnings";
import { POST as POST_ESCALATION } from "@/app/api/admin/edit-request-escalations/[id]/route";
import { POST as POST_LATE } from "@/app/api/editing/requests/[id]/route";

const CREATOR = "u_creator";
const ORG = "org_a";
const EDITOR = "ed_1";
const OTHER = "ed_2";

async function seedWorld() {
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG, name: "Nova" });
  await fake.seedCredits(CREATOR, 1000);
  fake.seedEditor(EDITOR, { globalScope: true });
  fake.seedEditor(OTHER, { globalScope: true });
}

async function submitClaimEscalate() {
  const created = await createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    brandId: ORG,
    title: "A job",
  });
  if (!created.ok) throw new Error(`setup failed: ${created.reason}`);
  const claim = await claimEditRequest(created.editRequestId, EDITOR, null);
  if (!claim.ok) throw new Error(`setup claim failed: ${claim.reason}`);
  const flagged = await escalateEditRequestByEditor(created.editRequestId, EDITOR, null, {
    reasonCode: "TOO_MANY_ROUNDS",
  });
  if (!flagged.ok) throw new Error("escalate failed");
  const issue = [...fake.editRequestIssues.values()][0];
  return { editRequestId: created.editRequestId, issueId: issue.id };
}

function jsonPost(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  fake.reset();
  vi.clearAllMocks();
  creatorSession.userId = CREATOR;
  adminMock.requireAdmin.mockResolvedValue({ userId: "admin_1", error: null });
  await seedWorld();
});

describe("Keep / Send-back bind the raiser, not whoever holds the job later", () => {
  it("Keep leaves the raiser on the job", async () => {
    const { editRequestId, issueId } = await submitClaimEscalate();
    const res = await POST_ESCALATION(
      jsonPost(`http://localhost/api/admin/edit-request-escalations/${issueId}`, {
        decision: "keep",
      }),
      { params: Promise.resolve({ id: issueId }) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { decision?: string; editRequestId?: string };
    expect(body).toMatchObject({ ok: true, decision: "keep", editRequestId });
    expect(fake.editRequests.get(editRequestId)?.editorUserId).toBe(EDITOR);
    expect(fake.editRequests.get(editRequestId)?.status).toBe("CLAIMED");
    const issue = fake.editRequestIssues.get(issueId);
    expect(issue?.actorUserId).toBe(EDITOR);
  });

  it("Send-back unbinds only the raiser and forfeits their pay", async () => {
    const { editRequestId, issueId } = await submitClaimEscalate();
    const res = await POST_ESCALATION(
      jsonPost(`http://localhost/api/admin/edit-request-escalations/${issueId}`, {
        decision: "repool",
      }),
      { params: Promise.resolve({ id: issueId }) },
    );
    expect(res.status).toBe(200);
    expect((await res.json()) as { decision?: string }).toMatchObject({ decision: "repool" });
    expect(fake.editRequests.get(editRequestId)?.editorUserId).toBeNull();
    expect(fake.editRequests.get(editRequestId)?.status).toBe("AVAILABLE");
    const forfeited = [...fake.editorEarnings.values()].find(
      (e) => e.editRequestId === editRequestId && e.editorUserId === EDITOR,
    );
    expect(forfeited?.status).toBe("FORFEITED");
    expect(forfeited?.forfeitReason).toBe(EDITOR_FORFEIT_REASON.VOLUNTARY_RELEASE);
  });

  it("Keep and Send-back refuse after a new editor claims — raiser bind is stale", async () => {
    const { editRequestId, issueId } = await submitClaimEscalate();
    const released = await releaseEditRequestByEditor(editRequestId, EDITOR, null, {
      reasonCode: "TOO_BUSY",
    });
    expect(released.ok).toBe(true);
    expect((await claimEditRequest(editRequestId, OTHER, null)).ok).toBe(true);

    const keep = await POST_ESCALATION(
      jsonPost(`http://localhost/api/admin/edit-request-escalations/${issueId}`, {
        decision: "keep",
      }),
      { params: Promise.resolve({ id: issueId }) },
    );
    expect(keep.status).toBe(409);

    const sendBack = await POST_ESCALATION(
      jsonPost(`http://localhost/api/admin/edit-request-escalations/${issueId}`, {
        decision: "repool",
      }),
      { params: Promise.resolve({ id: issueId }) },
    );
    expect(sendBack.status).toBe(409);
    expect(fake.editRequests.get(editRequestId)?.editorUserId).toBe(OTHER);
    const live = [...fake.editorEarnings.values()].find(
      (e) => e.editRequestId === editRequestId && e.editorUserId === OTHER,
    );
    expect(live?.status).toBe("RECORDED");
  });
});

describe("late job — the creator chooses; the editor cannot", () => {
  it("POST repool after the deadline hands the job back to the pool", async () => {
    const created = await createEditRequest({
      creatorUserId: CREATOR,
      plan: "MAX",
      referenceVideoId: "https://www.tiktok.com/@ref/video/late-1",
      brandId: ORG,
      title: "Late job",
    });
    if (!created.ok) throw new Error(`setup failed: ${created.reason}`);
    expect((await claimEditRequest(created.editRequestId, EDITOR, null)).ok).toBe(true);
    const row = fake.editRequests.get(created.editRequestId)!;
    row.deliveryDeadlineAt = new Date(Date.now() - 60_000);

    const res = await POST_LATE(
      jsonPost(`http://localhost/api/editing/requests/${created.editRequestId}`, {
        action: "repool",
      }),
      { params: Promise.resolve({ id: created.editRequestId }) },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, action: "repool" });
    expect(fake.editRequests.get(created.editRequestId)?.status).toBe("AVAILABLE");
    expect(fake.editRequests.get(created.editRequestId)?.editorUserId).toBeNull();
  });

  it("POST refund after the deadline returns credits; an editor session cannot fire it", async () => {
    const created = await createEditRequest({
      creatorUserId: CREATOR,
      plan: "MAX",
      referenceVideoId: "https://www.tiktok.com/@ref/video/late-2",
      brandId: ORG,
      title: "Late refund",
    });
    if (!created.ok) throw new Error(`setup failed: ${created.reason}`);
    const charged = fake.editRequests.get(created.editRequestId)!.creditsCharged;
    expect((await claimEditRequest(created.editRequestId, EDITOR, null)).ok).toBe(true);
    fake.editRequests.get(created.editRequestId)!.deliveryDeadlineAt = new Date(
      Date.now() - 60_000,
    );

    creatorSession.userId = EDITOR;
    const asEditor = await POST_LATE(
      jsonPost(`http://localhost/api/editing/requests/${created.editRequestId}`, {
        action: "refund",
      }),
      { params: Promise.resolve({ id: created.editRequestId }) },
    );
    expect(asEditor.status).toBe(404);
    expect(fake.editRequests.get(created.editRequestId)?.status).toBe("CLAIMED");

    creatorSession.userId = CREATOR;
    const asCreator = await POST_LATE(
      jsonPost(`http://localhost/api/editing/requests/${created.editRequestId}`, {
        action: "refund",
      }),
      { params: Promise.resolve({ id: created.editRequestId }) },
    );
    expect(asCreator.status).toBe(200);
    const body = (await asCreator.json()) as { action?: string; refundedCredits?: number };
    expect(body.action).toBe("refund");
    expect(body.refundedCredits).toBe(charged);
    expect(fake.editRequests.get(created.editRequestId)?.status).toBe("CANCELLED");
  });
});
