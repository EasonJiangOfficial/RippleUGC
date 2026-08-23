/**
 * THE POINT OF A BATCH: it is measured and refused AS ONE THING.
 *
 * A creator must never be refused N-1 times after the first success. Every test
 * that starts with ⛳ is that property; the rest hold the ordering rule that
 * keeps a quantitative refusal from hiding behind a fixable layout slip.
 */
import { describe, expect, it } from "vitest";
import {
  MAX_BATCH_HANDOFF_TOTAL_BYTES,
  batchHandoffLabel,
  batchHandoffSummaryLine,
  evaluateBatchHandoff,
  retryableHandoffRefs,
  summarizeBatchHandoff,
  type BatchHandoffGate,
  type BatchHandoffOutcome,
} from "@/lib/planner/batch-handoff";
import { SEND_CLIPS_NO_EDITOR_REASON } from "@/lib/editor/send-clips-copy";
import { MAX_EDIT_ASSET_TOTAL_BYTES } from "@/lib/editing/edit-assets";
import {
  MAX_BATCH_HANDOFF_ITEMS,
  type MaterialVideo,
  type StagedMaterial,
} from "@/lib/planner/material-groups";

const MB = 1024 * 1024;

const OPEN: BatchHandoffGate = { allowed: true, remainingPostsToday: null };

/** `count` videos, each holding one clip of `bytesEach`. */
function board(count: number, bytesEach = MB): {
  videos: MaterialVideo[];
  material: StagedMaterial[];
} {
  const videos: MaterialVideo[] = [];
  const material: StagedMaterial[] = [];
  for (let i = 0; i < count; i += 1) {
    const path = `u1/edit-assets/clip-${i}.mp4`;
    videos.push({ id: `video-${i + 1}`, materialPaths: [path] });
    material.push({
      storagePath: path,
      filename: `clip-${i}.mp4`,
      kind: "VIDEO",
      sizeBytes: bytesEach,
    });
  }
  return { videos, material };
}

/** The blocked reason, or null. Keeps the assertions to one line each. */
function reasonOf(
  gate: BatchHandoffGate | null,
  videos: readonly MaterialVideo[],
  material: readonly StagedMaterial[],
): string | null {
  const offer = evaluateBatchHandoff(gate, videos, material);
  return offer.offered ? (offer.blocked?.reason ?? null) : offer.reason;
}

describe("⛳ the batch is measured against the BATCH, never against one video", () => {
  it("⛳ REFUSES a quota that covers one video but not the batch", () => {
    const { videos, material } = board(10);
    const offer = evaluateBatchHandoff(
      { allowed: true, remainingPostsToday: 3 },
      videos,
      material,
    );
    // Without this the creator succeeds 3 times and is refused 7, having
    // already committed 3 posts they cannot undo in one press.
    expect(offer.offered && offer.blocked?.reason).toBe("DAILY_POST_CAP");
    expect(offer.offered && offer.shortfallPosts).toBe(7);
    expect(offer.offered && offer.blocked?.detail).toContain("3 more videos");
    expect(offer.offered && offer.blocked?.detail).toContain("Take out 7");
  });

  it("an exactly-sufficient quota is not a shortfall", () => {
    const { videos, material } = board(3);
    const offer = evaluateBatchHandoff(
      { allowed: true, remainingPostsToday: 3 },
      videos,
      material,
    );
    expect(offer.offered && offer.blocked).toBeNull();
    expect(offer.offered && offer.shortfallPosts).toBe(0);
  });

  it("a used-up day says so without quoting a leftover of zero", () => {
    const { videos, material } = board(2);
    const offer = evaluateBatchHandoff(
      { allowed: true, remainingPostsToday: 0 },
      videos,
      material,
    );
    expect(offer.offered && offer.blocked?.reason).toBe("DAILY_POST_CAP");
    expect(offer.offered && offer.blocked?.detail).toContain(
      "used all of today's posts",
    );
  });

  it("an uncapped plan never has a shortfall", () => {
    const { videos, material } = board(MAX_BATCH_HANDOFF_ITEMS);
    const offer = evaluateBatchHandoff(OPEN, videos, material);
    expect(offer.offered && offer.blocked).toBeNull();
    expect(offer.offered && offer.shortfallPosts).toBe(0);
  });

  it("⛳ a NEGATIVE remaining denies rather than wrapping into a huge allowance", () => {
    const { videos, material } = board(1);
    const offer = evaluateBatchHandoff(
      { allowed: true, remainingPostsToday: -5 },
      videos,
      material,
    );
    expect(offer.offered && offer.blocked?.reason).toBe("DAILY_POST_CAP");
  });
});

