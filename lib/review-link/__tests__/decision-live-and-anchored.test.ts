/**
 * The anonymous decision, LIVE and ANCHORED — the two things it did not do.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * D1 — "it updated but not instantly when the reviewer denied it" (owner,
 * 2026-07-31). This module never published to the post's Redis channel at all.
 * `GET /api/posts/[id]/events` does nothing but relay `post-events:<id>`, so
 * with no publisher there was nothing to relay and the creator's screen only
 * caught up on a manual reload. (The other half — the slide-out not even
 * OPENING the stream for a post at PENDING_APPROVAL — is covered in
 * components/posts/__tests__/planner-slideout-review-outcome.test.tsx.)
 *
 * D3/D4 — the decision recorded THAT it happened (`reviewDecidedVia`) and WHEN
 * (`reviewDecidedAt`) but never WHAT IT WAS ABOUT. `reviewDecidedVideoId` is
 * that missing fact, and it is what lets the route refuse a resubmit of the
 * identical cut and re-hold an approved post whose video was swapped.
 * ────────────────────────────────────────────────────────────────────────────
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
  },
  handleApprovalDecision: vi.fn(),
  createNotification: vi.fn(),
  publishPostEvent: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/messaging", () => ({
  handleApprovalDecision: mocks.handleApprovalDecision,
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: mocks.createNotification,
}));
// Per-file, so the call is assertable — the global backstop in vitest.setup.ts
// is a bare stub with no spy on it.
vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: mocks.publishPostEvent,
  getPublisher: () => ({}),
  createSubscriber: () => ({}),
}));

import { applyReviewLinkDecision } from "@/lib/review-link/actions";
import { REVIEW_DECIDED_VIA_PUBLIC_LINK } from "@/lib/review-link/constants";

const POST_ID = "post-1";
const BRAND_ID = "brand-1";
const CREATOR_ID = "creator-1";
const VIDEO_ID = "vid-live";

beforeEach(() => {
  vi.clearAllMocks();
  // `clearAllMocks` clears CALLS, not the `mockResolvedValueOnce` QUEUE. Two
  // tests below deliberately consume fewer reads than the happy path queues
  // (a replay returns early; a refusal never reaches the `after` read), so a
  // leftover queued value would silently shift every subsequent test's reads by
  // one — the exact shape of a suite that asserts nothing real.
  mocks.prisma.scheduledPost.findUnique.mockReset();
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mocks.handleApprovalDecision.mockResolvedValue({ success: true });
  mocks.createNotification.mockResolvedValue(undefined);
  mocks.publishPostEvent.mockReturnValue(undefined);
});

/** The two findUnique reads the happy path performs, in order. */
function primeReads(
  before: string,
  after: string,
  over: { videoId?: string | null; reviewDecidedVia?: string | null } = {},
) {
  mocks.prisma.scheduledPost.findUnique
    .mockResolvedValueOnce({
      publishTransport: null,
      status: before,
      rejectionReason: null,
      reviewDecidedVia: over.reviewDecidedVia ?? null,
      userId: CREATOR_ID,
      videoId: over.videoId === undefined ? VIDEO_ID : over.videoId,
    })
    .mockResolvedValueOnce({ status: after, rejectionReason: null });
}

/** The single stamp `updateMany` (call 0) — its where and its data. */
function stampCall(): { where: Record<string, unknown>; data: Record<string, unknown> } {
  return mocks.prisma.scheduledPost.updateMany.mock.calls[0][0];
}

// ─────────────────────────────────────────────────────────────────────────────
// D1 — the decision reaches the creator's open stream
// ─────────────────────────────────────────────────────────────────────────────

