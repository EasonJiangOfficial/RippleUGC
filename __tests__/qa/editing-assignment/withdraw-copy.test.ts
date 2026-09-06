/**
 * B11 / editing-assignment-11 — withdrawing a DELIVERED or already-CANCELLED
 * request (or pressing Withdraw twice) answers "This request has already been
 * claimed by an editor and can no longer be withdrawn." Black-box repro on the
 * lane: DELETE /api/editing/requests/qa-ea-c1-3 (DELIVERED) and
 * /qa-ea-b7-1 (CANCELLED) as their creator, both 409 with that sentence.
 *
 * Suspected cause: lib/editor/requests.ts:2462-2474 — one message for every
 * non-AVAILABLE status.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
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

import { cancelEditRequestByCreator, claimEditRequest, createEditRequest, deliverEditRequest, editDeliveryPrefix } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const EDITOR = "ed_1";

beforeEach(async () => {
  fake.reset();
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: "org_a", name: "Nova" });
  await fake.seedCredits(CREATOR, 100);
  fake.seedEditor(EDITOR, { globalScope: true });
});

async function submit() {
  const created = await createEditRequest({ creatorUserId: CREATOR, plan: "MAX", referenceVideoId: "https://www.tiktok.com/@ref/video/1", brandId: "org_a", title: "A job" });
  if (!created.ok) throw new Error(created.reason);
  return created.editRequestId;
}

describe("editing-assignment-11: the withdraw refusal names the wrong reason", () => {
  it("a DELIVERED request is not 'claimed by an editor'", async () => {
    const id = await submit();
    expect((await claimEditRequest(id, EDITOR, null)).ok).toBe(true);
    const delivered = await deliverEditRequest(id, EDITOR, null, { assetPath: `${editDeliveryPrefix(id)}x/cut.mp4` });
    expect(delivered.ok).toBe(true);
    const res = await cancelEditRequestByCreator(id, CREATOR);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    // FAILS TODAY
    expect(res.message).not.toMatch(/claimed by an editor/);
  });

  it("a second Withdraw press does not say an editor is working on a request that was just refunded", async () => {
    const id = await submit();
    expect((await cancelEditRequestByCreator(id, CREATOR)).ok).toBe(true);
    const again = await cancelEditRequestByCreator(id, CREATOR);
    expect(again.ok).toBe(false);
    if (again.ok) return;
    // FAILS TODAY
    expect(again.message).not.toMatch(/claimed by an editor/);
  });
});
