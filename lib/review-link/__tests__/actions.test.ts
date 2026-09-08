/**
 * The anonymous decision path: reuse of the shared approval core, the
 * provenance stamp, idempotency, and the state-machine guard.
 *
 * These kill the "remove the idempotency guard" and "drop the provenance
 * stamp" mutations.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
  },
  handleApprovalDecision: vi.fn(),
  createNotification: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/messaging", () => ({
  handleApprovalDecision: mocks.handleApprovalDecision,
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: mocks.createNotification,
}));

import { applyReviewLinkDecision } from "@/lib/review-link/actions";
import { REVIEW_DECIDED_VIA_PUBLIC_LINK } from "@/lib/review-link/constants";

const POST_ID = "post-1";
const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";

beforeEach(() => {
  vi.clearAllMocks();
  // Refusal paths do not consume the queued after-read; never leak it to the next case.
  mocks.prisma.scheduledPost.findUnique.mockReset();
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mocks.handleApprovalDecision.mockResolvedValue({ success: true });
  mocks.createNotification.mockResolvedValue(undefined);
});

/** Queue the sequence of findUnique reads the happy path performs. */
function primeReads(before: string, after: string, reason: string | null = null) {
  mocks.prisma.scheduledPost.findUnique
    .mockResolvedValueOnce({
      publishTransport: null,
      status: before,
      rejectionReason: null,
      reviewDecidedVia: null,
      userId: CREATOR_ID,
    })
    .mockResolvedValueOnce({ status: after, rejectionReason: reason });
}

describe("approve — reuses the shared core, does not fork it", () => {
  it("delegates to handleApprovalDecision with the link provenance + hold flag", async () => {
    primeReads("PENDING_APPROVAL", "SCHEDULED");

    const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    expect(result).toEqual({ ok: true, applied: true, status: "APPROVED" });
    expect(mocks.handleApprovalDecision).toHaveBeenCalledTimes(1);

    const [postId, platform, decision, decidedBy, decidedByName, origin, opts] =
      mocks.handleApprovalDecision.mock.calls[0];
    expect(postId).toBe(POST_ID);
    // null platform = the ON-SITE path, which stamps EVERY pending
    // ApprovalRecord regardless of platform.
    expect(platform).toBeNull();
    expect(decision).toBe("APPROVED");
    // The actor sentinel, not a user id — ApprovalRecord.decidedBy is a plain
    // String?, mirroring markedIrrelevantBy: "BRAND".
    expect(decidedBy).toBe(REVIEW_DECIDED_VIA_PUBLIC_LINK);
    expect(decidedByName).toBe("Review link");
    expect(origin).toBeUndefined();
    // The extended pre-publish hold must be requested.
    expect(opts).toEqual({ reason: null, viaPublicLink: true });
  });

  it("stamps provenance BEFORE calling the decision core", async () => {
    primeReads("PENDING_APPROVAL", "SCHEDULED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    // Stamping after the decision would lose provenance entirely if the
    // process died in between — an approval with no record that it came from
    // an anonymous link is exactly the artefact we must never produce.
    const stamp = mocks.prisma.scheduledPost.updateMany.mock.calls[0][0];
    // UPDATED 2026-07-30: the stamp's `where` now also re-asserts every link
    // precondition atomically (cross-review TOCTOU finding) — token identity is
    // absent here only because this call omits the optional `token` argument.
    expect(stamp.where).toEqual({
      id: POST_ID,
      publishTransport: null,
      status: "PENDING_APPROVAL",
      reviewLinkRevokedAt: null,
      reviewLinkExpiresAt: { gt: expect.any(Date) },
      videoId: { not: null },
      OR: [{ autoFeedbackOverride: null }, { autoFeedbackOverride: true }],
      user: { reviewLinksDisabled: false },
    });
    expect(stamp.data.reviewDecidedVia).toBe(REVIEW_DECIDED_VIA_PUBLIC_LINK);
    expect(stamp.data.reviewDecidedAt).toBeInstanceOf(Date);
    expect(
      mocks.prisma.scheduledPost.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.handleApprovalDecision.mock.invocationCallOrder[0]);
  });

  it("notifies the brand loudly, because the actor is anonymous", async () => {
    primeReads("PENDING_APPROVAL", "SCHEDULED");
    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    expect(mocks.createNotification).toHaveBeenCalledTimes(1);
    const arg = mocks.createNotification.mock.calls[0][0];
    expect(arg.userId).toBe(BRAND_ID);
    expect(arg.title).toMatch(/public review link/i);
    // The brand must be told there is a cancel window.
    expect(arg.body).toMatch(/30 minutes/);
  });

  it("rolls the provenance stamp BACK when the decision core refuses", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "PENDING_APPROVAL",
      rejectionReason: null,
      reviewDecidedVia: null,
    });
    mocks.handleApprovalDecision.mockResolvedValue({
      success: false,
      error: "Post is already SCHEDULED",
    });

    const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    expect(result).toEqual({
      ok: false,
      status: 409,
      error: "This video is no longer awaiting review.",
    });
    // Second updateMany is the rollback — a post that stayed PENDING must not
    // be left looking like it was decided through the link.
    const rollback = mocks.prisma.scheduledPost.updateMany.mock.calls[1][0];
    // `reviewFeedback` is cleared WITH the stamp (2026-07-30). An orphaned note
    // on a row whose decision failed would be echoed back by the next public
    // GET — whose only gate is the very provenance being removed here.
    // `reviewDecidedVideoId` joined them 2026-07-31 for the same reason one
    // level down: an orphaned anchor on a row whose decision failed would make
    // the route refuse that creator's next resubmit against a verdict that was
    // never recorded.
    expect(rollback.data).toEqual({
      reviewDecidedVia: null,
      reviewDecidedAt: null,
      reviewDecidedVideoId: null,
      reviewFeedback: null,
    });
  });
});

