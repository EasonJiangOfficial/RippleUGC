/**
 * P0 (owner, 2026-08-18) — the publish worker must HOLD a post whose editor
 * DELIVERED a cut the creator has not chosen yet.
 *
 * PR #1351 held `creativePhase === "EDITING"`. That left the SAME bug one step
 * later: the editor's FINISH writes the cut to `editedVideoId` and moves the
 * phase to FEEDBACK, `videoId` is STILL the creator's raw clips, the phase hold
 * releases, and the scheduled slot publishes the UNEDITED footage while the
 * finished cut sits unused. The creator believes the job is done, so this is
 * more likely to bite than the bug #1351 fixed.
 *
 * Every row below is produced by the REAL state machines (lib/footage/workflow
 * + lib/editor/workflow) composed exactly the way the routes compose them, not
 * by hand-written fixtures asserting themselves.
 *
 * SIMULATION CAVEAT: the worker/route WIRING is pinned at the source level —
 * worker/index.ts constructs BullMQ workers at module load and cannot be
 * imported into vitest (same technique as editor-hold-publish.test.ts).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  isOutAtEditor,
  hasUnacceptedEdit,
  editorHoldReason,
} from "@/lib/posts/editor-hold";
import { planFootageTransition } from "@/lib/footage/workflow";
import { planEditorTransition } from "@/lib/editor/workflow";

import { finishDeadlinePatch } from "@/lib/editor/deadlines";

const RAW = "vid-raw-clips";
const CUT = "vid-editor-cut";

/** Walk the real machines: filmed clips → hand-off → editor FINISH + delivery. */
function deliveredRow() {
  const handOff = planFootageTransition(
    { creativePhase: "FILMING", editorState: "NOT_STARTED", hasVideo: true },
    "HAND_OFF",
  );
  expect(handOff.ok).toBe(true);
  const handedOff = {
    creativePhase: "FILMING",
    videoId: RAW,
    editedVideoId: null as string | null,
    ...(handOff.ok ? handOff.patch : {}),
  };

  const finish = planEditorTransition(
    // The hand-off's clock rides along: it, not the column, says the job is out.
    { ...handedOff, editorState: "IN_PROGRESS" },
    "FINISH",
    { now: new Date(), editorUserId: "editor-1" },
  );
  expect(finish.ok).toBe(true);
  // app/api/editor/videos/[id]/route.ts writes the delivery onto `editedVideoId`
  // in the SAME compare-and-set as the state flip, and NEVER touches `videoId`.
  return {
    ...handedOff,
    ...(finish.ok ? finish.patch : {}),
    ...finishDeadlinePatch(),
    editedVideoId: CUT,
  };
}

describe("the exact reported sequence: hand off, editor delivers, creator does nothing", () => {
  it("RED-BEFORE: the out-at-editor hold does NOT cover a delivered-but-unaccepted row", () => {
    const row = deliveredRow();
    expect(row.creativePhase).toBe("FEEDBACK");
    expect(row.videoId).toBe(RAW);
    expect(row.editedVideoId).toBe(CUT);
    // This is the residual defect #1351 left behind, asserted so it can never
    // be "fixed" by quietly widening the phase hold instead.
    expect(isOutAtEditor(row)).toBe(false);
  });

  it("the raw footage must NOT publish at the scheduled time", () => {
    const row = deliveredRow();
    expect(hasUnacceptedEdit(row)).toBe(true);
    const reason = editorHoldReason(row);
    expect(reason).not.toBeNull();
    // Creator-visible, not a silent miss: the worker writes this to PostLog.
    expect(reason).toContain("Use this video");
    expect(reason).toContain("Keep my original");
  });
});

