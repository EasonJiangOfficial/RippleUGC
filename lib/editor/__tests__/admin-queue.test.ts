/**
 * Admin job + escalation queue — the owner can see jobs and decide a dispute.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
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

import {
  claimEditRequest,
  createEditRequest,
  escalateEditRequestByEditor,
  releaseEditRequestByEditor,
} from "@/lib/editor/requests";
import { EDITOR_FORFEIT_REASON } from "@/lib/editor/earnings";
import {
  decideAdminEditEscalation,
  parseAdminEditJobStatus,
} from "@/lib/editor/admin-queue";

const CREATOR = "u_creator";
const ORG = "org_a";
const EDITOR = "ed_1";
const OTHER = "ed_2";
const ADMIN = "admin_1";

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

beforeEach(async () => {
  fake.reset();
  vi.clearAllMocks();
  await seedWorld();
});

describe("parseAdminEditJobStatus", () => {
  it("accepts a known status and treats ALL / blank as no filter", () => {
    expect(parseAdminEditJobStatus("claimed")).toBe("CLAIMED");
    expect(parseAdminEditJobStatus("ALL")).toBeNull();
    expect(parseAdminEditJobStatus(null)).toBeNull();
    expect(parseAdminEditJobStatus("nope")).toBeNull();
  });
});

describe("decideAdminEditEscalation", () => {
  it("keep closes the alert and leaves the job claimed", async () => {
    const { editRequestId, issueId } = await submitClaimEscalate();
    const res = await decideAdminEditEscalation({
      issueId,
      decision: "keep",
      adminUserId: ADMIN,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.decision).toBe("keep");
    expect(fake.editRequests.get(editRequestId)?.status).toBe("CLAIMED");
    expect(fake.editRequests.get(editRequestId)?.editorUserId).toBe(EDITOR);
    expect(resolveAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: editRequestId,
        resolvedBy: `admin/${ADMIN}`,
      }),
    );
    const earning = [...fake.editorEarnings.values()].find(
      (e) => e.editRequestId === editRequestId,
    );
    expect(earning?.status).toBe("RECORDED");
  });

  it("repool returns the job to the pool so another editor can claim it, and forfeits pay", async () => {
    const { editRequestId, issueId } = await submitClaimEscalate();
    const res = await decideAdminEditEscalation({
      issueId,
      decision: "repool",
      adminUserId: ADMIN,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.decision).toBe("repool");

    const reclaim = await claimEditRequest(editRequestId, OTHER, null);
    expect(reclaim.ok).toBe(true);

    const forfeited = [...fake.editorEarnings.values()].find(
      (e) => e.editRequestId === editRequestId && e.editorUserId === EDITOR,
    );
    expect(forfeited?.status).toBe("FORFEITED");
    expect(forfeited?.forfeitReason).toBe(EDITOR_FORFEIT_REASON.VOLUNTARY_RELEASE);
    expect(forfeited?.forfeitedByUserId).toBe(ADMIN);

    const live = [...fake.editorEarnings.values()].find(
      (e) => e.editRequestId === editRequestId && e.editorUserId === OTHER,
    );
    expect(live?.status).toBe("RECORDED");
  });

  it("refuses keep and send-back after reassignment, and does not forfeit the new editor", async () => {
    const { editRequestId, issueId } = await submitClaimEscalate();
    const released = await releaseEditRequestByEditor(editRequestId, EDITOR, null, {
      reasonCode: "TOO_BUSY",
    });
    expect(released.ok).toBe(true);
    const reclaim = await claimEditRequest(editRequestId, OTHER, null);
    expect(reclaim.ok).toBe(true);

    const keep = await decideAdminEditEscalation({
      issueId,
      decision: "keep",
      adminUserId: ADMIN,
    });
    expect(keep).toMatchObject({ ok: false, status: 409 });

    const repool = await decideAdminEditEscalation({
      issueId,
      decision: "repool",
      adminUserId: ADMIN,
    });
    expect(repool).toMatchObject({ ok: false, status: 409 });

    expect(fake.editRequests.get(editRequestId)?.status).toBe("CLAIMED");
    expect(fake.editRequests.get(editRequestId)?.editorUserId).toBe(OTHER);
    const live = [...fake.editorEarnings.values()].find(
      (e) => e.editRequestId === editRequestId && e.editorUserId === OTHER,
    );
    expect(live?.status).toBe("RECORDED");
    expect(resolveAlertMock).not.toHaveBeenCalled();
  });

  it("refuses an unknown decision and a missing issue", async () => {
    expect(
      await decideAdminEditEscalation({
        issueId: "nope",
        decision: "keep",
        adminUserId: ADMIN,
      }),
    ).toMatchObject({ ok: false, status: 404 });
    expect(
      await decideAdminEditEscalation({
        issueId: "x",
        decision: "explode",
        adminUserId: ADMIN,
      }),
    ).toMatchObject({ ok: false, status: 400 });
  });
});
