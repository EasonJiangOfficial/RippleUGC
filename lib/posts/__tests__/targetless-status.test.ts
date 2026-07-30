import { describe, it, expect } from "vitest";
import {
  isTargetlessIncomplete,
  targetlessIncompleteReason,
  targetlessIncompletePillClasses,
  TARGETLESS_INCOMPLETE_LABEL,
  type TargetlessStatusPost,
} from "@/lib/posts/targetless-status";

/** A fully "clean" SCHEDULED, videoless, targetless, markerless row —
 *  the genuinely abandoned/empty-shell case. Individual tests override
 *  exactly the field(s) under test. */
function makePost(overrides: Partial<TargetlessStatusPost> = {}): TargetlessStatusPost {
  return {
    status: "SCHEDULED",
    videoId: null,
    targetCount: 0,
    campaignId: null,
    ultraScriptDroppedAt: null,
    script: null,
    referenceVideoId: null,
    creativePhase: "NOT_STARTED",
    ...overrides,
  };
}

describe("isTargetlessIncomplete", () => {
  it("is true for a targetless, videoless, markerless SCHEDULED row (abandoned shell)", () => {
    expect(isTargetlessIncomplete(makePost())).toBe(true);
  });

  it("is true — production incident 2026-07-30 — a FINISHED VIDEO with zero targets, even with no marker", () => {
    expect(isTargetlessIncomplete(makePost({ videoId: "vid-1" }))).toBe(true);
  });

  it("stays true for a video-bearing targetless row EVEN when it carries a production marker", () => {
    // A finished video means there is nothing left to be "mid-pipeline"
    // about — only the destination accounts are missing. The marker
    // exception below is videoless-only by design (see the module docblock).
    expect(
      isTargetlessIncomplete(
        makePost({ videoId: "vid-1", campaignId: "camp-1" }),
      ),
    ).toBe(true);
  });

  it("is false — genuinely mid-pipeline: videoless, targetless, but a live campaignId", () => {
    // e.g. lib/posts/ensure-daily-rows.ts's daily planner-grid slot.
    expect(isTargetlessIncomplete(makePost({ campaignId: "camp-1" }))).toBe(
      false,
    );
  });

  it("is false — genuinely mid-pipeline: an Ultra script-drop row (ultraScriptDroppedAt set)", () => {
    expect(
      isTargetlessIncomplete(
        makePost({ ultraScriptDroppedAt: "2026-07-29T09:00:00.000Z" }),
      ),
    ).toBe(false);
  });

  it("is false — genuinely mid-pipeline: a written script", () => {
    expect(
      isTargetlessIncomplete(makePost({ script: "hook: ... body: ..." })),
    ).toBe(false);
  });

  it("is false — genuinely mid-pipeline: a linked reference video", () => {
    expect(
      isTargetlessIncomplete(makePost({ referenceVideoId: "ref-1" })),
    ).toBe(false);
  });

  it("is false — genuinely mid-pipeline: creativePhase moved off NOT_STARTED (e.g. FILMING)", () => {
    expect(
      isTargetlessIncomplete(makePost({ creativePhase: "FILMING" })),
    ).toBe(false);
  });

  it("flips to false the moment a target is added, regardless of markers", () => {
    expect(isTargetlessIncomplete(makePost({ targetCount: 1 }))).toBe(false);
    expect(
      isTargetlessIncomplete(
        makePost({ targetCount: 1, videoId: "vid-1", campaignId: null }),
      ),
    ).toBe(false);
  });

  it("is false for any non-SCHEDULED status, even with zero targets", () => {
    for (const status of [
      "PUBLISHED",
      "PUBLISHING",
      "FAILED",
      "CANCELLED",
      "REJECTED",
      "PENDING_APPROVAL",
    ]) {
      expect(isTargetlessIncomplete(makePost({ status }))).toBe(false);
    }
  });
});

describe("targetlessIncompleteReason", () => {
  it("names the missing accounts when a video is already attached", () => {
    const reason = targetlessIncompleteReason(makePost({ videoId: "vid-1" }));
    expect(reason.toLowerCase()).toContain("account");
    expect(reason.toLowerCase()).toContain("add");
  });

  it("names both missing pieces when there is no video either", () => {
    const reason = targetlessIncompleteReason(makePost());
    expect(reason.toLowerCase()).toContain("video");
    expect(reason.toLowerCase()).toContain("account");
  });
});

describe("targetlessIncompletePillClasses / label", () => {
  it("is dark-mode-correct (explicit dark: variants, no raw white panel)", () => {
    const classes = targetlessIncompletePillClasses();
    expect(classes).toContain("dark:");
    expect(classes).not.toMatch(/bg-white(?!\/)/);
  });

  it("the label is a distinct, non-empty string (not the literal 'SCHEDULED')", () => {
    expect(TARGETLESS_INCOMPLETE_LABEL).toBeTruthy();
    expect(TARGETLESS_INCOMPLETE_LABEL).not.toBe("SCHEDULED");
  });
});

// ─── Non-vacuity guard ───────────────────────────────────────────────────────
// Prove the mid-pipeline exception is actually load-bearing: remove it (by
// simulating "no marker check") and the abandoned-shell / awaiting-footage
// cases collapse into the same answer, which the test above would catch if
// isTargetlessIncomplete's marker branch were ever deleted.
describe("non-vacuity: the marker branch actually changes the answer", () => {
  it("a markerless videoless row and a marker-bearing videoless row disagree", () => {
    const abandoned = makePost();
    const midPipeline = makePost({ campaignId: "camp-1" });
    expect(isTargetlessIncomplete(abandoned)).not.toBe(
      isTargetlessIncomplete(midPipeline),
    );
  });
});
