/**
 * The "Accepted" tag must be backed by a RECORDED decision — #1173's rule,
 * applied to the creator's surfaces.
 *
 * The mutation these exist to kill is the obvious one: making ACCEPTED fall out
 * of `status === "SCHEDULED"`. Most posts reach SCHEDULED with no approval gate
 * in front of them at all, so that would tell creators a reviewer signed off on
 * work nobody looked at — exactly the claim #1173 deleted from the public page.
 */
import { describe, it, expect } from "vitest";
import {
  recordedReviewDecision,
  reviewerFeedbackFor,
} from "@/lib/review-link/decision-record";

describe("ACCEPTED requires a decision on file", () => {
  it("returns null for a post that merely reached SCHEDULED — THE #1173 RULE", () => {
    expect(
      recordedReviewDecision({
        status: "SCHEDULED",
        reviewDecidedVia: null,
        reviewDecidedAt: null,
        approvalDecision: null,
      }),
    ).toBeNull();
  });

  it("returns null for PUBLISHED with no decision — a shipped post is not an approved one", () => {
    expect(
      recordedReviewDecision({
        status: "PUBLISHED",
        reviewDecidedVia: null,
        reviewDecidedAt: null,
      }),
    ).toBeNull();
  });

  it("ACCEPTS on a PUBLIC_LINK stamp + an approved-and-moving status", () => {
    expect(
      recordedReviewDecision({
        status: "SCHEDULED",
        reviewDecidedVia: "PUBLIC_LINK",
        reviewDecidedAt: "2026-07-30T10:00:00.000Z",
      }),
    ).toBe("ACCEPTED");
  });

  it("ACCEPTS on a stamped APPROVED ApprovalRecord", () => {
    expect(
      recordedReviewDecision({
        status: "SCHEDULED",
        reviewDecidedVia: null,
        reviewDecidedAt: null,
        approvalDecision: {
          status: "APPROVED",
          decidedByName: "Dana",
          decidedAt: "2026-07-30T10:00:00.000Z",
        },
      }),
    ).toBe("ACCEPTED");
  });

  it("refuses a provenance stamp with no timestamp — half a record is not a record", () => {
    expect(
      recordedReviewDecision({
        status: "SCHEDULED",
        reviewDecidedVia: "PUBLIC_LINK",
        reviewDecidedAt: null,
      }),
    ).toBeNull();
  });

  it("refuses an unknown provenance value", () => {
    expect(
      recordedReviewDecision({
        status: "SCHEDULED",
        reviewDecidedVia: "SOMETHING_ELSE",
        reviewDecidedAt: "2026-07-30T10:00:00.000Z",
      }),
    ).toBeNull();
  });

  it("does NOT report ACCEPTED once a resubmit sent the row back to PENDING_APPROVAL", () => {
    // Belt-and-braces: the PATCH clears the stamp on resubmit, so this shape
    // should not occur. If it ever does, under-claim rather than over-claim.
    expect(
      recordedReviewDecision({
        status: "PENDING_APPROVAL",
        reviewDecidedVia: "PUBLIC_LINK",
        reviewDecidedAt: "2026-07-30T10:00:00.000Z",
      }),
    ).toBeNull();
  });

  it("does not attribute a stale APPROVED record to a now-REJECTED post", () => {
    expect(
      recordedReviewDecision({
        status: "REJECTED",
        reviewDecidedVia: null,
        reviewDecidedAt: null,
        approvalDecision: {
          status: "APPROVED",
          decidedByName: "Dana",
          decidedAt: "2026-07-01T10:00:00.000Z",
        },
      }),
    ).toBeNull();
  });
});

describe("DENIED", () => {
  it("reports DENIED for a REJECTED post with a link stamp", () => {
    expect(
      recordedReviewDecision({
        status: "REJECTED",
        reviewDecidedVia: "PUBLIC_LINK",
        reviewDecidedAt: "2026-07-30T10:00:00.000Z",
      }),
    ).toBe("DENIED");
  });

  it("reports DENIED for a REJECTED post with a rejected ApprovalRecord", () => {
    expect(
      recordedReviewDecision({
        status: "REJECTED",
        reviewDecidedVia: null,
        reviewDecidedAt: null,
        approvalDecision: {
          status: "REJECTED",
          decidedByName: "Dana",
          decidedAt: "2026-07-30T10:00:00.000Z",
        },
      }),
    ).toBe("DENIED");
  });
});

describe("reviewerFeedbackFor", () => {
  it("prefers the decision-agnostic column", () => {
    expect(
      reviewerFeedbackFor({
        status: "REJECTED",
        reviewFeedback: "new note",
        rejectionReason: "old note",
      }),
    ).toBe("new note");
  });

  it("falls back to rejectionReason on a DENIAL (rows denied before the column existed)", () => {
    expect(
      reviewerFeedbackFor({
        status: "REJECTED",
        reviewFeedback: null,
        rejectionReason: "cut the intro",
      }),
    ).toBe("cut the intro");
  });

  it("does NOT fall back to rejectionReason on an APPROVED post", () => {
    // A lingering reason on an approved row is feedback from a PREVIOUS cycle.
    expect(
      reviewerFeedbackFor({
        status: "SCHEDULED",
        reviewFeedback: null,
        rejectionReason: "stale from the last reject",
      }),
    ).toBeNull();
  });

  it("treats whitespace-only text as no feedback", () => {
    expect(
      reviewerFeedbackFor({
        status: "REJECTED",
        reviewFeedback: "   ",
        rejectionReason: null,
      }),
    ).toBeNull();
  });
});
