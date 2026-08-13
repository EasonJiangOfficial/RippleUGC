/**
 * The resubmit gate — "has the video actually changed since the decision?"
 *
 * Owner 2026-07-31: "for resubmitting for review it should make the user change
 * the video and reuplaod a new one, right now I just hit resubmit without doing
 * anything and it worked".
 *
 * This is the predicate BOTH the route (which 409s) and the two creator
 * surfaces (which disable the button) call. It has no dependencies, so these
 * are the cheapest tests in the feature and the ones that fail first if the
 * rule is inverted.
 */
import { describe, it, expect } from "vitest";
import {
  attachedVideoIdOf,
  resubmitGateFor,
  RESUBMIT_NEEDS_NEW_VIDEO_MESSAGE,
  RESUBMIT_NEEDS_VIDEO_MESSAGE,
} from "@/lib/review-link/resubmit-gate";

describe("resubmitGateFor — the video must have changed", () => {
  it("REFUSES the identical video (the owner's bug, exactly)", () => {
    const gate = resubmitGateFor({
      videoId: "vid-1",
      reviewDecidedVideoId: "vid-1",
    });
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) expect(gate.reason).toBe(RESUBMIT_NEEDS_NEW_VIDEO_MESSAGE);
  });

  it("ALLOWS a genuinely different video", () => {
    expect(
      resubmitGateFor({ videoId: "vid-2", reviewDecidedVideoId: "vid-1" }),
    ).toEqual({ allowed: true });
  });

  it("REFUSES a post with no video at all — there is nothing to review", () => {
    const gate = resubmitGateFor({
      videoId: null,
      reviewDecidedVideoId: "vid-1",
    });
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) expect(gate.reason).toBe(RESUBMIT_NEEDS_VIDEO_MESSAGE);
  });

  it("REFUSES a videoless post even when NO decision is anchored", () => {
    // The two refusals are independent: "nothing attached" must win over the
    // permissive null-anchor rule below, or a resubmit could send an empty post
    // back to a reviewer.
    const gate = resubmitGateFor({ videoId: null, reviewDecidedVideoId: null });
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) expect(gate.reason).toBe(RESUBMIT_NEEDS_VIDEO_MESSAGE);
  });

  it("ALLOWS when the anchor is NULL — no anchor is not evidence of sameness", () => {
    // Rows decided before this column existed (production has exactly one), and
    // rows whose decision was superseded by a video swap (which nulls the
    // anchor precisely BECAUSE the video demonstrably changed). Refusing here
    // would punish a creator who has already replaced their video.
    expect(
      resubmitGateFor({ videoId: "vid-1", reviewDecidedVideoId: null }),
    ).toEqual({ allowed: true });
    expect(resubmitGateFor({ videoId: "vid-1" })).toEqual({ allowed: true });
  });
});

describe("both payload shapes are read — the vacuous-check trap", () => {
  // `GET /api/posts/[id]` ships the joined `video` object AND the raw column;
  // the PATCH route holds only the raw column. Reading one and not the other
  // would make the gate silently pass on whichever surface uses the other, so
  // the two shapes are asserted explicitly rather than assumed.
  it("reads the raw videoId column", () => {
    expect(attachedVideoIdOf({ videoId: "vid-1" })).toBe("vid-1");
  });

  it("falls back to the joined video object", () => {
    expect(attachedVideoIdOf({ video: { id: "vid-9" } })).toBe("vid-9");
    const gate = resubmitGateFor({
      video: { id: "vid-9" },
      reviewDecidedVideoId: "vid-9",
    });
    expect(gate.allowed).toBe(false);
  });

  it("prefers the raw column when both are present and agree", () => {
    expect(
      attachedVideoIdOf({ videoId: "vid-1", video: { id: "vid-1" } }),
    ).toBe("vid-1");
  });

  it("returns null for a post with neither", () => {
    expect(attachedVideoIdOf({})).toBeNull();
    expect(attachedVideoIdOf({ video: null })).toBeNull();
  });
});
