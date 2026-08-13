/**
 * ⛳ THE ORGANISER'S RULES (owner, 2026-08-12): *"theres a organzing tool that
 * assigns clips to certain videos so the editors know what clips to use for the
 * video"*.
 *
 * Two of them are structural and are asserted here rather than in the DOM,
 * because they are the two a drag-and-drop UI gets wrong silently:
 *
 *   1. ONE MATERIAL BELONGS TO EXACTLY ONE VIDEO. Not a shared pool — the
 *      owner was asked directly and said one. A clip that appears under two
 *      videos would be uploaded to the editors twice and cut twice.
 *   2. UNASSIGNED IS DERIVED, NEVER STORED. A second list of "what is still in
 *      the pile" is a second source of truth, and the two drift the moment a
 *      file is removed from the tray.
 */
import { describe, expect, it } from "vitest";

import {
  MAX_MATERIAL_PER_VIDEO,
  MAX_MATERIAL_VIDEOS,
  assignMaterial,
  dropMaterial,
  materialVideoIsFull,
  newMaterialVideo,
  removeMaterialVideo,
  unassignedPaths,
} from "@/lib/planner/material-groups";
import type { MaterialVideo, StagedMaterial } from "@/lib/planner/material-groups";

const file = (n: number): StagedMaterial => ({
  storagePath: `edit-requests/u1/aaa${n}/clip-${n}.mp4`,
  filename: `clip-${n}.mp4`,
  kind: "VIDEO",
  sizeBytes: 1024,
});

const MATERIAL = [file(1), file(2), file(3)];
const P = (n: number) => file(n).storagePath;

describe("⛳ everything starts unassigned", () => {
  it("reports every staged file as unassigned with no videos yet", () => {
    expect(unassignedPaths(MATERIAL, [])).toEqual([P(1), P(2), P(3)]);
  });

  it("keeps the tray's order, so the pile does not reshuffle on every render", () => {
    const videos = assignMaterial([newMaterialVideo([])], P(2), "video-1");
    expect(unassignedPaths(MATERIAL, videos)).toEqual([P(1), P(3)]);
  });
});

describe("⛳ assigning moves material OUT of unassigned", () => {
  it("puts the file in the video and takes it out of the pile", () => {
    const videos = assignMaterial([newMaterialVideo([])], P(1), "video-1");
    expect(videos[0].materialPaths).toEqual([P(1)]);
    expect(unassignedPaths(MATERIAL, videos)).toEqual([P(2), P(3)]);
  });

  it("sending it back to the pile (target null) restores it", () => {
    const one = assignMaterial([newMaterialVideo([])], P(1), "video-1");
    const back = assignMaterial(one, P(1), null);
    expect(back[0].materialPaths).toEqual([]);
    expect(unassignedPaths(MATERIAL, back)).toEqual([P(1), P(2), P(3)]);
  });

  it("an unknown target id is a no-op rather than a silent disappearance", () => {
    const videos = assignMaterial([newMaterialVideo([])], P(1), "video-99");
    expect(videos[0].materialPaths).toEqual([]);
    expect(unassignedPaths(MATERIAL, videos)).toEqual([P(1), P(2), P(3)]);
  });
});

describe("⛳ a material can NEVER land in two videos", () => {
  it("re-assigning removes it from the video it was in", () => {
    let videos: readonly MaterialVideo[] = [newMaterialVideo([])];
    videos = [...videos, newMaterialVideo(videos)];
    videos = assignMaterial(videos, P(1), "video-1");
    videos = assignMaterial(videos, P(1), "video-2");

    expect(videos[0].materialPaths).toEqual([]);
    expect(videos[1].materialPaths).toEqual([P(1)]);
    // The invariant, stated as a count over the whole board.
    const everywhere = videos.flatMap((v) => v.materialPaths);
    expect(everywhere.filter((p) => p === P(1))).toHaveLength(1);
  });

  it("assigning the SAME file to the SAME video twice does not duplicate it", () => {
    let videos = assignMaterial([newMaterialVideo([])], P(1), "video-1");
    videos = assignMaterial(videos, P(1), "video-1");
    expect(videos[0].materialPaths).toEqual([P(1)]);
  });
});

describe("⛳ videos are built as you go, never asked for up front", () => {
  it("mints ids that do not collide with the ones already on the board", () => {
    const a = newMaterialVideo([]);
    const b = newMaterialVideo([a]);
    const c = newMaterialVideo([a, b]);
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
  });

  it("re-uses no id after a delete, so a stale drag cannot land in a new video", () => {
    const a = newMaterialVideo([]);
    const b = newMaterialVideo([a]);
    const left = removeMaterialVideo([a, b], a.id);
    const c = newMaterialVideo(left);
    expect(c.id).not.toBe(a.id);
    expect(c.id).not.toBe(b.id);
  });

  it("deleting a video returns its material to the pile, never deletes it", () => {
    let videos: readonly MaterialVideo[] = [newMaterialVideo([])];
    videos = assignMaterial(videos, P(1), "video-1");
    videos = assignMaterial(videos, P(2), "video-1");
    const left = removeMaterialVideo(videos, "video-1");
    expect(left).toEqual([]);
    expect(unassignedPaths(MATERIAL, left)).toEqual([P(1), P(2), P(3)]);
  });
});

describe("⛳ removing a file from the tray cannot leave a dangling reference", () => {
  it("drops it from whichever video held it", () => {
    let videos = assignMaterial([newMaterialVideo([])], P(1), "video-1");
    videos = assignMaterial(videos, P(2), "video-1");
    const after = dropMaterial(videos, P(1));
    expect(after[0].materialPaths).toEqual([P(2)]);
  });

  it("is a no-op for a path nothing held", () => {
    const videos = assignMaterial([newMaterialVideo([])], P(1), "video-1");
    expect(dropMaterial(videos, P(3))).toBe(videos);
  });
});

describe("⛳ the caps are the EDITOR'S caps, not invented ones", () => {
  it("one video holds at most MAX_INGREDIENTS_PER_REQUEST files", () => {
    // The bound is the edit-request ingredient cap: a video IS one request.
    expect(MAX_MATERIAL_PER_VIDEO).toBe(10);
    let videos: readonly MaterialVideo[] = [newMaterialVideo([])];
    for (let i = 0; i < MAX_MATERIAL_PER_VIDEO; i += 1) {
      videos = assignMaterial(videos, `p-${i}`, "video-1");
    }
    expect(materialVideoIsFull(videos[0])).toBe(true);
    // The eleventh is REFUSED, not silently appended: the server would reject
    // the request at submit and the creator would learn about it after paying.
    const overflowed = assignMaterial(videos, "p-extra", "video-1");
    expect(overflowed[0].materialPaths).toHaveLength(MAX_MATERIAL_PER_VIDEO);
    expect(overflowed[0].materialPaths).not.toContain("p-extra");
  });

  it("a batch holds at most MAX_BATCH_EDIT_ITEMS videos", () => {
    expect(MAX_MATERIAL_VIDEOS).toBe(10);
  });
});