describe("idempotency — double-click, double-submit, browser retry", () => {
  it("treats a repeat approve of a link-approved post as success, not an error", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "SCHEDULED",
      rejectionReason: null,
      reviewDecidedVia: REVIEW_DECIDED_VIA_PUBLIC_LINK,
    });

    const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    expect(result).toEqual({ ok: true, applied: false, status: "APPROVED" });
    // The decision core must NOT be called a second time — that is what stops
    // a double-click double-applying (a second publish job, a second email).
    expect(mocks.handleApprovalDecision).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  // The REPLAY property is unchanged: every post-approval status short-circuits
  // without touching the decision core, so no double-publish is possible. Only
  // the reported LABEL differs — a replay landing on a post that has since gone
  // live now reads ALREADY_PUBLISHED rather than APPROVED (see toPublicStatus).
  it.each([
    ["SCHEDULED", "APPROVED"],
    ["PUBLISHING", "APPROVED"],
    ["PUBLISHED", "ALREADY_PUBLISHED"],
    ["PARTIALLY_PUBLISHED", "ALREADY_PUBLISHED"],
  ])(
    "is idempotent for an approved post already at %s",
    async (status, expectedPublicStatus) => {
      mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
        status,
        rejectionReason: null,
        reviewDecidedVia: REVIEW_DECIDED_VIA_PUBLIC_LINK,
        userId: "creator-1",
      });
      const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);
      expect(result).toEqual({
        ok: true,
        applied: false,
        status: expectedPublicStatus,
      });
      expect(mocks.handleApprovalDecision).not.toHaveBeenCalled();
    },
  );

  it("treats a repeat feedback submit as success", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "REJECTED",
      rejectionReason: "cut the intro",
      reviewDecidedVia: REVIEW_DECIDED_VIA_PUBLIC_LINK,
    });
    const result = await applyReviewLinkDecision(
      POST_ID,
      BRAND_ID,
      "REJECTED",
      "cut the intro",
    );
    expect(result).toEqual({
      ok: true,
      applied: false,
      status: "CHANGES_REQUESTED",
    });
    expect(mocks.handleApprovalDecision).not.toHaveBeenCalled();
  });

  it("does NOT rubber-stamp a decision made by an AUTHENTICATED brand member", async () => {
    // A post approved in-app is not a replay of the link holder's own action.
    // Treating it as one would let the link take credit for a decision it did
    // not make; it must fall through to the state guard and be refused.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "SCHEDULED",
      rejectionReason: null,
      reviewDecidedVia: null,
    });
    const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);
    expect(result).toEqual({
      ok: false,
      status: 409,
      error: "This video is no longer awaiting review.",
    });
  });
});

