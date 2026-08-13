/**
 * lib/planner/material-groups.ts — THE BULK ORGANISER'S RULES, WITHOUT A DOM.
 *
 * Owner, 2026-08-12, verbatim: *"it should be upload your material and the user
 * uplaods images, sounds, vids whatever adn then theres a organzing tool that
 * assigns clips to certain videos so the editors know what clips to use for the
 * video … I was on the bulk plan vid option, thats where the organizer should
 * be"*.
 *
 * ═══ THE TWO RULES, AND WHY THEY LIVE HERE ════════════════════════════════
 *
 *   ① ONE MATERIAL BELONGS TO EXACTLY ONE VIDEO. Asked and answered directly:
 *      a single assignment, not a shared pool. This module makes that
 *      STRUCTURAL rather than a thing the UI remembers — {@link assignMaterial}
 *      removes the path from every video before adding it to the target, so
 *      there is no ordering of clicks, drags or re-renders that can produce a
 *      clip filed under two videos. A UI-level "check it isn't already
 *      somewhere" would be a rule three call sites have to keep.
 *
 *   ② UNASSIGNED IS DERIVED, NEVER STORED. {@link unassignedPaths} computes the
 *      pile from the tray minus the board. A stored pile is a second source of
 *      truth that goes wrong the first time a file is removed from the tray
 *      while it sits inside a video.
 *
 * ═══ A "VIDEO" IS ONE `EditRequest`. THAT IS WHERE THE CAPS COME FROM. ═════
 * On commit each group becomes ONE planner row and ONE `EditRequest` carrying
 * exactly that group's files as `EditRequestAsset` rows — which is how the
 * grouping reaches the editor at all. So the per-video cap is not invented
 * here: it IS `MAX_INGREDIENTS_PER_REQUEST`, the cap `verifyIngredientObjects`
 * and `createEditRequest` already enforce server-side. Inventing a second
 * number would let the organiser build a group the server then refuses AFTER
 * the creator has been quoted for it.
 *
 * PURE — no React, no Prisma, no fetch. The panel renders what this decides.
 */
import { MAX_INGREDIENTS_PER_REQUEST } from "@/lib/editor/ingredients";
import type { IngredientKind } from "@/lib/editor/ingredients";
import { MAX_BATCH_EDIT_ITEMS } from "@/lib/planner/batch-plan";

/**
 * One uploaded file sitting in the bulk tray.
 *
 * ⚠️ `storagePath` IS THE IDENTITY, and it is the SERVER'S key (minted by
 * `POST /api/editing/requests/upload-url`), never the client's. Two files with
 * the same name are two different objects and must remain assignable to two
 * different videos, so the filename cannot be the key.
 */
export interface StagedMaterial {
  readonly storagePath: string;
  readonly filename: string;
  readonly kind: IngredientKind;
  readonly sizeBytes: number;
}

/** One video the creator is building out of the pile. */
export interface MaterialVideo {
  /** Client-local, stable for the life of the batch. Never sent to the server. */
  readonly id: string;
  /** In assignment order — the order the editor will see them in. */
  readonly materialPaths: readonly string[];
}

/** Files in one video = files in one `EditRequest`. Not a second number. */
export const MAX_MATERIAL_PER_VIDEO = MAX_INGREDIENTS_PER_REQUEST;

/** Videos in one batch = edit requests in one batch. Also not a second number. */
export const MAX_MATERIAL_VIDEOS = MAX_BATCH_EDIT_ITEMS;

/**
 * A new, empty video.
 *
 * ⚠️ THE ID IS DERIVED FROM THE HIGHEST ONE EVER USED ON THIS BOARD, not from
 * `length`. After a delete, `length` re-issues an id a stale drag handler or a
 * mid-flight click still refers to — and that material would land in a video
 * the creator did not aim at.
 */
export function newMaterialVideo(
  existing: readonly MaterialVideo[],
): MaterialVideo {
  const highest = existing.reduce((max, v) => {
    const n = Number(v.id.replace(/^video-/, ""));
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  return { id: `video-${highest + 1}`, materialPaths: [] };
}

/**
 * Put `storagePath` in `targetId`, or back in the pile when `targetId` is null.
 *
 * THE REMOVE ALWAYS HAPPENS FIRST — that single line is rule ① above, and it is
 * why no caller has to check whether the file is already filed somewhere.
 *
 * A full target and an unknown target are both NO-OPS rather than partial
 * moves: dropping the file out of its current video and failing to land it
 * would lose the creator's work to a cap they cannot see mid-drag.
 */
export function assignMaterial(
  videos: readonly MaterialVideo[],
  storagePath: string,
  targetId: string | null,
): readonly MaterialVideo[] {
  if (targetId !== null) {
    const target = videos.find((v) => v.id === targetId);
    // Unknown id: a stale handler. Silently dropping the material into nowhere
    // is the failure this guard exists to prevent.
    if (!target) return videos;
    // Already there — nothing to do, and re-running the move would append a
    // duplicate path into the same video.
    if (target.materialPaths.includes(storagePath)) return videos;
    if (materialVideoIsFull(target)) return videos;
  }

  return videos.map((video) => {
    const held = video.materialPaths.includes(storagePath);
    if (video.id === targetId) {
      return held ? video : { ...video, materialPaths: [...video.materialPaths, storagePath] };
    }
    if (!held) return video;
    return {
      ...video,
      materialPaths: video.materialPaths.filter((p) => p !== storagePath),
    };
  });
}

/** Everything in the tray that no video has claimed, in the tray's own order. */
export function unassignedPaths(
  material: readonly StagedMaterial[],
  videos: readonly MaterialVideo[],
): readonly string[] {
  const claimed = new Set(videos.flatMap((v) => v.materialPaths));
  return material.map((m) => m.storagePath).filter((p) => !claimed.has(p));
}

/** True once this video holds as many files as one edit request may carry. */
export function materialVideoIsFull(video: MaterialVideo): boolean {
  return video.materialPaths.length >= MAX_MATERIAL_PER_VIDEO;
}

/**
 * Delete a video. Its material returns to the pile — it is NOT discarded.
 * The bytes are uploaded and paid for; losing them to a mis-click would be the
 * worse failure, and re-assigning them is one press.
 */
export function removeMaterialVideo(
  videos: readonly MaterialVideo[],
  id: string,
): readonly MaterialVideo[] {
  return videos.filter((v) => v.id !== id);
}

/**
 * A file left the tray entirely (the creator removed it). Take it out of
 * whichever video held it, so no group can name a path that no longer exists.
 *
 * Returns the SAME array when nothing held it, so React skips the re-render.
 */
export function dropMaterial(
  videos: readonly MaterialVideo[],
  storagePath: string,
): readonly MaterialVideo[] {
  if (!videos.some((v) => v.materialPaths.includes(storagePath))) return videos;
  return videos.map((v) =>
    v.materialPaths.includes(storagePath)
      ? { ...v, materialPaths: v.materialPaths.filter((p) => p !== storagePath) }
      : v,
  );
}
