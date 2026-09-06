/**
 * THE MARKETPLACE EMAIL SEND LAYER — lib/editor/request-emails.ts.
 *
 * ═══ NO PROVIDER IS REACHABLE FROM THIS FILE ═══════════════════════════════
 * The real `enqueueEmail` runs against the fake Prisma's `emailOutbox` delegate,
 * whose `messageKey` unique is REAL (a duplicate throws P2002, the shape
 * `enqueueEmail` matches). `lib/email/direct-send.ts` — the only module that
 * talks to Resend/SES — is never imported by anything in this graph: the outbox
 * is a WRITE, and `worker/email-outbox.ts` is the only thing that drains it.
 *
 * ═══ WHAT IS ASSERTED, AND WHY IT IS NOT VACUOUS ═══════════════════════════
 * Assertions are about OUTBOX ROWS, not spy counts. That is what makes the
 * idempotency test real: it re-runs the same send and asserts the store still
 * holds ONE row with ONE key — which is the property a retried BullMQ job
 * actually depends on, and which a `toHaveBeenCalledTimes(1)` could not tell
 * you (the second call DOES happen; it must be absorbed).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));

import {
  resolveMailableUser,
  sendCreatorPostHeldEmail,
  sendCreatorRequestCancelledEmail,
  sendCreatorRequestClaimedEmail,
  sendCreatorRequestDeliveredEmail,
  sendEditorClaimReturnedEmail,
  sendEditorClaimConfirmedEmail,
  sendEditorJobAvailableEmail,
} from "@/lib/editor/request-emails";
import { EDIT_REQUEST_STATUS } from "@/lib/editor/requests";
import { buildCreatorPostHeldEmail } from "@/lib/email/editor-marketplace";
import { EDITOR_HOLD_OPEN_REQUEST_LABEL } from "@/lib/posts/editor-hold";

const CREATOR = "u_creator";
const EDITOR = "ed_1";
const REQ = "er_1";
const HOUR = 3_600_000;

function seedRequest(over: Record<string, unknown> = {}) {
  fake.editRequests.set(REQ, {
    id: REQ,
    creatorUserId: CREATOR,
    brandId: null,
    campaignId: null,
    referenceVideoId: "ref",
    referenceVideoType: null,
    referenceVideoSnapshot: null,
    title: "Gym bag essentials",
    caption: null,
    notes: null,
    status: EDIT_REQUEST_STATUS.CLAIMED,
    editorUserId: EDITOR,
    claimedAt: new Date(),
    deliveredAt: null,
    cancelledAt: null,
    cancelReason: null,
    deliveredAssetPath: null,
    deliveryNote: null,
    reclaimCount: 0,
    creditsCharged: 4,
    claimDeadlineAt: new Date(Date.now() + 24 * HOUR),
    deliveryDeadlineAt: new Date("2026-08-11T12:00:00Z"),
    refundedAt: null,
    scheduledPostId: null,
    autoEdit: false,
    autoEditStage: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  } as never);
}

const rows = () => [...fake.outbox.values()];

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
  fake.seedUser({ id: CREATOR, name: "Nova Fitness", email: "nova@example.test" });
  fake.seedUser({ id: EDITOR, name: "Sam Rivera", email: "sam@example.test" });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("recipient resolution", () => {
  it("normalises the address so the suppression lookup can ever match", () => {
    fake.seedUser({ id: "u_mixed", email: "Foo@Bar.TEST", name: "Foo" });
    return expect(resolveMailableUser("u_mixed")).resolves.toEqual({
      email: "foo@bar.test",
      name: "Foo",
    });
  });

  it("refuses a user with NO address", async () => {
    fake.seedUser({ id: "u_none", email: null });
    expect(await resolveMailableUser("u_none")).toBeNull();
  });

  it("⚠️ refuses a BOUNCED address, before the outbox — not after", async () => {
    fake.seedUser({
      id: "u_bounced",
      email: "b@example.test",
      emailDeliveryStatus: "bounced",
    });
    expect(await resolveMailableUser("u_bounced")).toBeNull();
  });

  it("refuses a COMPLAINED address", async () => {
    fake.seedUser({
      id: "u_spam",
      email: "s@example.test",
      emailDeliveryStatus: "complained",
    });
    expect(await resolveMailableUser("u_spam")).toBeNull();
  });

  it("a NULL delivery status is fine — that is the pre-webhook default, not a suppression", async () => {
    fake.seedUser({ id: "u_new", email: "n@example.test", emailDeliveryStatus: null });
    expect(await resolveMailableUser("u_new")).not.toBeNull();
  });

  it("a suppressed recipient produces NO outbox row at all", async () => {
    seedRequest();
    fake.users.get(EDITOR)!.emailDeliveryStatus = "bounced";
    const res = await sendEditorClaimConfirmedEmail({
      editRequestId: REQ,
      editorUserId: EDITOR,
      activeClaims: 1,
      maxActiveClaims: 6,
      marketplacePath: "/editor/marketplace",
    });
    // Reaching the outbox would produce a FAILED row and an
    // EMAIL_RECIPIENT_REJECTED alert on EVERY event — noise that says nothing.
    expect(res).toEqual({ sent: false, reason: "NO_RECIPIENT" });
    expect(rows()).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("idempotency — a retried job must not send twice", () => {
  it("the same delivery send twice yields ONE outbox row", async () => {
    seedRequest({ status: EDIT_REQUEST_STATUS.DELIVERED, deliveredAt: new Date() });

    const first = await sendCreatorRequestDeliveredEmail({
      editRequestId: REQ,
      linkPath: "/posts/create?tab=planner",
    });
    const second = await sendCreatorRequestDeliveredEmail({
      editRequestId: REQ,
      linkPath: "/posts/create?tab=planner",
    });

    expect(first).toEqual({ sent: true, deduped: false });
    // The SECOND call really happened and was ABSORBED — that is the property,
    // and it is invisible to a call-count assertion.
    expect(second).toEqual({ sent: true, deduped: true });
    expect(rows()).toHaveLength(1);
    // ⚠️ THE KEY CARRIES THE REVISION ROUND — it used to be request-scoped on
    // the reasoning "delivery is terminal", which it is not: revisions are
    // unlimited and free, so the SAME request is delivered again after every
    // change the creator asks for and a request-scoped key swallowed every
    // re-delivery. This suite's fake reports no revisions, so the round is 0;
    // the two-round behaviour is driven end-to-end against a real database by
    // __tests__/qa/discord-notifications/dn-06-second-delivery-is-deduped-into-silence.test.ts.
    // The property THIS test owns — a RETRY of one delivery is absorbed — is
    // unchanged.
    expect([...fake.outbox.keys()]).toEqual([`creator-request-delivered:${REQ}:0`]);
  });

  it("the post-hold key carries the GATE, so a DIFFERENT gate is a new message", async () => {
    const send = (gate: string) =>
      sendCreatorPostHeldEmail({
        scheduledPostId: "sp_1",
        creatorUserId: CREATOR,
        gate,
        gateLabel: `Waiting on ${gate}`,
        gateExplanation: "…",
        linkPath: "/posts/sp_1",
      });

    await send("EDIT_DELIVERED");
    await send("EDIT_DELIVERED"); // same gate, re-evaluated on the next tick
    await send("APPROVAL");

    // Bounded at one message per (post, gate): the hold is re-checked on every
    // sweep tick, so a per-post key would announce the first blocker and then go
    // silent forever — including when the blocker CHANGES, which is exactly when
    // a new message is informative.
    expect(rows()).toHaveLength(2);
  });

  it("a re-claim after a return-to-pool is a NEW confirmation, not a deduped repeat", async () => {
    seedRequest({ deliveryDeadlineAt: new Date("2026-08-11T12:00:00Z") });
    await sendEditorClaimConfirmedEmail({
      editRequestId: REQ,
      editorUserId: EDITOR,
      activeClaims: 1,
      maxActiveClaims: 6,
      marketplacePath: "/editor/marketplace",
    });

    // The sweep returned it, the SAME editor claimed it again. The delivery
    // deadline is reset on every fresh claim, which is what distinguishes the
    // two events — a bare (request, editor) key would swallow the second.
    fake.editRequests.get(REQ)!.deliveryDeadlineAt = new Date("2026-08-15T12:00:00Z");
    await sendEditorClaimConfirmedEmail({
      editRequestId: REQ,
      editorUserId: EDITOR,
      activeClaims: 2,
      maxActiveClaims: 6,
      marketplacePath: "/editor/marketplace",
    });

    expect(rows()).toHaveLength(2);
  });

  it("the editor's 'claim expired' key carries the deadline that expired", async () => {
    const send = (stamp: number) =>
      sendEditorClaimReturnedEmail({
        editRequestId: REQ,
        editorUserId: EDITOR,
        title: "A cut",
        cancelled: false,
        reclaimStamp: stamp,
        marketplacePath: "/editor/marketplace",
      });
    await send(1000);
    await send(1000);
    await send(2000);
    // Claim → lose → re-claim → lose again is TWO events for one (request,
    // editor) pair, and both must be delivered.
    expect(rows()).toHaveLength(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the join that carries the creator's scheduled time", () => {
  it("puts the creator's post time in the CLAIM email when there is a planner row", async () => {
    fake.seedScheduledPost("sp_1", new Date("2026-08-09T09:00:00Z"));
    seedRequest({ scheduledPostId: "sp_1" });

    await sendCreatorRequestClaimedEmail({
      editRequestId: REQ,
      linkPath: "/posts/create?tab=planner&post=sp_1",
      now: new Date("2026-08-08T12:00:00Z"),
    });

    const html = String(rows()[0].htmlBody);
    // Both clocks known and the SCHEDULE is the earlier one ⇒ it binds.
    expect(html).toMatch(/sooner than your/i);
    expect(html).toContain("09:00 UTC");
  });

  it("says 'has not scheduled' when the request has NO planner row — the common case", async () => {
    seedRequest({ scheduledPostId: null });
    await sendCreatorRequestClaimedEmail({ editRequestId: REQ, linkPath: "/p" });
    expect(String(rows()[0].htmlBody)).toMatch(/has not scheduled a post time/i);
  });

  it("a planner row DELETED after the fact (SetNull) degrades to the same honest sentence", async () => {
    // `onDelete: SetNull` — the request survives, the link does not.
    seedRequest({ scheduledPostId: "sp_gone" });
    await sendCreatorRequestClaimedEmail({ editRequestId: REQ, linkPath: "/p" });
    expect(String(rows()[0].htmlBody)).toMatch(/has not scheduled a post time/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⚠️ EMAIL CAN NEVER BREAK A CLAIM, A DELIVERY, OR A CREATOR'S REQUEST", () => {
  it("a thrown outbox write is absorbed and reported, never propagated", async () => {
    seedRequest();
    const real = fake.mutable.emailOutbox.create;
    fake.mutable.emailOutbox.create = async () => {
      throw new Error("outbox is on fire");
    };
    try {
      const res = await sendCreatorRequestDeliveredEmail({
        editRequestId: REQ,
        linkPath: "/p",
      });
      expect(res).toEqual({ sent: false, reason: "ERROR" });
    } finally {
      fake.mutable.emailOutbox.create = real;
    }
  });

  it("a thrown RECIPIENT read is absorbed too", async () => {
    seedRequest();
    const real = fake.mutable.user.findUnique;
    fake.mutable.user.findUnique = async () => {
      throw new Error("db down");
    };
    try {
      const res = await sendCreatorRequestCancelledEmail({
        editRequestId: REQ,
        creatorUserId: CREATOR,
        title: "T",
        refundedCredits: 4,
        cause: "CLAIM_TIMEOUT",
        linkPath: "/p",
      });
      expect(res).toEqual({ sent: false, reason: "ERROR" });
    } finally {
      fake.mutable.user.findUnique = real;
    }
  });

  it("a request that no longer exists is NOT_FOUND, not a throw and not a phantom email", async () => {
    const res = await sendCreatorRequestDeliveredEmail({
      editRequestId: "er_gone",
      linkPath: "/p",
    });
    expect(res).toEqual({ sent: false, reason: "NOT_FOUND" });
    expect(rows()).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("cost attribution", () => {
  it("the EDITOR's claim is charged to the editor, not to the creator who receives it", async () => {
    seedRequest();
    await sendCreatorRequestClaimedEmail({ editRequestId: REQ, linkPath: "/p" });
    // lib/email/outbox.ts's contract: costOwnerUserId is the user whose ACTION
    // incurred the send, which is deliberately not always the recipient.
    expect(rows()[0].costOwnerUserId).toBe(EDITOR);
    expect(rows()[0].to).toBe("nova@example.test");
  });

  it("falls back to the creator when the row has lost its editor", async () => {
    seedRequest({ editorUserId: null });
    await sendCreatorRequestClaimedEmail({ editRequestId: REQ, linkPath: "/p" });
    // Never `null` — an unattributed row meters as system:email-unattributed and
    // the cost dashboard loses the feature entirely.
    expect(rows()[0].costOwnerUserId).toBe(CREATOR);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// sendEditorJobAvailableEmail — owner 2026-08-14: "an email for every job",
// "make it opt out". THE ONE editor-facing send in this file gated on
// `EditorProfile.emailOnNewJobs` — every other one (claim confirmed, claim
// returned) is about work the editor already holds and cannot opt out of.
// ═══════════════════════════════════════════════════════════════════════════
describe("sendEditorJobAvailableEmail", () => {
  beforeEach(() => {
    seedRequest({ status: EDIT_REQUEST_STATUS.AVAILABLE, editorUserId: null });
  });

  it("sends when the editor is opted in (the column default)", async () => {
    fake.seedEditor(EDITOR, { globalScope: true, emailOnNewJobs: true });

    const res = await sendEditorJobAvailableEmail({
      editRequestId: REQ,
      editorUserId: EDITOR,
      marketplacePath: "/editor/marketplace",
    });
    expect(res).toEqual({ sent: true, deduped: false });
    expect(rows()).toHaveLength(1);
    expect(rows()[0].to).toBe("sam@example.test");
  });

  it("⚠️ an editor with emailOnNewJobs=false gets NOTHING — the opt-out", async () => {
    fake.seedEditor(EDITOR, { globalScope: true, emailOnNewJobs: false });

    const res = await sendEditorJobAvailableEmail({
      editRequestId: REQ,
      editorUserId: EDITOR,
      marketplacePath: "/editor/marketplace",
    });
    expect(res).toEqual({ sent: false, reason: "OPTED_OUT" });
    expect(rows()).toHaveLength(0);
  });

  it("an editor with NO EditorProfile at all is refused, not upgraded to opted-in", async () => {
    const res = await sendEditorJobAvailableEmail({
      editRequestId: REQ,
      editorUserId: "ed_no_profile",
      marketplacePath: "/editor/marketplace",
    });
    expect(res).toEqual({ sent: false, reason: "OPTED_OUT" });
    expect(rows()).toHaveLength(0);
  });

  it("═══ IDEMPOTENCY: the SAME (job, editor) pair sent twice — including a simulated retry — yields ONE outbox row", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });

    const send = () =>
      sendEditorJobAvailableEmail({
        editRequestId: REQ,
        editorUserId: EDITOR,
        marketplacePath: "/editor/marketplace",
      });

    const first = await send();
    // Simulates a worker retry (a rejected tick promise re-run, or two
    // overlapping ticks both scanning the still-AVAILABLE job).
    const second = await send();

    expect(first).toEqual({ sent: true, deduped: false });
    expect(second).toEqual({ sent: true, deduped: true });
    expect(rows()).toHaveLength(1);
    expect([...fake.outbox.keys()]).toEqual([`editor-job-available:${REQ}:${EDITOR}`]);
  });

  it("a DIFFERENT editor for the SAME job is a separate email, not deduped", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    fake.seedEditor("ed_2", { globalScope: true });
    fake.seedUser({ id: "ed_2", name: "Kai", email: "kai@example.test" });

    await sendEditorJobAvailableEmail({
      editRequestId: REQ,
      editorUserId: EDITOR,
      marketplacePath: "/editor/marketplace",
    });
    await sendEditorJobAvailableEmail({
      editRequestId: REQ,
      editorUserId: "ed_2",
      marketplacePath: "/editor/marketplace",
    });

    expect(rows()).toHaveLength(2);
  });

  it("an unmailable editor is refused, not silently upgraded to sent", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    fake.users.get(EDITOR)!.email = null;

    const res = await sendEditorJobAvailableEmail({
      editRequestId: REQ,
      editorUserId: EDITOR,
      marketplacePath: "/editor/marketplace",
    });
    expect(res).toEqual({ sent: false, reason: "NO_RECIPIENT" });
    expect(rows()).toHaveLength(0);
  });

  it("a request that no longer exists is NOT_FOUND, never a phantom email", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    const res = await sendEditorJobAvailableEmail({
      editRequestId: "er_gone",
      editorUserId: EDITOR,
      marketplacePath: "/editor/marketplace",
    });
    expect(res).toEqual({ sent: false, reason: "NOT_FOUND" });
    expect(rows()).toHaveLength(0);
  });

  it("costs the send to the CREATOR whose job caused it, not to the recipient editor", async () => {
    fake.seedEditor(EDITOR, { globalScope: true });
    await sendEditorJobAvailableEmail({
      editRequestId: REQ,
      editorUserId: EDITOR,
      marketplacePath: "/editor/marketplace",
    });
    expect(rows()[0].costOwnerUserId).toBe(CREATOR);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE HOLD EMAIL KEEPS THE BRAND NAME CAPITALISED (review 2026-09-05)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * `buildCreatorPostHeldEmail` reused the Title-Case gate label mid-sentence and
 * ran it through `.toLowerCase()`. That was safe for exactly as long as every
 * hold label was made of common nouns ("Waiting on the editor", "Waiting on
 * approval"). editing-assignment-14 added the first label carrying a PROPER
 * NOUN, and the MEASURED output became:
 *
 *   subject   "Post on hold: waiting on ripple editors"
 *   body      "…didn't go out, because waiting on ripple editors."
 *
 * — Ripple's own transactional email lower-casing Ripple's name, on the primary
 * creator-facing channel for a hold. `lib/posts/editor-hold.ts` had already
 * written the rule for the in-app title ("A LITERAL, not `label.toLowerCase()`
 * — that would print 'ripple'"); the email is where it was not applied.
 *
 * The fix lowers only the FIRST character, so the three pre-existing labels are
 * byte-identical to before.
 */
describe("buildCreatorPostHeldEmail — mid-sentence, not lower-cased", () => {
  const held = (gateLabel: string) =>
    buildCreatorPostHeldEmail({
      creatorName: "Eason",
      gateLabel,
      gateExplanation: "Explanation.",
      linkPath: "/posts/sp_1",
    });

  it("keeps a proper noun inside the label", () => {
    const mail = held(EDITOR_HOLD_OPEN_REQUEST_LABEL);
    expect(mail.subject).toBe("Post on hold: waiting on Ripple editors");
    expect(mail.html).toContain("waiting on Ripple editors");
    // The regression, stated as the reviewer measured it.
    expect(mail.subject).not.toMatch(/\bripple\b/);
    expect(mail.html).not.toMatch(/\bripple\b/);
  });

  it("still lower-cases the leading word of an ordinary label", () => {
    // UNCHANGED behaviour for every label that existed before — the whole
    // reason the template lower-cased at all.
    const mail = held("Waiting on the editor");
    expect(mail.subject).toBe("Post on hold: waiting on the editor");
    expect(mail.html).toContain("waiting on the editor");
  });

  it("does not throw on an empty label", () => {
    expect(held("").subject).toBe("Post on hold: ");
  });
});
