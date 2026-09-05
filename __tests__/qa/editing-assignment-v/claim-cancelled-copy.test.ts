/**
 * editing-assignment-v-01 — a claim on a request that is no longer AVAILABLE
 * because it was CANCELLED (creator withdrew it, or the 24h sweep cancelled it)
 * or DELIVERED answers 409 ALREADY_CLAIMED "Another editor already claimed this
 * request." No editor claimed it. Lane repro (ripplev2_qa_editing_assignment_v):
 * mint qa-ea-m-1 for C1, C1 DELETE /api/editing/requests/qa-ea-m-1 (200,
 * refunded 4), E1 POST /api/editor/requests/qa-ea-m-1/claim → 409
 * {"error":"Another editor already claimed this request.","reason":"ALREADY_CLAIMED"};
 * same on the sweep-cancelled qa-ea-v-2 and on the DELIVERED qa-ea-b4-1.
 *
 * Suspected cause: lib/editor/requests.ts claimEditRequest, the `exists` probe
 * after a lost CAS (~:1247-1265) is bounded by scope only, not by status, so
 * every non-AVAILABLE row in scope is reported as claimed by another editor.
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
const E1 = "ed_1";
const E2 = "ed_2";

beforeEach(async () => {
  fake.reset();
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: "org_a", name: "Nova" });
  await fake.seedCredits(CREATOR, 100);
  fake.seedEditor(E1, { globalScope: true });
  fake.seedEditor(E2, { globalScope: true });
});

async function submit() {
  const created = await createEditRequest({ creatorUserId: CREATOR, plan: "MAX", referenceVideoId: "https://www.tiktok.com/@ref/video/1", brandId: "org_a", title: "A job" });
  if (!created.ok) throw new Error(created.reason);
  return created.editRequestId;
}

describe("editing-assignment-v-01: a claim on a non-AVAILABLE row blames another editor", () => {
  it("a request the creator withdrew is not 'already claimed by another editor'", async () => {
    const id = await submit();
    expect((await cancelEditRequestByCreator(id, CREATOR)).ok).toBe(true);
    const res = await claimEditRequest(id, E1, null);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    // FAILS TODAY: reason ALREADY_CLAIMED, "Another editor already claimed this request."
    expect(res.reason).not.toBe("ALREADY_CLAIMED");
    expect(res.message).not.toMatch(/already claimed/);
  });

  it("a DELIVERED request is not 'already claimed by another editor'", async () => {
    const id = await submit();
    expect((await claimEditRequest(id, E2, null)).ok).toBe(true);
    expect((await deliverEditRequest(id, E2, null, { assetPath: `${editDeliveryPrefix(id)}x/cut.mp4` })).ok).toBe(true);
    const res = await claimEditRequest(id, E1, null);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    // FAILS TODAY: same 409 ALREADY_CLAIMED for a cut that is already delivered.
    expect(res.message).not.toMatch(/already claimed/);
  });
});