describe("state-machine guard — ineligible states fail cleanly", () => {
  it.each([
    ["already rejected", "REJECTED"],
    ["cancelled/withdrawn", "CANCELLED"],
    ["failed", "FAILED"],
    ["a draft", "DRAFT"],
    ["already published", "PUBLISHED"],
  ])("refuses to approve %s with a clean 409", async (_label, status) => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status,
      rejectionReason: null,
      reviewDecidedVia: null,
    });

    const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    expect(result).toEqual({
      ok: false,
      status: 409,
      error: "This video is no longer awaiting review.",
    });
    // Crucially: no state was touched.
    expect(mocks.handleApprovalDecision).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("404s a post that does not exist", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce(null);
    const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);
    expect(result).toEqual({ ok: false, status: 404, error: "Not found" });
  });

  it("409s when the row moves between the read and the stamp (race)", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "PENDING_APPROVAL",
      rejectionReason: null,
      reviewDecidedVia: null,
    });
    // The compare-and-set matches nothing — someone else decided it first.
    mocks.prisma.scheduledPost.updateMany.mockResolvedValueOnce({ count: 0 });

    const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    expect(result.ok).toBe(false);
    expect(mocks.handleApprovalDecision).not.toHaveBeenCalled();
  });
});

describe("feedback — recorded through the shared reject path", () => {
  it("passes the reason to handleApprovalDecision(REJECTED)", async () => {
    primeReads("PENDING_APPROVAL", "REJECTED", "Please cut the intro.");

    const result = await applyReviewLinkDecision(
      POST_ID,
      BRAND_ID,
      "REJECTED",
      "Please cut the intro.",
    );

    expect(result).toEqual({
      ok: true,
      applied: true,
      status: "CHANGES_REQUESTED",
    });
    const [, , decision, , , , opts] = mocks.handleApprovalDecision.mock.calls[0];
    expect(decision).toBe("REJECTED");
    // rejectionReason is the single source of truth the creator UI and the
    // campaign feedback feed already read.
    expect(opts).toEqual({ reason: "Please cut the intro.", viaPublicLink: true });
  });

  it("notifies the brand about requested changes too", async () => {
    primeReads("PENDING_APPROVAL", "REJECTED", "nope");
    await applyReviewLinkDecision(POST_ID, BRAND_ID, "REJECTED", "nope");
    expect(mocks.createNotification.mock.calls[0][0].title).toMatch(
      /changes were requested/i,
    );
  });

  it("still applies the decision when there is no brand to notify", async () => {
    // REWRITTEN 2026-07-26. This used to assert `createNotification` was never
    // called at all, which was true when the brand was the only recipient. The
    // property it protects — "a missing brand must not block the decision, and
    // must not produce a notification addressed to nobody" — is unchanged and
    // asserted more precisely below. What is NEW is that the CREATOR is now
    // notified regardless, which matters most on exactly this shape of row: a
    // creator-own post has no brand, so before this the denial reached nobody's
    // bell at all.
    primeReads("PENDING_APPROVAL", "REJECTED", "nope");
    const result = await applyReviewLinkDecision(POST_ID, null, "REJECTED", "nope");
    expect(result.ok).toBe(true);

    const recipients = mocks.createNotification.mock.calls.map(
      (c) => c[0].userId,
    );
    expect(recipients).not.toContain(BRAND_ID);
    expect(recipients).not.toContain(null);
    expect(recipients).toEqual([CREATOR_ID]);
  });
});

