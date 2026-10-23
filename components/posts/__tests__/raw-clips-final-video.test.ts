/**
 * The clips block disappears once the post carries its FINAL video.
 *
 * Owner, 2026-08-20, on a SCHEDULED post whose cut a reviewer had already
 * accepted: *"I already scheduled the post and someone already approved the
 * video so I shouldnt be able to turn this off after the fact"*, and *"after a
 * video is scheduled with the final video the editor thing with upload clips
 * shouldnt show up on the sideout at all it just doesnt make sense because the
 * final vid has obviously been edited and uploaded already"*.
 *
 * This also closes the "Send these to my editor turns itself back on" bug. That
 * toggle is local state with nothing persisted, so it re-initialised to its ON
 * default on every reopen. Removing the block on a finished post removes the
 * toggle, so there is nothing left to drift — no column, and therefore no
 * default that would retro-stamp every existing row (the `creatorRequireApproval`
 * trap, prisma/schema.prisma).
 *
 * ⚠️ "Has a final video" is NOT "has any video". The wrong predicate hides the
 * block from creators who still need it, so each of those states is pinned
 * below.
 */
import { describe, it, expect } from "vitest";
import { hasFinalVideo } from "@/components/posts/RawClipsArea";
import { isOutAtEditor, hasUnacceptedEdit } from "@/lib/posts/editor-hold";

describe("hasFinalVideo", () => {
  it("is false for a post with no video at all", () => {
    expect(hasFinalVideo({ creativePhase: "NOT_STARTED", videoId: null })).toBe(
      false,
    );
    expect(hasFinalVideo({ creativePhase: "FILMING", videoId: null })).toBe(
      false,
    );
  });

  it("is false while the post is OUT AT AN EDITOR, even with a video attached", () => {
    // Raw clips are the entire point of this state, so the block must stay.
    // Out at the editor = a named job clock (2026-10-13), not the column.
    const row = {
      creativePhase: "EDITING",
      editClaimDueAt: "2099-01-01T00:00:00.000Z",
      videoId: "vid-rough",
      editedVideoId: null,
    };
    expect(isOutAtEditor(row)).toBe(true);
    expect(hasFinalVideo(row)).toBe(false);
  });

  it("is TRUE for a plain Editing card carrying the creator's own video", () => {
    // Editing is "just a stage" (owner, 2026-10-13): no job, so the video on
    // the row is final and the clips block hides like any finished post.
    const row = { creativePhase: "EDITING", videoId: "own-cut", editedVideoId: null };
    expect(isOutAtEditor(row)).toBe(false);
    expect(hasFinalVideo(row)).toBe(true);
  });

  it("is false for a DELIVERED but UNACCEPTED cut (the post is held)", () => {
    // editor-hold.ts holds the row exactly while videoId !== editedVideoId.
    const row = {
      creativePhase: "FEEDBACK",
      videoId: "vid-old",
      editedVideoId: "vid-delivered",
    };
    expect(hasUnacceptedEdit(row)).toBe(true);
    expect(hasFinalVideo(row)).toBe(false);
  });

  it("is TRUE once the creator accepted the editor's cut", () => {
    // Acceptance means videoId === editedVideoId, and nothing else.
    const row = {
      creativePhase: "FEEDBACK",
      videoId: "vid-final",
      editedVideoId: "vid-final",
    };
    expect(isOutAtEditor(row)).toBe(false);
    expect(hasUnacceptedEdit(row)).toBe(false);
    expect(hasFinalVideo(row)).toBe(true);
  });

  it("is TRUE for a finished video the creator attached themselves", () => {
    // Never went to an editor: no editedVideoId, not in EDITING.
    expect(
      hasFinalVideo({
        creativePhase: "NOT_STARTED",
        videoId: "vid-final",
        editedVideoId: null,
      }),
    ).toBe(true);
  });

  it("is TRUE for the reported post: SCHEDULED, reviewer-accepted, final cut", () => {
    expect(
      hasFinalVideo({
        creativePhase: "POSTED",
        videoId: "vid-final",
        editedVideoId: "vid-final",
      }),
    ).toBe(true);
  });

  it("treats a missing editedVideoId the same as null", () => {
    expect(hasFinalVideo({ creativePhase: "NOT_STARTED", videoId: "v" })).toBe(
      true,
    );
  });
});
