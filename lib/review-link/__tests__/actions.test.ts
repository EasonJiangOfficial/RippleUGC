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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mocks.handleApprovalDecision.mockResolvedValue({ success: true });
  mocks.createNotification.mockResolvedValue(undefined);
});

/** Queue the sequence of findUnique reads the happy path performs. */
function primeReads(before: string, after: string, reason: string | null = null) {
  mocks.prisma.scheduledPost.findUnique
    .mockResolvedValueOnce({
      status: before,
      rejectionReason: null,
      reviewDecidedVia: null,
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
    expect(stamp.where).toEqual({ id: POST_ID, status: "PENDING_APPROVAL" });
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
    expect(rollback.data).toEqual({
      reviewDecidedVia: null,
      reviewDecidedAt: null,
    });
  });
});

describe("idempotency — double-click, double-submit, browser retry", () => {
  it("treats a repeat approve of a link-approved post as success, not an error", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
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

  it.each(["SCHEDULED", "PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED"])(
    "is idempotent for an approved post already at %s",
    async (status) => {
      mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
        status,
        rejectionReason: null,
        reviewDecidedVia: REVIEW_DECIDED_VIA_PUBLIC_LINK,
      });
      const result = await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);
      expect(result).toEqual({ ok: true, applied: false, status: "APPROVED" });
      expect(mocks.handleApprovalDecision).not.toHaveBeenCalled();
    },
  );

  it("treats a repeat feedback submit as success", async () => {
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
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
    primeReads("PENDING_APPROVAL", "REJECTED", "nope");
    const result = await applyReviewLinkDecision(POST_ID, null, "REJECTED", "nope");
    expect(result.ok).toBe(true);
    expect(mocks.createNotification).not.toHaveBeenCalled();
  });
});