describe("no post is stranded: every way IN has a way OUT", () => {
  it("'Use this video' (PATCH { videoId }) releases the hold", () => {
    const accepted = { ...deliveredRow(), videoId: CUT };
    expect(hasUnacceptedEdit(accepted)).toBe(false);
    expect(editorHoldReason(accepted)).toBeNull();
  });

  it("an accepted edit still publishes after a later caption-only edit", () => {
    // A caption PATCH touches description only; the video columns are untouched,
    // so acceptance survives it and the row stays publishable.
    const accepted = { ...deliveredRow(), videoId: CUT };
    const afterCaptionEdit = { ...accepted };
    expect(editorHoldReason(afterCaptionEdit)).toBeNull();
  });

  it("APPROVE alone does NOT release the hold (approving is not choosing)", () => {
    // The whole point: 'the edit looks good' must not publish the raw clips.
    const row = deliveredRow();
    const approve = planFootageTransition(
      { creativePhase: "FEEDBACK", editorState: "DONE", hasVideo: true },
      "APPROVE",
    );
    expect(approve.ok).toBe(true);
    expect(approve.ok && approve.setFootageApproved).toBe(true);
    const approved = { ...row, ...(approve.ok ? approve.patch : {}) };
    expect(editorHoldReason(approved)).not.toBeNull();
  });

  it("'Keep my original' (PATCH { editedVideoId: null }) publishes the raw clips", () => {
    const kept = { ...deliveredRow(), editedVideoId: null };
    expect(hasUnacceptedEdit(kept)).toBe(false);
    expect(editorHoldReason(kept)).toBeNull();
  });

  it("REQUEST_REVISION moves it back out to the editor (delivery clock), which the editor's FINISH clears", () => {
    const revision = planFootageTransition(
      { creativePhase: "FEEDBACK", editorState: "DONE", hasVideo: true },
      "REQUEST_REVISION",
    );
    expect(revision.ok).toBe(true);
    const back = { ...deliveredRow(), ...(revision.ok ? revision.patch : {}) };
    expect(isOutAtEditor(back)).toBe(true);
    expect(editorHoldReason(back)).toContain("with your editor");
  });
});

describe("posts with no editor involvement are completely unaffected", () => {
  it("no delivered cut, any phase outside EDITING, is never held", () => {
    for (const phase of ["NOT_STARTED", "FILMING", "FEEDBACK", "POSTED", "ERROR"]) {
      expect(
        editorHoldReason({ creativePhase: phase, videoId: RAW, editedVideoId: null }),
      ).toBeNull();
    }
    expect(editorHoldReason({})).toBeNull();
    expect(editorHoldReason({ videoId: RAW })).toBeNull();
    expect(editorHoldReason({ creativePhase: null, videoId: null })).toBeNull();
  });

  it("a videoless row is not held by the delivery rule", () => {
    expect(hasUnacceptedEdit({ videoId: null, editedVideoId: null })).toBe(false);
  });
});

describe("wiring (source pins)", () => {
  const workerSource = readFileSync(join(__dirname, "..", "index.ts"), "utf8");
  const routeSource = readFileSync(
    join(__dirname, "..", "..", "app", "api", "posts", "[id]", "route.ts"),
    "utf8",
  );

  it("the worker holds on the shared reason and logs it for the creator", () => {
    expect(workerSource).toContain('from "@/lib/posts/editor-hold"');
    const guard = /const editorHold = editorHoldReason\(post\);[\s\S]{0,900}?return;/;
    expect(guard.test(workerSource)).toBe(true);
    expect(workerSource).toContain("message: editorHold,");
  });

  it("the worker's hold runs BEFORE the atomic publish claim", () => {
    const guardAt = workerSource.indexOf("editorHoldReason(post)");
    const claimAt = workerSource.indexOf("publishJobId: post.publishJobId");
    expect(guardAt).toBeGreaterThan(-1);
    expect(claimAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(claimAt);
  });

  it("the enqueue predicate uses the same reason", () => {
    expect(routeSource).toContain("!editorHoldReason(updated) &&");
  });

  it("the route accepts ONLY a null editedVideoId (the 'keep my original' exit)", () => {
    expect(routeSource).toContain("editedVideoId: z.null().optional(),");
    expect(routeSource).toContain(
      "...(editedVideoId !== undefined ? { editedVideoId: null } : {}),",
    );
  });
});
