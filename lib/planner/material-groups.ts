/**
 * lib/planner/material-groups.ts — THE BULK ORGANISER'S RULES, WITHOUT A DOM.
 *
 * When a creator hands a BATCH of videos to an editor at once, they upload one
 * pile of raw material and then say which clips belong to which video. This
 * module is that decision, and nothing else.
 *
 * ── Provenance ───────────────────────────────────────────────────────────────
 * Ported from the V2 branch's `lib/planner/material-groups.ts`. The RULES came
 * across; the packaging did not. What was dropped, and why:
 *   - Every mention of `EditRequest` / `EditRequestAsset`. That model family
 *     does not exist on main and is not being added. Main's asset model is
 *     `PostEditAsset`, attached to a `ScheduledPost`.
 *   - Every credit concept. There are none in this loop.
 *   - The import direction for the batch cap. V2 declared the batch cap in its
 *     batch module and imported it here, which made this module depend on the
 *     batch planner. Inverted: `MAX_BATCH_HANDOFF_ITEMS` is declared HERE and
 *     the batch module imports it, so this file stays dependency-free apart
 *     from the one real server cap below.
 *
 * ── The rules, and why they are structural ───────────────────────────────────
 *
 *   1. ONE MATERIAL BELONGS TO EXACTLY ONE VIDEO. A single assignment, not a
 *      shared pool. {@link assignMaterial} removes the path from every video
 *      BEFORE adding it to the target, so no ordering of clicks, drags or
 *      re-renders can file one clip under two videos. A UI-level "check it is
 *      not already somewhere" would be a rule every call site has to remember.
 *
 *   2. UNASSIGNED IS DERIVED, NEVER STORED. {@link unassignedPaths} computes the
 *      pile from the tray minus the board. A stored pile is a second source of
 *      truth, and the two drift the first time a file leaves the tray while it
 *      sits inside a video.
 *
 * PURE — no React, no Prisma, no fetch. The panel renders what this decides.
 */
import {
  MAX_EDIT_ASSETS_PER_POST,
  type EditAssetKind,
} from "@/lib/editing/edit-assets";

/**
 * One uploaded file sitting in the bulk tray.
 *
 * `storagePath` IS THE IDENTITY, and it is the SERVER'S key: main mints
 * `{userId}/edit-assets/{id}.{ext}` in `app/api/posts/[id]/edit-assets/route.ts`.
 * Two files the creator happens to have named the same are two different
 * objects and must stay separately assignable, so `filename` is display only
 * and can never be the key.
 */
export interface StagedMaterial {
  readonly storagePath: string;
  readonly filename: string;
  readonly kind: EditAssetKind;
  readonly sizeBytes: number;
}

/** One video the creator is building out of the pile. */
export interface MaterialVideo {
  /** Client-local, stable for the life of the batch. Never sent to the server. */
  readonly id: string;
  /** In assignment order — the order the editor will see them in. */
  readonly materialPaths: readonly string[];
  /**
   * ⛳ THE NAME THE CREATOR TYPED, ON THE VIDEO ITSELF.
   *
   * Owner, 2026-08-23: *"when I renamed them why doesnt it reflect the names on
   * the next page"*. The name shipped in a map beside the board, so the ONE
   * screen holding that map showed it and the four screens rendering the board
   * showed "Video 1..N" — every one of them building that string itself.
   *
   * It lives here instead because the board IS the batch: every batch step
   * already receives this list, so a name on the row reaches all of them with
   * no prop to thread and nothing to keep in sync. Undefined and "" both mean
   * "not named" — {@link videoLabel} is the only thing that decides what a
   * video is called.
   */
  readonly name?: string;
}

/**
 * ⛳ THE ONE PLACE A VIDEO GETS ITS DISPLAY NAME. Every surface that lists a
 * batch calls this — the list step, the clips organiser, the finished-file
 * queue, the reference step, the schedule step and the results — so "Video 2"
 * means the same video on all of them and a rename reaches all of them at once.
 *
 * Positional, because the fallback IS positional: an unnamed video is called by
 * where it sits, which is what the creator sees on the list.
 *
 * ⚠️ NEVER BUILD `Video ${i + 1}` ANYWHERE ELSE. Four screens each built their
 * own copy, which is exactly how a rename could reach one of them and no other.
 */
export function videoLabel(
  video: Pick<MaterialVideo, "name"> | undefined,
  index: number,
): string {
  return video?.name?.trim() || `Video ${index + 1}`;
}

/**
 * Files in one video = files on one post. Not a second number: each group
 * becomes one post's `PostEditAsset` rows, and the server already refuses more
 * than this many. Inventing a second cap here would let the organiser build a
 * group the server then rejects at submit.
 */
export const MAX_MATERIAL_PER_VIDEO = MAX_EDIT_ASSETS_PER_POST;

/**
 * Videos in one batch hand-off. Declared HERE so this module depends on nothing
 * in the batch planner; the batch module imports this.
 */
export const MAX_BATCH_HANDOFF_ITEMS = 10;

/** Videos on one board = items in one batch hand-off. */
export const MAX_MATERIAL_VIDEOS = MAX_BATCH_HANDOFF_ITEMS;

/**
 * A new, empty video.
 *
 * THE ID IS DERIVED FROM THE HIGHEST ONE EVER USED ON THIS BOARD, not from
 * `length`. After a delete, `length` re-issues an id a stale drag handler still
 * refers to, and that material would land in a video the creator did not aim at.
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
 * THE REMOVE ALWAYS HAPPENS FIRST — that is rule 1 above, and it is why no
 * caller has to check whether the file is already filed somewhere.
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
    // Already there — re-running the move would append a duplicate path.
    if (target.materialPaths.includes(storagePath)) return videos;
    if (materialVideoIsFull(target)) return videos;
  }

  return videos.map((video) => {
    const held = video.materialPaths.includes(storagePath);
    if (video.id === targetId) {
      return held
        ? video
        : { ...video, materialPaths: [...video.materialPaths, storagePath] };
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

/** True once this video holds as many files as one post may carry. */
export function materialVideoIsFull(video: MaterialVideo): boolean {
  return video.materialPaths.length >= MAX_MATERIAL_PER_VIDEO;
}

/**
 * Delete a video. Its material returns to the pile — it is NOT discarded.
 * The bytes are already uploaded; losing them to a mis-click would be the worse
 * failure, and re-assigning them is one press.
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
