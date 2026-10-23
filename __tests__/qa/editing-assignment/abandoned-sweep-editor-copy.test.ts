/**
 * editing-assignment-05 — the abandoned-claim sweep tells the editor the job
 * "had already been re-offered once", but the sweep never re-offers anything
 * (lib/editor/request-sweep.ts:372 `const returned = 0`). Black-box repro on the
 * lane: E1 claims qa-ea-b7-2, deliveryDeadlineAt set 25h in the past, run
 * sweepEditRequestTimeouts(now): the editor's EDITOR_REQUEST_LAPSED_CANCELLED
 * body reads "…It had already been re-offered once, so it was cancelled…" on a
 * request with reclaimCount 0.
 *
 * Suspected cause: lib/editor/notifications.ts:543-548 (the CLOCK/cancelled copy)
 * reached from lib/editor/request-sweep.ts:434 with no `cause`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const sent: Array<{ userId: string; type: string; title: string; body: string }> = [];

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (p: { userId: string; type: string; title: string; body: string }) => {
    sent.push(p);
    return { ok: true, notificationId: `n${sent.length}` };
  }),
}));
// The Discord membership check is a boundary this file does not assert about; the
// sealed QA shell exports DISCORD_* so the real gate would refuse an unlinked fake editor.
vi.mock("@/lib/discord/payout-gate", () => ({
  assertEditorPayoutAllowed: vi.fn(async () => ({ allowed: true, reason: "member", message: "", joinUrl: "", actionLabel: "", userActionable: false })),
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

import { claimEditRequest, createEditRequest, EDIT_REQUEST_STATUS } from "@/lib/editor/requests";
import { sweepEditRequestTimeouts } from "@/lib/editor/request-sweep";

const CREATOR = "u_creator";
const EDITOR = "ed_1";

beforeEach(async () => {
  fake.reset();
  sent.length = 0;
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: "org_a", name: "Nova" });
  await fake.seedCredits(CREATOR, 100);
  fake.seedEditor(EDITOR, { globalScope: true });
});

describe("editing-assignment-05: the grace-expiry cancel tells the editor a re-offer happened", () => {
  it("a never-re-offered request must not be described as 'already re-offered once'", async () => {
    const created = await createEditRequest({ creatorUserId: CREATOR, plan: "MAX", referenceVideoId: "https://www.tiktok.com/@ref/video/1", brandId: "org_a", title: "A job" });
    if (!created.ok) throw new Error(created.reason);
    expect((await claimEditRequest(created.editRequestId, EDITOR, null)).ok).toBe(true);
    const now = new Date();
    const client = fake.client as unknown as { editRequest: { updateMany: (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<{ count: number }> } };
    await client.editRequest.updateMany({
      where: { id: created.editRequestId, status: EDIT_REQUEST_STATUS.CLAIMED },
      data: { deliveryDeadlineAt: new Date(now.getTime() - 25 * 3600_000) },
    });
    const summary = await sweepEditRequestTimeouts(now);
    expect(summary.cancelledAbandoned).toBe(1);
    expect(summary.returnedToPool).toBe(0);
    const editorNote = sent.find((n) => n.userId === EDITOR && n.type === "EDITOR_REQUEST_LAPSED_CANCELLED");
    expect(editorNote).toBeDefined();
    // FAILS TODAY: "…It had already been re-offered once, so it was cancelled and the creator refunded…"
    expect(editorNote!.body).not.toMatch(/re-offered once/);
  });
});
