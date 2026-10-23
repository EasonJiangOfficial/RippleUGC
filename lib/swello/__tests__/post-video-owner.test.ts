/**
 * Owner, 2026-10-15: "If an editor sends back a video to Ripple and I approve
 * it, I should be able to just post it." A named editor's cut is a Video row
 * the EDITOR owns, and the boosted (Swello) path refused every video the
 * creator did not own, so an accepted cut could never be scheduled there.
 */
import { describe, it, expect } from "vitest";
import { isPostVideoOwner } from "../post-video-owner";

const CREATOR = "creator-1";

describe("isPostVideoOwner", () => {
  it("accepts the creator's own video", () => {
    expect(isPostVideoOwner({ id: "v1", userId: CREATOR }, { editedVideoId: null }, CREATOR)).toBe(true);
  });

  it("accepts the post's accepted editor cut, owned by the editor", () => {
    expect(isPostVideoOwner({ id: "cut", userId: "editor-9" }, { editedVideoId: "cut" }, CREATOR)).toBe(true);
  });

  it("refuses someone else's video that is not this post's cut", () => {
    expect(isPostVideoOwner({ id: "other", userId: "editor-9" }, { editedVideoId: "cut" }, CREATOR)).toBe(false);
    expect(isPostVideoOwner({ id: "other", userId: "editor-9" }, { editedVideoId: null }, CREATOR)).toBe(false);
  });
});