/**
 * THE DENIAL MUST REACH THE CREATOR.
 *
 * Before this, a link denial notified the creator by EMAIL only
 * (`sendApprovalDecisionEmail`, inside handleApprovalDecision) plus an SSE
 * status flip. Nothing landed in the bell — while every other creator-facing
 * event in the codebase goes through `createNotification`. The person who made
 * this decision is anonymous and unreachable, so a denial the creator might
 * miss in an inbox is the gap that matters most.
 */
describe("deny — the creator is notified in-app, not only by email", () => {
  it("notifies the CREATOR on a reasonless deny", async () => {
    primeReads("PENDING_APPROVAL", "REJECTED", null);

    const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "REJECTED", null);

    expect(result).toEqual({ ok: true, applied: true, status: "DENIED" });

    const creatorCall = mocks.createNotification.mock.calls
      .map((c) => c[0])
      .find((a) => a.userId === CREATOR_ID);
    expect(creatorCall).toBeDefined();
    expect(creatorCall.type).toBe("BRAND_REJECTED");
    expect(creatorCall.title).toMatch(/denied/i);
    expect(creatorCall.linkUrl).toBe(`/posts/${POST_ID}`);
    // Deduped so a re-decision cannot spam the bell.
    expect(creatorCall.dedupeKey).toMatch(new RegExp(`^review-link-denied:${POST_ID}:\\d+$`));
  });

  it("notifies the CREATOR with the reason on a reasoned deny", async () => {
    primeReads("PENDING_APPROVAL", "REJECTED", "cut the intro");

    const result = await applyReviewLinkDecision(
      POST_ID,
      BRAND_ID,
      "REJECTED",
      "cut the intro",
    );

    expect(result.ok).toBe(true);
    expect((result as { status: string }).status).toBe("CHANGES_REQUESTED");

    const creatorCall = mocks.createNotification.mock.calls
      .map((c) => c[0])
      .find((a) => a.userId === CREATOR_ID);
    expect(creatorCall.title).toMatch(/changes requested/i);
    expect(creatorCall.body).toContain("cut the intro");
  });

  it("tells the BRAND a deny is a deny, not a change request", async () => {
    primeReads("PENDING_APPROVAL", "REJECTED", null);
    await applyReviewLinkDecision(POST_ID, BRAND_ID, "REJECTED", null);

    const brandCall = mocks.createNotification.mock.calls
      .map((c) => c[0])
      .find((a) => a.userId === BRAND_ID);
    expect(brandCall.type).toBe("BRAND_REJECTED");
    expect(brandCall.title).toMatch(/denied/i);
    expect(brandCall.body).toMatch(/no reason was given/i);
  });

  it("does NOT notify the creator on an APPROVE (POST_PUBLISHED already covers it)", async () => {
    primeReads("PENDING_APPROVAL", "SCHEDULED");
    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    const creatorCall = mocks.createNotification.mock.calls
      .map((c) => c[0])
      .find((a) => a.userId === CREATOR_ID);
    expect(creatorCall).toBeUndefined();
  });

  it("does NOT notify anyone on an idempotent REPLAY of a denial", async () => {
    // A retry must not re-alert either party — the decision already happened.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "REJECTED",
      rejectionReason: null,
      reviewDecidedVia: REVIEW_DECIDED_VIA_PUBLIC_LINK,
      userId: CREATOR_ID,
    });

    const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "REJECTED", null);

    expect(result).toEqual({ ok: true, applied: false, status: "DENIED" });
    expect(mocks.createNotification).not.toHaveBeenCalled();
    expect(mocks.handleApprovalDecision).not.toHaveBeenCalled();
  });

  it("does NOT notify when the shared decision core refuses", async () => {
    primeReads("PENDING_APPROVAL", "PENDING_APPROVAL");
    mocks.handleApprovalDecision.mockResolvedValue({
      success: false,
      error: "Post is already decided",
    });

    const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "REJECTED", null);

    expect(result.ok).toBe(false);
    expect(mocks.createNotification).not.toHaveBeenCalled();
  });
});

