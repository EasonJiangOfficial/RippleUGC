/**
 * FEEDBACK IS ORTHOGONAL TO THE DECISION (owner, 2026-07-30).
 *
 * All four combinations must work — approve/deny x note/no-note — and the two
 * columns must stay in their lanes:
 *
 *   `reviewFeedback`  decision-agnostic; written on BOTH decisions.
 *   `rejectionReason` denial-only; MUST stay null on an approve, because five
 *                     independent consumers read a non-null value as "this post
 *                     was rejected, and here is why" (chief among them
 *                     /api/campaigns/[id]/feedback, which filters on it).
 *
 * The mutation these kill: making `reviewFeedback` conditional on the decision
 * (the old coupling), or routing an approval's note into `rejectionReason`.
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

const POST_ID = "post-1";
const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mocks.handleApprovalDecision.mockResolvedValue({ success: true });
  mocks.createNotification.mockResolvedValue(undefined);
});

function primeReads(after: string, reason: string | null = null) {
  mocks.prisma.scheduledPost.findUnique
    .mockResolvedValueOnce({
      publishTransport: null,
      status: "PENDING_APPROVAL",
      rejectionReason: null,
      reviewDecidedVia: null,
      userId: CREATOR_ID,
    })
    .mockResolvedValueOnce({ status: after, rejectionReason: reason });
}

/** The provenance stamp is the FIRST updateMany the module performs. */
function stampData() {
  return mocks.prisma.scheduledPost.updateMany.mock.calls[0][0].data;
}

/** Options handed to the shared core — carries the reject reason, if any. */
function coreOpts() {
  return mocks.handleApprovalDecision.mock.calls[0][6];
}

describe("APPROVE with feedback", () => {
  it("records the approval AND stores the note on reviewFeedback", async () => {
    primeReads("SCHEDULED");

    const result = await applyReviewLinkDecision(
      POST_ID,
      BRAND_ID,
      "APPROVED",
      "Loved it — tighten the intro next time.",
    );

    expect(result).toEqual({ ok: true, applied: true, status: "APPROVED" });
    expect(stampData().reviewFeedback).toBe(
      "Loved it — tighten the intro next time.",
    );
  });

  it("NEVER routes an approval's note into rejectionReason", async () => {
    primeReads("SCHEDULED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", "nice work");

    // The core is the only writer of `rejectionReason`, and it must be told
    // there is no reason. A non-null value here would file an APPROVED post
    // into the campaign rejection feed.
    expect(coreOpts().reason).toBeNull();
    expect(stampData().rejectionReason).toBeUndefined();
  });

  it("is still a normal approval — the decision is unchanged by the note", async () => {
    primeReads("SCHEDULED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", "a note");

    expect(mocks.handleApprovalDecision).toHaveBeenCalledTimes(1);
    expect(mocks.handleApprovalDecision.mock.calls[0][2]).toBe("APPROVED");
    expect(coreOpts().viaPublicLink).toBe(true);
  });
});

describe("APPROVE without feedback", () => {
  it("approves and writes a NULL note — never an empty string", async () => {
    primeReads("SCHEDULED");

    const result = await applyReviewLinkDecision(
      POST_ID,
      BRAND_ID,
      "APPROVED",
      null,
    );

    expect(result.ok).toBe(true);
    // Null, not "". An empty string is truthy enough downstream to render an
    // empty feedback panel on the creator's screen.
    expect(stampData().reviewFeedback).toBeNull();
  });

  it("normalizes a whitespace-only note to null (no empty feedback UI)", async () => {
    primeReads("SCHEDULED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", "   \n  ");

    expect(stampData().reviewFeedback).toBeNull();
  });
});

describe("DENY with feedback", () => {
  it("stores the note on BOTH reviewFeedback and (via the core) rejectionReason", async () => {
    primeReads("REJECTED", "Re-shoot in landscape");

    const result = await applyReviewLinkDecision(
      POST_ID,
      BRAND_ID,
      "REJECTED",
      "Re-shoot in landscape",
    );

    expect(result.status).toBe("CHANGES_REQUESTED");
    expect(stampData().reviewFeedback).toBe("Re-shoot in landscape");
    // rejectionReason keeps flowing through the shared core untouched — that is
    // what keeps the campaign feedback feed, the decision email and the
    // CHANGES_REQUESTED public status working byte-for-byte.
    expect(coreOpts().reason).toBe("Re-shoot in landscape");
  });
});

describe("DENY without feedback", () => {
  it("denies with a null note and a null reason", async () => {
    primeReads("REJECTED", null);

    const result = await applyReviewLinkDecision(
      POST_ID,
      BRAND_ID,
      "REJECTED",
      null,
    );

    expect(result.status).toBe("DENIED");
    expect(stampData().reviewFeedback).toBeNull();
    expect(coreOpts().reason).toBeNull();
  });
});

describe("the note is bounded and stamped atomically", () => {
  it("clamps to the same 1000 chars every other reviewer-text surface allows", async () => {
    primeReads("SCHEDULED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", "x".repeat(5000));

    expect(stampData().reviewFeedback).toHaveLength(1000);
  });

  it("rides in the SAME statement as the provenance, under the same preconditions", async () => {
    primeReads("SCHEDULED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", "note", "tok");

    const stamp = mocks.prisma.scheduledPost.updateMany.mock.calls[0][0];
    // One write, carrying all three — so a revoked/expired/rotated link cannot
    // leave a note behind even if it loses the decision race.
    expect(stamp.data.reviewFeedback).toBe("note");
    expect(stamp.data.reviewDecidedVia).toBe("PUBLIC_LINK");
    expect(stamp.where.reviewPublicId).toBe("tok");
    expect(stamp.where.reviewLinkRevokedAt).toBeNull();
  });
});
