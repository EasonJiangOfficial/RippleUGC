/**
 * editing-assignment-14 REVIEW — two defects in the shipped pool hold
 * (commit bf379d6313ef42b0cb8139d6041750c292d993be).
 *
 * ① THE EMAIL LOWER-CASES THE BRAND NAME, WHICH THE FIX'S OWN DOCBLOCK FORBIDS.
 *    `lib/posts/editor-hold.ts` says, verbatim, of the in-app title:
 *      "A LITERAL, not `label.toLowerCase()` — that would print 'ripple'."
 *    The in-app title is a literal and is correct. But the SAME label is handed
 *    to `sendCreatorPostHeldEmail`, and `buildCreatorPostHeldEmail`
 *    (lib/email/editor-marketplace.ts:733-751) applies `.toLowerCase()` to it
 *    in BOTH the subject line and the body sentence. MEASURED output:
 *      subject   "Post on hold: waiting on ripple editors"
 *      body lead "…didn't go out, because waiting on ripple editors."
 *    Every existing gate label ("Waiting on the editor", "Waiting on approval")
 *    carries no proper noun, which is why the template could lower-case safely
 *    until this commit added the first label that does.
 *
 * ② A GATE-CLEARED ROW WITH AN OPEN PAID REQUEST IS TOLD TO PICK A NEW TIME,
 *    AND THEN HELD ANYWAY. Reason 3 is unconditional: it does not consult the
 *    gate verdict. So a row whose auto-edit gates are ALL CLEAR (a live request
 *    DELIVERED, the cut attached, approval on file) but which also carries a
 *    second live request — reachable through `POST /api/editing/requests`,
 *    which takes a client-supplied `scheduledPostId` and no `clientKey` — is:
 *      · held by `editorHoldReason` with "…so Ripple did not publish the raw
 *        footage", which is FALSE: the row's video is the accepted cut; and
 *      · announced by the sweep as `notifyCreatorPostNeedsReschedule`, whose
 *        body is "The edit is done and approved, but the time you picked has
 *        passed. Choose a new time and this post will publish then." It will
 *        not: reason 3 holds it again at the new time, and that notification's
 *        dedupe key is per-post, so the creator is never corrected.
 *    It also silently reverses the ruling written at `firstUnmetGate`'s G1
 *    (lib/posts/edit-gates.ts:368-375): "ANY, not ALL … Requiring ALL would let
 *    one speculative extra request hold a finished, approved post hostage."
 *    The commit body does not name that ruling.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: { scheduledPost: { findMany: vi.fn() } },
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

import { buildCreatorPostHeldEmail } from "@/lib/email/editor-marketplace";
import { sweepEditGateHeldPosts } from "@/lib/posts/edit-gate-sweep";
import {
  EDITOR_HOLD_OPEN_REQUEST_EXPLANATION,
  EDITOR_HOLD_OPEN_REQUEST_LABEL,
  editorHoldReason,
} from "@/lib/posts/editor-hold";
import { EDIT_GATE_STALE_GRACE_MS, evaluateEditGates } from "@/lib/posts/edit-gates";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.notifyCreatorPostHeldByEditGate.mockResolvedValue(true);
  mocks.notifyCreatorPostHeldByOpenEditRequest.mockResolvedValue(true);
  mocks.notifyCreatorPostNeedsReschedule.mockResolvedValue(true);
});

describe("① the pool hold's email keeps the brand name capitalised", () => {
  it("does not print 'ripple' in the subject or the body", () => {
    const mail = buildCreatorPostHeldEmail({
      creatorName: "Eason",
      gateLabel: EDITOR_HOLD_OPEN_REQUEST_LABEL,
      gateExplanation: EDITOR_HOLD_OPEN_REQUEST_EXPLANATION,
      linkPath: "/posts/post_1",
    });
    // FAILS TODAY: "Post on hold: waiting on ripple editors"
    expect(mail.subject).not.toMatch(/\bripple\b/);
    expect(mail.html).not.toMatch(/\bripple\b/);
  });
});

describe("② a gate-cleared row with a second live paid request", () => {
  const NOW = new Date("2026-08-10T09:00:00.000Z").getTime();
  /**
   * Every auto-edit gate clear: a live request DELIVERED (G1), the cut on the
   * row (G2), the approval anchored to that same cut (G3). Plus a SECOND live
   * request — the one the creator has just paid 4 credits for.
   */
  const row = {
    id: "post_1",
    userId: "user_1",
    status: "SCHEDULED",
    creativePhase: "FEEDBACK",
    videoId: "vid_cut",
    editedVideoId: "vid_cut",
    reviewDecidedVideoId: "vid_cut",
    scheduledAt: new Date(NOW - EDIT_GATE_STALE_GRACE_MS - 60_000),
    plannedEditRequests: [
      { id: "req_auto", autoEdit: true, status: "DELIVERED" },
      { id: "req_pool", autoEdit: false, status: "CLAIMED" },
    ],
  };

  it("is held by reason 3, so it will not publish at a new time either", () => {
    const verdict = evaluateEditGates(row, row.plannedEditRequests, { now: NOW });
    expect(verdict.applies).toBe(true);
    expect(verdict.blocking).toBeNull();
    expect(verdict.needsReschedule).toBe(true);
    // The hold the sweep's message contradicts.
    expect(editorHoldReason(row)).not.toBeNull();
  });

  it("must not be told 'choose a new time and this post will publish then'", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([row]);
    await sweepEditGateHeldPosts(NOW);
    // FAILS TODAY: the reschedule promise is sent, and the true reason is not.
    expect(mocks.notifyCreatorPostNeedsReschedule).not.toHaveBeenCalled();
    expect(mocks.notifyCreatorPostHeldByOpenEditRequest).toHaveBeenCalledWith(
      "post_1",
      "user_1",
      "req_pool",
    );
  });

  it("the reason-3 sentence must not call an accepted cut 'raw footage'", () => {
    // The row's `videoId` IS the accepted edited cut, not the creator's clips.
    expect(editorHoldReason(row)).not.toMatch(/raw footage/);
  });
});
