/**
 * The organiser's rules, asserted without a DOM.
 *
 * Four of them are structural, and they are the four a drag-and-drop UI gets
 * wrong silently:
 *
 *   1. One material belongs to exactly one video. The remove happens before the
 *      add, so it is impossible rather than merely validated.
 *   2. "Unassigned" is derived from the tray minus the board, never stored.
 *   3. New video ids come from the highest id ever used, never from length.
 *      Length re-issues an id after a delete and silently merges two groups.
 *   4. A no-op returns the SAME array, so React does not re-render for nothing.
 */
import { describe, expect, it } from "vitest";

import { MAX_EDIT_ASSETS_PER_POST } from "@/lib/editing/edit-assets";
import { MAX_INGREDIENTS_PER_REQUEST } from "@/lib/editor/ingredients";
import {
  MAX_BATCH_HANDOFF_ITEMS,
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
  storagePath: `user-1/edit-assets/asset-${n}.mp4`,
  filename: `clip-${n}.mp4`,
  kind: "VIDEO",
  sizeBytes: 1024,
});

const MATERIAL = [file(1), file(2), file(3)];
const P = (n: number) => file(n).storagePath;

describe("everything starts unassigned", () => {
  it("reports every staged file as unassigned with no videos yet", () => {
    expect(unassignedPaths(MATERIAL, [])).toEqual([P(1), P(2), P(3)]);
  });

  it("keeps the tray's order, so the pile does not reshuffle on every render", () => {
    const videos = assignMaterial([newMaterialVideo([])], P(2), "video-1");
    expect(unassignedPaths(MATERIAL, videos)).toEqual([P(1), P(3)]);
  });
});

