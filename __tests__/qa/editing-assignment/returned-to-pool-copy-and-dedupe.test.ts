/**
 * editing-assignment-02 / -03 — "Your edit request is back in the pool".
 *
 * Black-box repro (lane editing_assignment): E2 claims a request and releases it
 * 20 seconds later with reason TOO_BUSY. The creator is told "The editor who
 * claimed X didn't deliver in time" (false), and because
 * `notifyCreatorRequestReturnedToPool` keys its dedupe on `reclaimCount`, which a
 * voluntary release / admin repool deliberately does NOT bump, the SECOND
 * return-to-pool on the same request is deduped into silence.
 *
 * Suspected cause: lib/editor/notifications.ts:769-788 (one body for every cause,
 * key = reclaimCount) and lib/editor/requests.ts:1677 (reclaimCount not bumped).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const sent: Array<{ userId: string; type: string; title: string; body: string; dedupeKey?: string }> = [];
const seenKeys = new Set<string>();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (p: { userId: string; type: string; title: string; body: string; dedupeKey?: string }) => {
    // Mirror the real @unique on Notification.dedupeKey: a repeated key is a silent no-op.
    if (p.dedupeKey && seenKeys.has(p.dedupeKey)) return { ok: true, deduped: true, notificationId: null };
    if (p.dedupeKey) seenKeys.add(p.dedupeKey);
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
vi.mock("@/lib/alerts/editor-releases", () => ({
  alertEditorRevisionEscalated: vi.fn(async () => undefined),
}));

import { claimEditRequest, createEditRequest, releaseEditRequestByEditor } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const E1 = "ed_1";
const E2 = "ed_2";

beforeEach(async () => {
  fake.reset();
  sent.length = 0;
  seenKeys.clear();
  vi.clearAllMocks();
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

describe("editing-assignment-02: a voluntary release is announced to the creator as a missed deadline", () => {
  it("the creator's 'back in the pool' copy must not claim the editor didn't deliver in time", async () => {
    const id = await submit();
    expect((await claimEditRequest(id, E1, null)).ok).toBe(true);
    const released = await releaseEditRequestByEditor(id, E1, null, { reasonCode: "TOO_BUSY" });
    expect(released.ok).toBe(true);
    const creatorNote = sent.find((n) => n.userId === CREATOR && n.type === "EDIT_REQUEST_RETURNED_TO_POOL");
    expect(creatorNote).toBeDefined();
    // FAILS TODAY: body reads "The editor who claimed A job didn't deliver in time, …"
    expect(creatorNote!.body).not.toMatch(/didn't deliver in time/);
  });
});

describe("editing-assignment-03: the second return-to-pool is deduped into silence", () => {
  it("two voluntary releases on one request produce two creator notifications", async () => {
    const id = await submit();
    expect((await claimEditRequest(id, E1, null)).ok).toBe(true);
    expect((await releaseEditRequestByEditor(id, E1, null, { reasonCode: "TOO_BUSY" })).ok).toBe(true);
    expect((await claimEditRequest(id, E2, null)).ok).toBe(true);
    expect((await releaseEditRequestByEditor(id, E2, null, { reasonCode: "PERSONAL" })).ok).toBe(true);
    const creatorNotes = sent.filter((n) => n.userId === CREATOR && n.type === "EDIT_REQUEST_RETURNED_TO_POOL");
    // FAILS TODAY: both releases derive `edit-request-returned-to-pool:<id>:0`, so the second is dropped.
    expect(creatorNotes).toHaveLength(2);
  });
});