describe("D1 — the decision is published to the post's live channel", () => {
  it("publishes exactly once on a DENIAL, with the landed status", async () => {
    primeReads("PENDING_APPROVAL", "REJECTED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "REJECTED", "Redo the hook");

    expect(mocks.publishPostEvent).toHaveBeenCalledTimes(1);
    expect(mocks.publishPostEvent).toHaveBeenCalledWith(POST_ID, {
      status: "REJECTED",
    });
  });

  it("publishes exactly once on an APPROVAL too", async () => {
    primeReads("PENDING_APPROVAL", "SCHEDULED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    expect(mocks.publishPostEvent).toHaveBeenCalledTimes(1);
    expect(mocks.publishPostEvent).toHaveBeenCalledWith(POST_ID, {
      status: "SCHEDULED",
    });
  });

  it("publishes only AFTER the decision core has committed it", async () => {
    primeReads("PENDING_APPROVAL", "REJECTED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "REJECTED", null);

    // Announcing a status the core has not written yet would push a lie to
    // every open stream and then have to take it back.
    expect(
      mocks.handleApprovalDecision.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.publishPostEvent.mock.invocationCallOrder[0]);
  });

  it("a Redis failure does NOT fail a decision that already landed", async () => {
    primeReads("PENDING_APPROVAL", "REJECTED");
    mocks.publishPostEvent.mockImplementation(() => {
      throw new Error("redis unreachable");
    });

    const result = await applyReviewLinkDecision(
      POST_ID,
      BRAND_ID,
      "REJECTED",
      null,
    );

    // The decision is durable at this point. The worst a pub/sub outage may
    // cost is "the page catches up a bit later" — never a 500 on a decision
    // that actually happened.
    expect(result).toEqual({
      ok: true,
      applied: true,
      status: "DENIED",
    });
  });

  it("does NOT publish on an idempotent replay — nothing changed", async () => {
    // A double-click / browser retry re-reports the SAME decision. Telling
    // every subscriber it happened again is noise at best.
    mocks.prisma.scheduledPost.findUnique.mockResolvedValueOnce({
      publishTransport: null,
      status: "REJECTED",
      rejectionReason: null,
      reviewDecidedVia: REVIEW_DECIDED_VIA_PUBLIC_LINK,
      userId: CREATOR_ID,
      videoId: VIDEO_ID,
    });

    const result = await applyReviewLinkDecision(
      POST_ID,
      BRAND_ID,
      "REJECTED",
      null,
    );

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.applied).toBe(false);
    expect(mocks.publishPostEvent).not.toHaveBeenCalled();
  });

  it("does NOT publish when the decision was REFUSED", async () => {
    primeReads("PENDING_APPROVAL", "PENDING_APPROVAL");
    mocks.handleApprovalDecision.mockResolvedValue({
      success: false,
      error: "Post is already SCHEDULED",
    });

    const result = await applyReviewLinkDecision(
      POST_ID,
      BRAND_ID,
      "APPROVED",
      null,
    );

    expect(result.ok).toBe(false);
    expect(mocks.publishPostEvent).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// D3/D4 — the decision records WHICH video it was about
// ─────────────────────────────────────────────────────────────────────────────

describe("the decision stamps the video it was about", () => {
  it("stamps reviewDecidedVideoId on a DENIAL", async () => {
    primeReads("PENDING_APPROVAL", "REJECTED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "REJECTED", null);

    // Without this the creator can resubmit the identical cut and the reviewer
    // re-watches the video they just denied.
    expect(stampCall().data.reviewDecidedVideoId).toBe(VIDEO_ID);
  });

  it("stamps it on an APPROVAL too", async () => {
    primeReads("PENDING_APPROVAL", "SCHEDULED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    // The approve side is what lets a later video swap be recognised as
    // superseding this decision instead of publishing an unreviewed cut.
    expect(stampCall().data.reviewDecidedVideoId).toBe(VIDEO_ID);
  });

  it("PINS the stamp's `where` to that exact video", async () => {
    primeReads("PENDING_APPROVAL", "REJECTED");

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "REJECTED", null);

    // Strictly stronger than the old `videoId: { not: null }`: if the creator
    // swapped the cut between the read and this write, the statement matches 0
    // rows and we refuse — rather than recording a decision against a video the
    // reviewer never saw.
    expect(stampCall().where.videoId).toBe(VIDEO_ID);
  });

  it("falls back to `not: null` when the read saw no video", async () => {
    // A detached row cannot be decided at all; the original predicate is what
    // refuses it, and pinning must not accidentally turn that into a match on
    // `videoId: null`.
    primeReads("PENDING_APPROVAL", "REJECTED", { videoId: null });

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "REJECTED", null);

    expect(stampCall().where.videoId).toEqual({ not: null });
  });

  it("clears the anchor with the rest of the stamp on rollback", async () => {
    primeReads("PENDING_APPROVAL", "PENDING_APPROVAL");
    mocks.handleApprovalDecision.mockResolvedValue({
      success: false,
      error: "Post is already SCHEDULED",
    });

    await applyReviewLinkDecision(POST_ID, BRAND_ID, "APPROVED", null);

    // An orphaned anchor on a row whose decision failed would block that
    // creator's next resubmit against a verdict that was never recorded.
    const rollback = mocks.prisma.scheduledPost.updateMany.mock.calls[1][0];
    expect(rollback.data.reviewDecidedVideoId).toBeNull();
    expect(rollback.data.reviewDecidedVia).toBeNull();
    expect(rollback.data.reviewDecidedAt).toBeNull();
  });
});