/**
 * ────────────────────────────────────────────────────────────────────────────
 * OWN-CAMPAIGN APPROVE (2026-07-30) — the R1 compensating control.
 *
 * The creator-side "Require approval" toggle puts posts on campaigns with NO
 * brand into PENDING_APPROVAL for the first time, which makes their
 * already-minted anonymous review links genuinely actionable: a holder can now
 * schedule a publish to the CREATOR'S OWN connected social accounts.
 *
 * On those rows `brandId` is null, so the "loud brand notification" — the
 * thing actions.ts names as what makes a malicious link decision survivable —
 * never fires. Nobody was being told at all. The creator must be, and the alert
 * has to point at an undo they can actually perform (the creator-scoped
 * POST /api/posts/[id]/review-link/cancel, which shipped with this branch).
 * ────────────────────────────────────────────────────────────────────────────
 */
describe("own-campaign approve — the CREATOR is alerted (R1)", () => {
  // `vi.clearAllMocks()` does NOT drain `mockResolvedValueOnce` queues, and the
  // refusal cases above leave their second (never-consumed) read queued. Reset
  // the read queue explicitly so each case below primes exactly what it needs
  // — otherwise these tests read a previous test's fixture and pass or fail for
  // the wrong reason.
  beforeEach(() => {
    mocks.prisma.scheduledPost.findUnique.mockReset();
  });

  it("notifies the creator when an anonymous link APPROVES a post with no brand", async () => {
    primeReads("PENDING_APPROVAL", "SCHEDULED");

    const result = await applyReviewLinkDecision(POST_ID, null, "APPROVED", null);

    expect(result).toEqual({ ok: true, applied: true, status: "APPROVED" });

    const creatorCall = mocks.createNotification.mock.calls
      .map((c) => c[0])
      .find((a) => a.userId === CREATOR_ID);
    expect(creatorCall).toBeDefined();
    expect(creatorCall.type).toBe("BRAND_APPROVED");
    expect(creatorCall.title).toMatch(/approved/i);
    // The 30-minute floor is the point of the alert — it must say so, and
    // point at the post where the undo lives. It used to say "Open the post to
    // cancel", which named no control that existed; it now names the one
    // `ReviewOutcomePanel` renders.
    expect(creatorCall.body).toMatch(/30 minutes/);
    expect(creatorCall.body).toMatch(/Undo approval/);
    expect(creatorCall.linkUrl).toBe(`/posts/${POST_ID}`);
    expect(creatorCall.dedupeKey).toMatch(new RegExp(`^review-link-approved:${POST_ID}:\\d+$`));
  });

  it("does NOT double-notify: with a brand present the BRAND is alerted and the creator is not", async () => {
    // The pre-existing behaviour, pinned. A brand campaign has a watcher
    // already; adding a creator bell entry for an approval that will produce a
    // POST_PUBLISHED anyway is the noise this branch deliberately avoids.
    primeReads("PENDING_APPROVAL", "SCHEDULED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    const recipients = mocks.createNotification.mock.calls.map((c) => c[0].userId);
    expect(recipients).toContain(BRAND_ID);
    expect(recipients).not.toContain(CREATOR_ID);
  });

  it("does NOT fire on an own-campaign DENY — that has its own creator notification", async () => {
    primeReads("PENDING_APPROVAL", "REJECTED", null);

    await applyReviewLinkDecision(POST_ID, null, "REJECTED", null);

    const creatorCalls = mocks.createNotification.mock.calls
      .map((c) => c[0])
      .filter((a) => a.userId === CREATOR_ID);
    // Exactly one, and it is the denial notification — not two bells for one
    // decision.
    expect(creatorCalls).toHaveLength(1);
    expect(creatorCalls[0].dedupeKey).toMatch(new RegExp(`^review-link-denied:${POST_ID}:\\d+$`));
  });

  it("does NOT fire on an idempotent REPLAY of an own-campaign approve", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "SCHEDULED",
      rejectionReason: null,
      reviewDecidedVia: REVIEW_DECIDED_VIA_PUBLIC_LINK,
      userId: CREATOR_ID,
    });

    const result = await applyReviewLinkDecision(POST_ID, null, "APPROVED", null);

    expect(result).toEqual({ ok: true, applied: false, status: "APPROVED" });
    expect(mocks.createNotification).not.toHaveBeenCalled();
  });

  it("does NOT fire when the shared decision core refuses — no alert for a publish that did not happen", async () => {
    primeReads("PENDING_APPROVAL", "PENDING_APPROVAL");
    mocks.handleApprovalDecision.mockResolvedValue({
      success: false,
      error: "Post is already decided",
    });

    const result = await applyReviewLinkDecision(POST_ID, null, "APPROVED", null);

    expect(result.ok).toBe(false);
    expect(mocks.createNotification).not.toHaveBeenCalled();
  });
});

