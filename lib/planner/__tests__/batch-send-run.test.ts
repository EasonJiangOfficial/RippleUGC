/**
 * Sending N videos to the editor: PARTIAL FAILURE IS THE NORMAL CASE, and the
 * pins that matter are all about which failures are allowed to look like
 * successes and which are allowed to be retried.
 *
 *   - every video on the board appears in `outcomes`, always;
 *   - a row that COMMITTED is never `failed`, however badly the rest went —
 *     retrying it would mint a second post for the same clips;
 *   - the uploads stop at the FIRST failure (the cause applies to the files
 *     behind it) and that video is reported, not silently handed over;
 *   - a video with no clips is `handoffSkipped`, not a failure — the server
 *     409s an empty hand-off, correctly;
 *   - `only` runs exactly the videos it names and nothing else.
 */
import { describe, it, expect, vi } from "vitest";

import {
  runBatchSendToEditor,
  type BatchSendDeps,
  type SendableMaterial,
} from "@/lib/planner/batch-send-run";
import { summarizeBatchHandoff, retryableHandoffRefs } from "@/lib/planner/batch-handoff";
import type { MaterialVideo } from "@/lib/planner/material-groups";

function clip(path: string): SendableMaterial {
  return {
    storagePath: path,
    filename: `${path}.mp4`,
    kind: "VIDEO",
    sizeBytes: 10,
    file: new File(["x"], `${path}.mp4`),
  };
}

function deps(over: Partial<BatchSendDeps> = {}): BatchSendDeps {
  let n = 0;
  return {
    createDraft: vi.fn(async () => `post-${++n}`),
    uploadAsset: vi.fn(async () => undefined),
    handOff: vi.fn(async () => null),
    ...over,
  };
}

const board: readonly MaterialVideo[] = [
  { id: "video-1", materialPaths: ["a"] },
  { id: "video-2", materialPaths: ["b"] },
];
const tray = [clip("a"), clip("b")];

describe("runBatchSendToEditor", () => {
  it("creates a row, uploads its clips and hands it over, per video", async () => {
    const d = deps();
    const outcomes = await runBatchSendToEditor({
      videos: board,
      material: tray,
      editorUserId: "editor-1",
      deps: d,
    });

    expect(outcomes.map((o) => o.ref)).toEqual(["video-1", "video-2"]);
    expect(summarizeBatchHandoff(outcomes)).toMatchObject({
      total: 2,
      created: 2,
      handedOff: 2,
      failed: 0,
    });
    // ⚠️ RE-EXPRESSED 2026-08-28. `handOff` gained a third argument, the board
    // card's OWN reference id — owner: *"Each single video should have a
    // reference video"*. `postId` alone cannot say which card minted the row,
    // so the pool rail could not attach the right reference before handing
    // off. Asserting the ref is the point of the change, not incidental to it.
    expect(d.handOff).toHaveBeenCalledWith("post-1", "editor-1", "video-1");
  });

  it("passes each video's own trimmed note to handOff, and none when blank", async () => {
    const d = deps();
    await runBatchSendToEditor({
      videos: board,
      material: tray,
      editorUserId: "editor-1",
      notes: { "video-1": "  warm grade ", "video-2": "   " },
      deps: d,
    });
    expect(d.handOff).toHaveBeenNthCalledWith(1, "post-1", "editor-1", "video-1", "warm grade");
    expect(d.handOff).toHaveBeenNthCalledWith(2, "post-2", "editor-1", "video-2");
  });

  it("reports a row that never got created as failed, and keeps going", async () => {
    let n = 0;
    const d = deps({
      createDraft: vi.fn(async () => {
        n += 1;
        if (n === 1) throw new Error("Ripple could not start a post for this one.");
        return `post-${n}`;
      }),
    });
    const outcomes = await runBatchSendToEditor({
      videos: board,
      material: tray,
      editorUserId: null,
      deps: d,
    });

    expect(outcomes[0]).toMatchObject({
      status: "failed",
      phase: "post",
      code: "ROW_FAILED",
    });
    expect(outcomes[1]).toMatchObject({ status: "created" });
    // ROW_FAILED is retryable; the created one never is.
    expect(retryableHandoffRefs(outcomes)).toEqual(["video-1"]);
  });

  it("a lost response is UNKNOWN_COMMIT, never ROW_FAILED", async () => {
    const outcomes = await runBatchSendToEditor({
      videos: [board[0]],
      material: tray,
      editorUserId: null,
      // A bare network throw carries no server sentence.
      deps: deps({ createDraft: vi.fn(async () => { throw new TypeError(); }) }),
    });
    expect(outcomes[0]).toMatchObject({ code: "UNKNOWN_COMMIT" });
    // Not retryable: only the ROW is claimed, not the clips and the hand-off.
    expect(retryableHandoffRefs(outcomes)).toEqual([]);
  });

  it("stops at the first bad upload and never hands that video over", async () => {
    const handOff = vi.fn(async () => null);
    const uploadAsset = vi.fn(async () => {
      throw new Error("That file is too large.");
    });
    const outcomes = await runBatchSendToEditor({
      videos: [{ id: "video-1", materialPaths: ["a", "b"] }],
      material: tray,
      editorUserId: null,
      deps: deps({ uploadAsset, handOff }),
    });

    expect(uploadAsset).toHaveBeenCalledTimes(1);
    expect(handOff).not.toHaveBeenCalled();
    // COMMITTED, so never `failed` — re-running it would mint a second post.
    expect(outcomes[0]).toMatchObject({
      status: "created",
      handoffFailure: "That file is too large.",
    });
    expect(retryableHandoffRefs(outcomes)).toEqual([]);
  });

  it("a video with no clips is planned, not failed and not handed over", async () => {
    const handOff = vi.fn(async () => null);
    const outcomes = await runBatchSendToEditor({
      videos: [{ id: "video-1", materialPaths: [] }],
      material: tray,
      editorUserId: null,
      deps: deps({ handOff }),
    });

    expect(handOff).not.toHaveBeenCalled();
    expect(outcomes[0]).toMatchObject({ status: "created", handoffSkipped: true });
    expect(summarizeBatchHandoff(outcomes)).toMatchObject({
      handedOff: 0,
      handoffSkipped: 1,
      failed: 0,
    });
  });

  it("carries the server's own refusal onto the row that landed", async () => {
    const outcomes = await runBatchSendToEditor({
      videos: [board[0]],
      material: tray,
      editorUserId: null,
      deps: deps({ handOff: vi.fn(async () => "Only a planned video can be sent.") }),
    });
    expect(outcomes[0]).toMatchObject({
      status: "created",
      handoffFailure: "Only a planned video can be sent.",
    });
  });

  it("`only` runs exactly the videos it names", async () => {
    const d = deps();
    const outcomes = await runBatchSendToEditor({
      videos: board,
      material: tray,
      editorUserId: null,
      only: ["video-2"],
      deps: d,
    });
    expect(outcomes.map((o) => o.ref)).toEqual(["video-2"]);
    expect(d.createDraft).toHaveBeenCalledTimes(1);
  });
});
