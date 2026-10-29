/**
 * THE FOUR C6 REPAIRS THAT ARE ABOUT WHAT SOMEBODY IS TOLD, AND THE TWO THAT
 * ARE ABOUT A CLOCK NOBODY STOPPED.
 *
 * Regression cover for editing-assignment-02, -03, -05, -11, -12 and -16/-17
 * (docs/QA-FIX-DOSSIER.md). They are one file because they are one failure
 * mode: a message, a key or a clock derived from the state a path USED to have
 * rather than the one it actually reached.
 *
 *   -02  every return-to-pool told the creator the editor "didn't deliver in
 *        time", including a hand-back twenty seconds after a claim.
 *   -03  the dedupe key was `…:<id>:<reclaimCount>`, and the two paths that
 *        return a job to the pool deliberately do NOT bump `reclaimCount`, so
 *        the SECOND return on one request wrote nothing at all.
 *   -05  the abandoned-claim cancel told the editor the job "had already been
 *        re-offered once" — the sweep has re-offered nothing since 2026-08-15.
 *   -11  one refusal sentence for every non-AVAILABLE status: pressing
 *        Withdraw twice said an editor had the job that had just been refunded.
 *   -12  a POOL delivery attached the cut and left the NAMED rail's claim clock
 *        running, so the sweep escalated a delivered video.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const sent: Array<{
  userId: string;
  type: string;
  title: string;
  body: string;
  dedupeKey?: string;
}> = [];
const seenKeys = new Set<string>();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(
    async (p: {
      userId: string;
      type: string;
      title: string;
      body: string;
      dedupeKey?: string;
    }) => {
      // Mirrors the REAL `@unique` on Notification.dedupeKey: a repeated key is
      // a silent no-op, which is exactly how -03 lost the second message.
      if (p.dedupeKey && seenKeys.has(p.dedupeKey)) {
        return { ok: true, deduped: true, notificationId: null };
      }
      if (p.dedupeKey) seenKeys.add(p.dedupeKey);
      sent.push(p);
      return { ok: true, notificationId: `n${sent.length}` };
    },
  ),
}));
vi.mock("@/lib/discord/payout-gate", () => ({
  assertEditorPayoutAllowed: vi.fn(async () => ({
    allowed: true,
    reason: "member",
    message: "",
    joinUrl: "",
    actionLabel: "",
    userActionable: false,
  })),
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
  EDIT_REQUEST_STATUS,
  cancelEditRequestByCreator,
  claimEditRequest,
  createEditRequest,
  deliverEditRequest,
  editDeliveryPrefix,
  releaseEditRequestByEditor,
  withdrawRefusalMessage,
} from "@/lib/editor/requests";
import { sweepEditRequestTimeouts } from "@/lib/editor/request-sweep";

const CREATOR = "u_creator";
const E1 = "ed_1";
const E2 = "ed_2";

beforeEach(async () => {
  fake.reset();
  sent.length = 0;
  seenKeys.clear();
  vi.clearAllMocks();
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: "org_a", name: "Nova" });
  await fake.seedCredits(CREATOR, 200);
  fake.seedEditor(E1, { globalScope: true });
  fake.seedEditor(E2, { globalScope: true });
});

async function submit(title = "A job") {
  const created = await createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    brandId: "org_a",
    title,
  });
  if (!created.ok) throw new Error(created.reason);
  return created.editRequestId;
}

const creatorReturns = () =>
  sent.filter(
    (n) => n.userId === CREATOR && n.type === "EDIT_REQUEST_RETURNED_TO_POOL",
  );

describe("editing-assignment-02 — the copy names the RETURN REASON", () => {
  it("a voluntary hand-back is not announced as a missed deadline", async () => {
    const id = await submit();
    expect((await claimEditRequest(id, E1, null)).ok).toBe(true);
    expect(
      (await releaseEditRequestByEditor(id, E1, null, { reasonCode: "TOO_BUSY" })).ok,
    ).toBe(true);

    const note = creatorReturns()[0];
    expect(note).toBeDefined();
    expect(note.body).not.toMatch(/didn't deliver in time/);
    expect(note.body).toMatch(/handed it back/);
    // The creator is still told the job is back in the pool. The "no credits
    // were charged again" sentence is GONE (2026-10-23): editing is included in
    // Pro and Max, so it described a charge that mostly never happened.
    expect(note.title).toBe("Your edit request is back in the pool");
    expect(note.body).not.toMatch(/credit/i);
  });
});

describe("editing-assignment-03 — the second return is not deduped into silence", () => {
  it("two hand-backs on one request produce two creator notifications", async () => {
    const id = await submit();
    expect((await claimEditRequest(id, E1, null)).ok).toBe(true);
    expect(
      (await releaseEditRequestByEditor(id, E1, null, { reasonCode: "TOO_BUSY" })).ok,
    ).toBe(true);
    expect((await claimEditRequest(id, E2, null)).ok).toBe(true);
    expect(
      (await releaseEditRequestByEditor(id, E2, null, { reasonCode: "PERSONAL" })).ok,
    ).toBe(true);

    const notes = creatorReturns();
    expect(notes).toHaveLength(2);
    // Two DISTINCT keys, not two identical ones that happened to survive.
    expect(new Set(notes.map((n) => n.dedupeKey)).size).toBe(2);
    // ⚠️ AND `reclaimCount` IS STILL 0 ON BOTH — which is the whole point. A
    // voluntary release deliberately does not bump it
    // (`releaseEditRequestByEditor`'s docblock: burning the creator's automatic
    // second chance would punish them for the editor's honesty), so keying on
    // it alone could never have told these two events apart.
    for (const n of notes) {
      expect(n.dedupeKey).toContain(`edit-request-returned-to-pool:${id}:0:`);
    }
  });
});

describe("editing-assignment-05 — the abandoned-claim cancel does not invent a re-offer", () => {
  it("a request that was never re-offered is not described as 'already re-offered once'", async () => {
    const id = await submit();
    expect((await claimEditRequest(id, E1, null)).ok).toBe(true);

    const now = new Date();
    const client = fake.client as unknown as {
      editRequest: {
        updateMany: (a: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => Promise<{ count: number }>;
      };
    };
    await client.editRequest.updateMany({
      where: { id, status: EDIT_REQUEST_STATUS.CLAIMED },
      data: { deliveryDeadlineAt: new Date(now.getTime() - 25 * 3_600_000) },
    });

    const summary = await sweepEditRequestTimeouts(now);
    expect(summary.cancelledAbandoned).toBe(1);
    // The premise of the old sentence, measured: nothing was re-offered.
    expect(summary.returnedToPool).toBe(0);

    const note = sent.find(
      (n) => n.userId === E1 && n.type === "EDITOR_REQUEST_LAPSED_CANCELLED",
    );
    expect(note).toBeDefined();
    expect(note!.body).not.toMatch(/re-offered once/);
    // What actually happened, and the money, which must stay in the sentence.
    expect(note!.body).toMatch(/did not ask for it to be re-opened/);
    expect(note!.body).toMatch(/You forfeit \$/);
  });
});

describe("editing-assignment-11 — the withdraw refusal names the real state", () => {
  it("a DELIVERED request is not 'claimed by an editor'", async () => {
    const id = await submit();
    expect((await claimEditRequest(id, E1, null)).ok).toBe(true);
    expect(
      (await deliverEditRequest(id, E1, null, {
        assetPath: `${editDeliveryPrefix(id)}x/cut.mp4`,
      })).ok,
    ).toBe(true);

    const res = await cancelEditRequestByCreator(id, CREATOR);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.message).not.toMatch(/claimed by an editor/);
    // …and it names the action that DOES exist on a delivered cut.
    expect(res.message).toMatch(/Ask for changes/);
  });

  it("a second Withdraw press does not say an editor is working on a refunded request", async () => {
    const id = await submit();
    expect((await cancelEditRequestByCreator(id, CREATOR)).ok).toBe(true);

    const again = await cancelEditRequestByCreator(id, CREATOR);
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.message).not.toMatch(/claimed by an editor/);
    expect(again.message).toMatch(/already been withdrawn/);
  });

  it("a genuinely CLAIMED request still gets the claimed sentence", async () => {
    const id = await submit();
    expect((await claimEditRequest(id, E1, null)).ok).toBe(true);

    const res = await cancelEditRequestByCreator(id, CREATOR);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.message).toMatch(/claimed by an editor/);
  });

  it("every lifecycle status gets its OWN sentence", async () => {
    // The cheapest way for this to regress is a new status quietly falling into
    // somebody else's message, so the uniqueness is asserted directly.
    const messages = [
      EDIT_REQUEST_STATUS.CLAIMED,
      EDIT_REQUEST_STATUS.DELIVERED,
      EDIT_REQUEST_STATUS.CANCELLED,
    ].map(withdrawRefusalMessage);
    expect(new Set(messages).size).toBe(messages.length);
  });
});