/**
 * ────────────────────────────────────────────────────────────────────────────
 * CROSS-REVIEW FINDING 1 (confidentiality) — the stamp must ALWAYS roll back.
 *
 * The provenance stamp is written BEFORE the decision (deliberately — see
 * actions.ts). Its rollback used to be guarded on the row still being
 * PENDING_APPROVAL, which is exactly the predicate that CANNOT hold in the
 * race that matters:
 *
 *   1. anonymous feedback stamps reviewDecidedVia = PUBLIC_LINK
 *   2. an authenticated brand rejection concurrently wins the status
 *      transition and writes its own PRIVATE rejectionReason
 *   3. handleApprovalDecision fails for the public request
 *   4. the rollback matches 0 rows (status is REJECTED now, not
 *      PENDING_APPROVAL) so the PUBLIC_LINK stamp SURVIVES
 *   5. `toPublicReviewView` echoes `submittedFeedback` whenever provenance is
 *      PUBLIC_LINK -> the brand's private note is served to an anonymous
 *      holder of the link.
 *
 * So the rollback must be keyed on OUR OWN stamp, never on the status.
 * ────────────────────────────────────────────────────────────────────────────
 */
describe("provenance rollback — must not depend on the status still being PENDING_APPROVAL", () => {
  it("clears the stamp even when a concurrent brand rejection moved the row", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "PENDING_APPROVAL",
      rejectionReason: null,
      reviewDecidedVia: null,
      userId: CREATOR_ID,
    });
    // The stamp lands, then the decision fails because the brand won the race.
    mocks.handleApprovalDecision.mockResolvedValue({
      success: false,
      error: "Post is already decided",
    });

    const res = await applyReviewLinkDecision(
      POST_ID, BRAND_ID, "REJECTED", "please cut the intro",
    );
    expect(res.ok).toBe(false);

    // Find the rollback call: the one that NULLS the provenance.
    const rollback = mocks.prisma.scheduledPost.updateMany.mock.calls.find(
      (c: any) => c[0]?.data?.reviewDecidedVia === null,
    );
    expect(rollback).toBeDefined();
    // THE ASSERTION: no status predicate, or the rollback cannot fire in the
    // very race it exists for.
    expect(rollback![0].where.status).toBeUndefined();
    // It must still be scoped to our own stamp so it cannot clear a DIFFERENT
    // request's successful provenance.
    expect(rollback![0].where.reviewDecidedVia).toBe(
      REVIEW_DECIDED_VIA_PUBLIC_LINK,
    );
    expect(rollback![0].where.reviewDecidedAt).toBeInstanceOf(Date);
  });
});

