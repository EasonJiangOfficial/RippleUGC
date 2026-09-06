/**
 * editing-assignment-04 — "Ask for changes" re-arms a CLAIMED row around the
 * 6-job cap. Black-box on the lane (b2-cap.mts): E4 at 6 CLAIMED, two rows
 * delivered, two more claimed (6 again), the creator asks for changes on the
 * two delivered rows → 8 CLAIMED; GET /api/editor/requests answers
 * {"activeClaims":8,"maxActiveClaims":6} and the next claim is refused with
 * "You're already working on 8 jobs … the limit is 6."
 *
 * Suspected cause: lib/editor/requests.ts requestEditRevision (DELIVERED→CLAIMED
 * at ~:2664-2680) takes no claim lock and never consults countActiveClaims;
 * lib/editor/capacity.ts:33-62 documents the cap as claim-only.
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

import { EDITOR_MAX_ACTIVE_CLAIMS, countActiveClaims } from "@/lib/editor/capacity";
import { claimEditRequest, createEditRequest, deliverEditRequest, editDeliveryPrefix, requestEditRevision } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const EDITOR = "ed_1";

beforeEach(async () => {
  fake.reset();
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: "org_a", name: "Nova" });
  await fake.seedCredits(CREATOR, 1000);
  fake.seedEditor(EDITOR, { globalScope: true });
});

async function submit(n: number) {
  const created = await createEditRequest({ creatorUserId: CREATOR, plan: "MAX", referenceVideoId: "https://www.tiktok.com/@ref/video/1", brandId: "org_a", title: `job ${n}` });
  if (!created.ok) throw new Error(created.reason);
  return created.editRequestId;
}

describe("editing-assignment-04: the cap holds on claim and breaks on revision", () => {
  it("an editor never holds more than EDITOR_MAX_ACTIVE_CLAIMS CLAIMED rows", async () => {
    const ids: string[] = [];
    for (let i = 0; i < EDITOR_MAX_ACTIVE_CLAIMS + 2; i += 1) ids.push(await submit(i));
    for (let i = 0; i < EDITOR_MAX_ACTIVE_CLAIMS; i += 1) expect((await claimEditRequest(ids[i], EDITOR, null)).ok).toBe(true);
    const seventh = await claimEditRequest(ids[EDITOR_MAX_ACTIVE_CLAIMS], EDITOR, null);
    expect(seventh.ok).toBe(false);
    // Deliver two, claim two more: back at the cap through the front door.
    for (const id of ids.slice(0, 2)) {
      expect((await deliverEditRequest(id, EDITOR, null, { assetPath: `${editDeliveryPrefix(id)}x/cut.mp4` })).ok).toBe(true);
    }
    for (const id of ids.slice(EDITOR_MAX_ACTIVE_CLAIMS)) expect((await claimEditRequest(id, EDITOR, null)).ok).toBe(true);
    expect(await countActiveClaims(EDITOR)).toBe(EDITOR_MAX_ACTIVE_CLAIMS);
    // The creator asks for changes on both delivered cuts.
    for (const id of ids.slice(0, 2)) expect((await requestEditRevision(id, CREATOR, "redo the hook")).ok).toBe(true);
    // FAILS TODAY: 8.
    expect(await countActiveClaims(EDITOR)).toBeLessThanOrEqual(EDITOR_MAX_ACTIVE_CLAIMS);
  });
});
