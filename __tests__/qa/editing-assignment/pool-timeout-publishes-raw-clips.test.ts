/**
 * editing-assignment-14 FOLLOW-UP — THE HOLD'S PROMISE MUST SURVIVE THE
 * TIMEOUT THAT ENDS THE HOLD.
 *
 * ── WHAT THIS FILE FOUND (2026-09-05 review of bf379d63) ──────────────────
 * `EDITOR_HOLD_OPEN_REQUEST_EXPLANATION` said, in-app and by email:
 *
 *   "This post is on hold because the edit you paid for hasn't come back yet.
 *    It won't publish until the finished video is here and you choose it."
 *
 * That is TRUE on one exit and FALSE on the other, and the false one is the
 * likely one. `sweepUnclaimedRequests` CANCELS an unclaimed request at
 * `claimDeadlineAt` and refunds; `sweepAbandonedClaims` does the same at
 * `deliveryDeadlineAt` + grace (lib/editor/request-sweep.ts). After that flip:
 *
 *   · reason 3 stops (CANCELLED is neither AVAILABLE nor CLAIMED),
 *   · reason 1 never applied — the pool arm leaves `creativePhase` at FILMING,
 *   · reason 2 never applied — no cut was ever delivered, `editedVideoId` null,
 *
 * so the row publishes what is on it with NO finished video and NOTHING
 * chosen — the opposite of the sentence, on the same path the commit body
 * cited as the hold's bound.
 *
 * ── THE MOVE ──────────────────────────────────────────────────────────────
 * The first version of this file asserted the OLD sentence verbatim and then
 * showed the contradiction. The fix reworded the copy rather than adding a
 * second hold, so the assertion MOVES: the copy must now name BOTH exits, and
 * the release itself is CORRECT (it is what stops a refunded request stranding
 * a post forever — the anti-stranding ruling in `LIVE_AUTO_EDIT_REQUEST`'s own
 * docblock, applied to the same shape on the other rail).
 *
 * A hold with a false promise and a hold with no exit are both failures. What
 * the product owes is a true sentence about both exits, which is what is
 * pinned below.
 */
import { describe, it, expect } from "vitest";
import {
  editorHoldReason,
  EDITOR_HOLD_OPEN_REQUEST_EXPLANATION,
  EDITOR_HOLD_OPEN_REQUEST_REASON,
} from "@/lib/posts/editor-hold";
import { NOT_EDIT_GATED_WHERE } from "@/lib/posts/edit-gates";

/** Exactly the row the pool arm leaves behind while the job is live. */
const HELD = {
  creativePhase: "FILMING",
  videoId: "vid_raw_clips",
  editedVideoId: null,
  plannedEditRequests: [{ id: "req_1", status: "CLAIMED" }],
};

/** The same row after `sweepUnclaimedRequests` cancelled and refunded it. */
const AFTER_TIMEOUT = {
  ...HELD,
  plannedEditRequests: [{ id: "req_1", status: "CANCELLED" }],
};

describe("the pool hold's copy is true on BOTH exits, not just the happy one", () => {
  it("no longer promises a publish only after a video the creator chose", () => {
    // THE MOVED ASSERTION. The old sentence is gone, because it was false the
    // moment `sweepUnclaimedRequests` cancelled the job.
    expect(EDITOR_HOLD_OPEN_REQUEST_EXPLANATION).not.toContain(
      "It won't publish until the finished video is here and you choose it",
    );
    expect(EDITOR_HOLD_OPEN_REQUEST_REASON).not.toContain(
      "It will publish once the finished video comes back and you choose it",
    );
  });

  it("names the DELIVERY exit — the creator chooses whether to use the cut", () => {
    for (const copy of [
      EDITOR_HOLD_OPEN_REQUEST_REASON,
      EDITOR_HOLD_OPEN_REQUEST_EXPLANATION,
    ]) {
      expect(copy).toMatch(/choose whether to use it/);
    }
  });

  // 2026-10-23 ruling: Pro and Max include monthly edits, so most held edits
  // charged nothing and a static "credits come back" would be false. The hold
  // names the timeout exit (the post goes out as it stands) and no refund.
  it("names the TIMEOUT exit — the post goes out as it stands, no refund promise", () => {
    for (const copy of [
      EDITOR_HOLD_OPEN_REQUEST_REASON,
      EDITOR_HOLD_OPEN_REQUEST_EXPLANATION,
    ]) {
      expect(copy).toMatch(/if no editor finishes it/);
      expect(copy).not.toMatch(/credit/i);
      expect(copy).toMatch(/publishes as it (stands|is)/);
    }
  });

  it("still avoids the word 'cancel' — that button is AVAILABLE-only", () => {
    // `cancelEditRequestByCreator` refuses a CLAIMED request, so the copy must
    // not point a CLAIMED creator at a button that is not there. Describing the
    // outcome ("if no editor finishes it") does that job without the verb.
    for (const copy of [
      EDITOR_HOLD_OPEN_REQUEST_REASON,
      EDITOR_HOLD_OPEN_REQUEST_EXPLANATION,
    ]) {
      expect(copy.toLowerCase()).not.toContain("cancel");
    }
  });
});

describe("the release itself is correct, and is what stops a strand", () => {
  it("holds while the job is open and releases when it is cancelled", () => {
    expect(editorHoldReason(HELD)).toBe(EDITOR_HOLD_OPEN_REQUEST_REASON);
    expect(editorHoldReason(AFTER_TIMEOUT)).toBeNull();
  });

  it("the auto-edit exclusion still cannot see a pool row — by design", () => {
    // `NOT_EDIT_GATED_WHERE` only ever matches an `autoEdit: true` request, and
    // the pool arm creates `autoEdit: false`. Widening it was REJECTED because
    // DELIVERED is forever: it would take every pool post out of
    // `recoverOverdueScheduledPosts` PERMANENTLY. The pool row is kept off that
    // sweep by `NO_OPEN_PAID_EDIT_REQUEST_WHERE` instead, which releases on
    // BOTH exits — see lib/posts/recover-scheduled.ts.
    const none = (
      NOT_EDIT_GATED_WHERE as unknown as {
        plannedEditRequests: { none: { autoEdit: boolean } };
      }
    ).plannedEditRequests.none;
    expect(none.autoEdit).toBe(true);
  });
});