describe("the gates that come before the board", () => {
  it("⛳ fails CLOSED while the gate is unknown", () => {
    const { videos, material } = board(2);
    const offer = evaluateBatchHandoff(null, videos, material);
    expect(offer.offered).toBe(false);
    expect(!offer.offered && offer.reason).toBe("GATE_UNKNOWN");
    // Never a blank space: the creator is told what is happening.
    expect(!offer.offered && offer.detail.length).toBeGreaterThan(0);
  });

  it("no assigned editor is binary and uses main's own sentence", () => {
    const { videos, material } = board(2);
    const offer = evaluateBatchHandoff(
      { allowed: false, remainingPostsToday: null },
      videos,
      material,
    );
    expect(!offer.offered && offer.reason).toBe("NO_ASSIGNED_EDITOR");
    // Imported, never restated. Two copies of a sentence is two sentences.
    expect(!offer.offered && offer.detail).toBe(SEND_CLIPS_NO_EDITOR_REASON);
  });

  it("⛳ no editor OUTRANKS every board problem, including the day cap", () => {
    // A board that is over the cap, over the item bound, has an empty video and
    // a doubled clip. None of it matters: fixing the board cannot help.
    const path = "u1/edit-assets/a.mp4";
    const videos: MaterialVideo[] = [
      ...Array.from({ length: MAX_BATCH_HANDOFF_ITEMS + 2 }, (_, i) => ({
        id: `video-${i + 1}`,
        materialPaths: [path],
      })),
      { id: "video-empty", materialPaths: [] },
    ];
    const material: StagedMaterial[] = [
      { storagePath: path, filename: "a.mp4", kind: "VIDEO", sizeBytes: MB },
    ];
    expect(
      reasonOf({ allowed: false, remainingPostsToday: 0 }, videos, material),
    ).toBe("NO_ASSIGNED_EDITOR");
  });

  it("an empty board is mid-flow, not a refusal", () => {
    const offer = evaluateBatchHandoff(
      { allowed: true, remainingPostsToday: 0 },
      [],
      [],
    );
    expect(offer.offered && offer.blocked).toBeNull();
    expect(offer.offered && offer.videoCount).toBe(0);
  });
});

describe("BATCH_TOO_LARGE — the bound that actually bites today", () => {
  it("sums the bytes across every video, not per post", () => {
    // Ten groups each well under the 1 GB PER-POST ceiling, 10 GB in one press.
    const { videos, material } = board(10, MAX_EDIT_ASSET_TOTAL_BYTES);
    const offer = evaluateBatchHandoff(OPEN, videos, material);
    expect(offer.offered && offer.totalBytes).toBe(
      10 * MAX_EDIT_ASSET_TOTAL_BYTES,
    );
    expect(offer.offered && offer.blocked?.reason).toBe("BATCH_TOO_LARGE");
  });

  it("a batch exactly at the ceiling is allowed", () => {
    const { videos, material } = board(4, MAX_BATCH_HANDOFF_TOTAL_BYTES / 4);
    const offer = evaluateBatchHandoff(OPEN, videos, material);
    expect(offer.offered && offer.totalBytes).toBe(MAX_BATCH_HANDOFF_TOTAL_BYTES);
    expect(offer.offered && offer.blocked).toBeNull();
  });

  it("counts only clips that are IN a video — the tray is not what gets sent", () => {
    const { videos, material } = board(1, MB);
    material.push({
      storagePath: "u1/edit-assets/unassigned.mp4",
      filename: "unassigned.mp4",
      kind: "VIDEO",
      sizeBytes: 10 * MAX_EDIT_ASSET_TOTAL_BYTES,
    });
    const offer = evaluateBatchHandoff(OPEN, videos, material);
    expect(offer.offered && offer.totalBytes).toBe(MB);
    expect(offer.offered && offer.blocked).toBeNull();
  });

  it("the ceiling is bigger than one hand-off, so a batch is never worse than one at a time", () => {
    expect(MAX_BATCH_HANDOFF_TOTAL_BYTES).toBeGreaterThan(
      MAX_EDIT_ASSET_TOTAL_BYTES,
    );
  });
});