describe("assigning moves material OUT of unassigned", () => {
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

describe("BEHAVIOUR 1 — a material can NEVER land in two videos", () => {
  it("re-assigning removes it from the video it was in", () => {
    let videos: readonly MaterialVideo[] = [newMaterialVideo([])];
    videos = [...videos, newMaterialVideo(videos)];
    videos = assignMaterial(videos, P(1), "video-1");
    videos = assignMaterial(videos, P(1), "video-2");

    expect(videos[0].materialPaths).toEqual([]);
    expect(videos[1].materialPaths).toEqual([P(1)]);
    const everywhere = videos.flatMap((v) => v.materialPaths);
    expect(everywhere.filter((p) => p === P(1))).toHaveLength(1);
  });

  it("assigning the SAME file to the SAME video twice does not duplicate it", () => {
    let videos = assignMaterial([newMaterialVideo([])], P(1), "video-1");
    videos = assignMaterial(videos, P(1), "video-1");
    expect(videos[0].materialPaths).toEqual([P(1)]);
  });
});

describe("BEHAVIOUR 2 — unassigned is derived, never stored", () => {
  it("a file removed from the tray while still filed leaves the board alone", () => {
    // Only the tray shrinks. Nothing stored says "unassigned", so the derived
    // pile is simply the smaller tray minus the board, with no drift to repair.
    const videos = assignMaterial([newMaterialVideo([])], P(1), "video-1");
    expect(unassignedPaths([file(2), file(3)], videos)).toEqual([P(2), P(3)]);
    expect(videos[0].materialPaths).toEqual([P(1)]);
  });

  it("never reports a path the tray does not hold", () => {
    const videos = assignMaterial([newMaterialVideo([])], "user-1/edit-assets/ghost.mp4", "video-1");
    expect(unassignedPaths(MATERIAL, videos)).toEqual([P(1), P(2), P(3)]);
  });
});

describe("BEHAVIOUR 3 — new ids come from the highest id, never from length", () => {
  it("mints ids that do not collide with the ones already on the board", () => {
    const a = newMaterialVideo([]);
    const b = newMaterialVideo([a]);
    const c = newMaterialVideo([a, b]);
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
  });

  it("re-uses no id after a delete, so a stale drag cannot merge two groups", () => {
    const a = newMaterialVideo([]);
    const b = newMaterialVideo([a]);
    const left = removeMaterialVideo([a, b], a.id);
    const c = newMaterialVideo(left);
    // Deriving from length would hand back "video-2" here and merge c into b.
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

describe("BEHAVIOUR 4 — a no-op drop returns the same array reference", () => {
  it("drops the path from whichever video held it", () => {
    let videos = assignMaterial([newMaterialVideo([])], P(1), "video-1");
    videos = assignMaterial(videos, P(2), "video-1");
    const after = dropMaterial(videos, P(1));
    expect(after[0].materialPaths).toEqual([P(2)]);
  });

  it("returns the SAME array for a path nothing held, so React skips the render", () => {
    const videos = assignMaterial([newMaterialVideo([])], P(1), "video-1");
    expect(dropMaterial(videos, P(3))).toBe(videos);
  });
});

describe("identity is storagePath, never filename", () => {
  it("two uploads sharing a display name stay separately assignable", () => {
    // The server mints {userId}/edit-assets/{id}.{ext}, so the same picked
    // filename yields two distinct keys. Keying on filename would file both
    // clips into one video and lose the second.
    const twinA: StagedMaterial = {
      storagePath: "user-1/edit-assets/aaaa.mp4",
      filename: "IMG_0001.mp4",
      kind: "VIDEO",
      sizeBytes: 10,
    };
    const twinB: StagedMaterial = { ...twinA, storagePath: "user-1/edit-assets/bbbb.mp4" };

    let videos: readonly MaterialVideo[] = [newMaterialVideo([])];
    videos = [...videos, newMaterialVideo(videos)];
    videos = assignMaterial(videos, twinA.storagePath, "video-1");
    videos = assignMaterial(videos, twinB.storagePath, "video-2");

    expect(videos[0].materialPaths).toEqual([twinA.storagePath]);
    expect(videos[1].materialPaths).toEqual([twinB.storagePath]);
    expect(unassignedPaths([twinA, twinB], videos)).toEqual([]);
  });
});

describe("the caps are the SERVER'S caps, not invented ones", () => {
  // ⬅️ WIDENED 2026-08-26 TO THE CAP THAT ACTUALLY BINDS, which is what this
  // block's own title asks for. There are TWO server caps on this material and
  // it has to clear BOTH: `MAX_EDIT_ASSETS_PER_POST` (20) when a group becomes
  // a post's PostEditAsset rows, and `MAX_INGREDIENTS_PER_REQUEST` (10), which
  // `lib/editor/ingredient-storage.ts` enforces on the presign route the batch
  // organiser's material goes up through FIRST. Asserting only the larger one
  // let the board offer an 11th file the upload would refuse.
  it("one video holds at most the SMALLER of the two server caps", () => {
    expect(MAX_MATERIAL_PER_VIDEO).toBe(
      Math.min(MAX_EDIT_ASSETS_PER_POST, MAX_INGREDIENTS_PER_REQUEST),
    );
    expect(MAX_MATERIAL_PER_VIDEO).toBe(10);
    // Neither ceiling may be exceeded — the point of taking the minimum.
    expect(MAX_MATERIAL_PER_VIDEO).toBeLessThanOrEqual(MAX_EDIT_ASSETS_PER_POST);
    expect(MAX_MATERIAL_PER_VIDEO).toBeLessThanOrEqual(
      MAX_INGREDIENTS_PER_REQUEST,
    );

    let videos: readonly MaterialVideo[] = [newMaterialVideo([])];
    for (let i = 0; i < MAX_MATERIAL_PER_VIDEO; i += 1) {
      videos = assignMaterial(videos, `user-1/edit-assets/p-${i}.mp4`, "video-1");
    }
    expect(materialVideoIsFull(videos[0])).toBe(true);
    // The next one is REFUSED, not silently appended: the server would reject
    // the post's assets at submit, after the creator had done the work.
    const overflowed = assignMaterial(videos, "user-1/edit-assets/extra.mp4", "video-1");
    expect(overflowed[0].materialPaths).toHaveLength(MAX_MATERIAL_PER_VIDEO);
    expect(overflowed[0].materialPaths).not.toContain("user-1/edit-assets/extra.mp4");
  });

  it("declares the batch cap here so the batch module imports it, not the reverse", () => {
    expect(MAX_BATCH_HANDOFF_ITEMS).toBe(10);
    expect(MAX_MATERIAL_VIDEOS).toBe(MAX_BATCH_HANDOFF_ITEMS);
  });
});