/**
 * CROSS-REVIEW FINDING 2 (TOCTOU) — revocation/expiry/token identity must be
 * enforced by the DB in the authoritative write, not only by the earlier read.
 *
 * `/approve` resolves a live token, the brand then revokes it, and the stamp
 * update still lands — scheduling publication AFTER the revocation committed.
 * Folding the predicates into the `where` closes the window without adding
 * another racy pre-read.
 */
describe("the authoritative stamp re-checks the link in its WHERE clause", () => {
  it("guards on token identity, revocation and expiry", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "PENDING_APPROVAL",
      rejectionReason: null,
      reviewDecidedVia: null,
      userId: CREATOR_ID,
    });
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "SCHEDULED",
      rejectionReason: null,
    });

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null, "a".repeat(32));

    const stamp = mocks.prisma.scheduledPost.updateMany.mock.calls.find(
      (c: any) => c[0]?.data?.reviewDecidedVia === REVIEW_DECIDED_VIA_PUBLIC_LINK,
    );
    expect(stamp).toBeDefined();
    const where = stamp![0].where;
    expect(where.reviewPublicId).toBe("a".repeat(32));
    expect(where.reviewLinkRevokedAt).toBeNull();
    expect(where.reviewLinkExpiresAt).toEqual({ gt: expect.any(Date) });
    // The video must still be attached — a detached row has nothing to publish.
    expect(where.videoId).toEqual({ not: null });
  });

  it("refuses (409) when the stamp matches nothing — e.g. revoked mid-flight", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "PENDING_APPROVAL",
      rejectionReason: null,
      reviewDecidedVia: null,
      userId: CREATOR_ID,
    });
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const res = await applyReviewLinkDecision(
      POST_ID, BRAND_ID, "APPROVED", null, "b".repeat(32),
    );
    expect(res).toEqual({
      ok: false,
      status: 409,
      error: "This video is no longer awaiting review.",
    });
    // and it must NOT have gone on to apply the decision
    expect(mocks.handleApprovalDecision).not.toHaveBeenCalled();
  });
});

/**
 * ── THE COPY MUST DESCRIBE THE AFFORDANCE THAT EXISTS ─────────────────────────
 *
 * These four strings said "Open the post to cancel". Nothing in the UI called
 * the cancel endpoint, so that sentence was false for every user who read it.
 * They now name the control that ships in `ReviewOutcomePanel` ("Undo
 * approval"), and they stop short of implying the undo makes anyone whole: a
 * premium-rail approve DEBITS the creator's credits in `lib/messaging` and the
 * cancel path does not refund them.
 */
describe("the notification copy matches the affordance that actually exists", () => {
  const bodies = async () => {
    const out: string[] = [];
    for (const [brandId, note] of [
      [BRAND_ID, null],
      [BRAND_ID, "nice work"],
      [null, null],
      [null, "nice work"],
    ] as const) {
      vi.clearAllMocks();
      // Drain any `mockResolvedValueOnce` reads a previous test queued but
      // never consumed — `clearAllMocks` clears CALLS, not the once-queue, and
      // a leftover read here silently answers the wrong status.
      mocks.prisma.scheduledPost.findUnique.mockReset();
      mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
      mocks.handleApprovalDecision.mockResolvedValue({ success: true });
      primeReads("PENDING_APPROVAL", "SCHEDULED");
      await applyReviewLinkDecision(POST_ID, brandId, "APPROVED", note);
      out.push(mocks.createNotification.mock.calls[0][0].body as string);
    }
    return out;
  };

  it("names the Undo approval control instead of a cancel that was never built", async () => {
    for (const body of await bodies()) {
      expect(body).toContain('Open the post and use "Undo approval" to stop it');
      expect(body).not.toContain("Open the post to cancel");
    }
  });

  it("does not imply the undo refunds the creator's credits", async () => {
    for (const body of await bodies()) {
      expect(body).toMatch(/does not refund credits already spent/i);
    }
  });

  it("still states the 30-minute window", async () => {
    for (const body of await bodies()) {
      expect(body).toContain("It publishes in 30 minutes.");
    }
  });
});