describe("assembly problems, reported LAST", () => {
  it("bounds one batch's videos", () => {
    const { videos, material } = board(MAX_BATCH_HANDOFF_ITEMS + 3);
    const offer = evaluateBatchHandoff(OPEN, videos, material);
    expect(offer.offered && offer.blocked?.reason).toBe("TOO_MANY_VIDEOS");
    expect(offer.offered && offer.blocked?.detail).toContain("Take out 3");
  });

  /**
   * ⚠️ RETARGETED 2026-08-23, NOT WEAKENED. This asserted
   * `VIDEO_WITHOUT_MATERIAL` — the gate that refused a batch until every video
   * had a clip in it. That gate is gone (owner: *"for batching flow dont make
   * the person uplaod a videos or a video"*), so the same board must now be
   * ALLOWED, and this test pins the new contract exactly as strictly as it
   * pinned the old one. The reasoning is in `lib/planner/batch-handoff.ts` at
   * the removal site, and the merge it enabled is in
   * `__tests__/lib/planner/batch-merge.test.ts`.
   */
  it("ALLOWS a video with nothing in it — an unfilmed row is the point of planning", () => {
    const { videos, material } = board(2);
    videos.push({ id: "video-3", materialPaths: [] });
    expect(reasonOf(OPEN, videos, material)).toBeNull();
  });

  it("refuses one clip filed under two videos", () => {
    const { videos, material } = board(2);
    videos[1] = {
      ...videos[1]!,
      materialPaths: [...videos[1]!.materialPaths, videos[0]!.materialPaths[0]!],
    };
    expect(reasonOf(OPEN, videos, material)).toBe("MATERIAL_IN_TWO_VIDEOS");
  });

  it("⛳ a quota blocker is NEVER hidden behind an assembly problem", () => {
    // Eleven videos (over the item bound), one of them empty, against a quota of
    // three. The creator must be told about the QUOTA: un-marking one video and
    // filling the empty one would leave them refused ten more times.
    const { videos, material } = board(MAX_BATCH_HANDOFF_ITEMS + 1);
    videos.push({ id: "video-empty", materialPaths: [] });
    expect(
      reasonOf({ allowed: true, remainingPostsToday: 3 }, videos, material),
    ).toBe("DAILY_POST_CAP");
  });

  it("⛳ the byte ceiling also outranks an assembly problem", () => {
    const { videos, material } = board(10, MAX_EDIT_ASSET_TOTAL_BYTES);
    videos.push({ id: "video-empty", materialPaths: [] });
    expect(reasonOf(OPEN, videos, material)).toBe("BATCH_TOO_LARGE");
  });
});

describe("the submit label", () => {
  it("names the editor when there is one", () => {
    expect(batchHandoffLabel(3, "Maya")).toBe("Send 3 videos to Maya");
    expect(batchHandoffLabel(1, "  Maya  ")).toBe("Send 1 video to Maya");
  });

  it("falls back without naming an empty string", () => {
    expect(batchHandoffLabel(2, "   ")).toBe("Send 2 videos to your editor");
    expect(batchHandoffLabel(2, null)).toBe("Send 2 videos to your editor");
  });
});

