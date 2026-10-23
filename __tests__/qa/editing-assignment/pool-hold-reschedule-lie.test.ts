/**
 * editing-assignment-14, REVIEW FINDING (races/clocks lens, 2026-09-05).
 *
 * The fix (bf379d63) added reason 3 — "a linked EditRequest is AVAILABLE or
 * CLAIMED" — to `editorHoldReason`, and taught the edit-gate sweep to announce
 * it. But the sweep consults `hasOpenPaidEditRequest` in ONE of its three
 * branches only: the `!verdict.applies` arm.
 *
 * `lib/posts/edit-gate-sweep.ts:207` states the combined case is covered:
 *   "A row carrying BOTH an autoEdit request and an open pool request took the
 *    GATE branch above and got G1's message."
 * That is true only while the autoEdit request is UNDELIVERED. Once it is
 * DELIVERED and its cut is on the row, every gate is clear, so the verdict is
 * `applies: true, blocking: null, needsReschedule: true` — the RESCHEDULE
 * branch, which never asks about the pool request.
 *
 * The creator is then told, verbatim:
 *   "The edit is done and approved, but the time you picked has passed. Choose
 *    a new time and this post will publish then."
 * It will not. `editorHoldReason` holds the same row on reason 3, the worker's
 * publish claim re-asserts it in SQL, and the notification's dedupe key is a
 * permanent per-post key — so the creator reschedules, nothing publishes, and
 * nothing ever tells them why.
 *
 * Two live EditRequests on one ScheduledPost is a supported shape: there is no
 * unique constraint (`EditRequest @@index([scheduledPostId])` only), and
 * `firstUnmetGate`'s own docblock names it ("a creator who asked for a second
 * re-cut has a request still in flight").
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    scheduledPost: {
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
  },
  notifyCreatorPostHeldByEditGate: vi.fn(),
  notifyCreatorPostHeldByOpenEditRequest: vi.fn(),
  notifyCreatorPostNeedsReschedule: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/editor/notifications", () => ({
  notifyCreatorPostHeldByEditGate: mocks.notifyCreatorPostHeldByEditGate,
  notifyCreatorPostHeldByOpenEditRequest:
    mocks.notifyCreatorPostHeldByOpenEditRequest,
  notifyCreatorPostNeedsReschedule: mocks.notifyCreatorPostNeedsReschedule,
}));

import { sweepEditGateHeldPosts } from "@/lib/posts/edit-gate-sweep";
import { evaluateEditGates } from "@/lib/posts/edit-gates";
import { editorHoldReason } from "@/lib/posts/editor-hold";

const NOW = new Date("2026-09-05T09:00:00.000Z").getTime();

/**
 * The cut from the auto-edit request is DELIVERED and ACCEPTED (`videoId` is
 * the cut), so every gate is clear. A SECOND, paid Ripple-pool request is
 * CLAIMED — a re-cut the creator asked for from the /editing send panel.
 */
const BOTH_RAILS = {
  id: "post_both",
  userId: "user_1",
  status: "SCHEDULED",
  videoId: "vid_cut",
  editedVideoId: "vid_cut",
  creativePhase: "FEEDBACK",
  scheduledAt: new Date(NOW - 60 * 60 * 1000),
  reviewDecidedVideoId: null,
  plannedEditRequests: [
    { id: "req_auto", autoEdit: true, status: "DELIVERED" },
    { id: "req_pool", autoEdit: false, status: "CLAIMED" },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([BOTH_RAILS]);
  mocks.notifyCreatorPostHeldByEditGate.mockResolvedValue(true);
  mocks.notifyCreatorPostHeldByOpenEditRequest.mockResolvedValue(true);
  mocks.notifyCreatorPostNeedsReschedule.mockResolvedValue(true);
});

describe("the reschedule prompt must not fire on a row reason 3 holds", () => {
  it("the row IS held — this is the premise, not the finding", () => {
    // The publish path refuses it, and the worker's claim re-asserts the same
    // predicate in SQL. Rescheduling cannot make this row publish.
    expect(editorHoldReason(BOTH_RAILS)).not.toBeNull();
    const verdict = evaluateEditGates(BOTH_RAILS, BOTH_RAILS.plannedEditRequests, {
      now: NOW,
    });
    expect(verdict.needsReschedule).toBe(true);
  });

  it("does NOT tell the creator to pick a new time", async () => {
    await sweepEditGateHeldPosts(NOW);
    // "Choose a new time and this post will publish then." — it will not.
    expect(mocks.notifyCreatorPostNeedsReschedule).not.toHaveBeenCalled();
  });

  it("DOES announce the paid pool hold, and counts it", async () => {
    const res = await sweepEditGateHeldPosts(NOW);
    // The third argument is the HOLDING JOB's id: the dedupe key carries it so
    // a creator whose second pool job holds the same post is told a second
    // time. A per-post key went permanently silent from the second hold on.
    expect(mocks.notifyCreatorPostHeldByOpenEditRequest).toHaveBeenCalledWith(
      "post_both",
      "user_1",
      "req_pool",
    );
    expect(res.heldByOpenEditRequest).toBe(1);
  });
});