describe("results — partial failure is the normal case", () => {
  const outcomes: BatchHandoffOutcome[] = [
    { ref: "a", status: "created", postId: "p1" },
    { ref: "b", status: "created", postId: "p2", handoffFailure: "Editor busy" },
    { ref: "c", status: "failed", phase: "upload", code: "UPLOAD_FAILED", message: "x" },
    { ref: "d", status: "failed", phase: "post", code: "DAY_CAP_REACHED", message: "y" },
    { ref: "e", status: "failed", phase: "post", code: "UNKNOWN_COMMIT", message: "z" },
  ];

  it("counts what reached the editor and what did not", () => {
    expect(summarizeBatchHandoff(outcomes)).toEqual({
      total: 5,
      created: 2,
      failed: 3,
      retryable: 1,
      handedOff: 1,
      handoffFailed: 1,
      handoffSkipped: 0,
    });
  });

  /**
   * ⛳ A ROW WITH NOTHING TO SEND IS NEITHER SENT NOR FAILED. Counting it as
   * `handedOff` makes the screen say "All 3 sent to your editor" about a batch
   * that sent zero files.
   */
  it("a row with no material is skipped, not counted as sent", () => {
    expect(
      summarizeBatchHandoff([
        { ref: "a", status: "created", postId: "p1" },
        { ref: "b", status: "created", postId: "p2", handoffSkipped: true },
      ]),
    ).toEqual({
      total: 2,
      created: 2,
      failed: 0,
      retryable: 0,
      handedOff: 1,
      handoffFailed: 0,
      handoffSkipped: 1,
    });
  });

  it("⛳ a created row whose hand-off failed is NOT retryable — it would duplicate", () => {
    expect(retryableHandoffRefs(outcomes)).toEqual(["c"]);
  });

  it("⛳ UNKNOWN_COMMIT is NOT retryable on main — there is no idempotency claim", () => {
    // V2 kept it retryable behind an NX claim on (userId, batchRunId, ref).
    // Main has no lib/idempotency, so a retry would mint a second post.
    expect(retryableHandoffRefs(outcomes)).not.toContain("e");
  });

  it("the day cap is not retryable — it resets at midnight, not on a press", () => {
    expect(retryableHandoffRefs(outcomes)).not.toContain("d");
  });

  it("summarises in one line", () => {
    expect(batchHandoffSummaryLine(summarizeBatchHandoff([]))).toBe(
      "Nothing to send.",
    );
    expect(
      batchHandoffSummaryLine(
        summarizeBatchHandoff([
          { ref: "a", status: "created", postId: "p1" },
          { ref: "b", status: "created", postId: "p2" },
        ]),
      ),
    ).toBe("All 2 sent to your editor.");
    expect(batchHandoffSummaryLine(summarizeBatchHandoff(outcomes))).toBe(
      "1 of 5 sent to your editor, 4 did not make it.",
    );
    expect(
      batchHandoffSummaryLine(
        summarizeBatchHandoff([
          { ref: "c", status: "failed", phase: "post", code: "ROW_FAILED", message: "x" },
        ]),
      ),
      // The ROW is the thing that did not land here, and the line says so.
    ).toBe("None were created: all 1 failed.");

    // ⛳ AND A BATCH WHOSE ROWS ALL LANDED IS NEVER "all N failed". Every row
    // in a hand-off batch may legitimately be empty since the material step
    // became optional; the old line called that a total failure.
    expect(
      batchHandoffSummaryLine(
        summarizeBatchHandoff([
          { ref: "a", status: "created", postId: "p1", handoffSkipped: true },
          { ref: "b", status: "created", postId: "p2", handoffSkipped: true },
        ]),
      ),
    ).toBe(
      "All 2 are in your planner. Add the footage on each row when you have it.",
    );
  });
});

describe("no credit substitute crept in", () => {
  it("exports nothing that names money, credits or a balance", async () => {
    const mod = await import("@/lib/planner/batch-handoff");
    const named = Object.keys(mod).join(" ").toLowerCase();
    for (const word of ["credit", "balance", "cost", "payout", "charge", "trial"]) {
      expect(named).not.toContain(word);
    }
  });
});
