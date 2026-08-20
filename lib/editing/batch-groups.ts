/**
 * lib/editing/batch-groups.ts — THE BULK ORGANISER'S RULES, WITHOUT A DOM.
 *
 * The creator drops a pile of clips, stills and sounds, then files them into
 * groups. Each group becomes ONE post and ONE editor hand-off, so "these four
 * clips are one video and those three are another" is expressible. Nothing else
 * in the product groups material.
 *
 * PURE — no React, no Prisma, no fetch. The panel renders what this decides.
 *
 * ── Provenance ───────────────────────────────────────────────────────────────
 * Ported from the V2 branch's `lib/planner/material-groups.ts`. Two things
 * changed, both because main's substrate is different and better:
 *
 *   - IDENTITY IS A CLIENT-MINTED ID, NOT A STORAGE KEY. V2 uploaded every file
 *     to a user-scoped staging namespace FIRST so the organiser could group by
 *     the server's key. Main's uploader presigns against a POST ID
 *     (`/api/posts/[id]/edit-assets`), and the post does not exist until the
 *     creator submits. So main organises first and uploads second, and the
 *     identity is a `crypto.randomUUID()` minted when the file enters the tray.
 *     Two files with the same name are two different entries and must stay
 *     separately assignable, so the filename cannot be the key.
 *
 *   - THE CAPS COME FROM `lib/editing/edit-assets.ts`, NOT FROM HERE. A group IS
 *     one post's hand-off, so its per-file count and its total bytes are the
 *     caps `admitEditAssetUpload` already enforces server-side. Inventing a
 *     second number would let the organiser build a group the server then
 *     refuses AFTER the creator has waited through the upload.
 *
 * ⚠️ NO TAILWIND CLASS NAMES LIVE HERE. `tailwind.config.ts`'s `content` globs
 * cover ./app and ./components only; a class literal in lib/ is silently purged.
 */
import {
  MAX_EDIT_ASSETS_PER_POST,
  MAX_EDIT_ASSET_TOTAL_BYTES,
  type EditAssetKind,
} from "@/lib/editing/edit-assets";

/**
 * One file sitting in the bulk tray, before anything has been uploaded.
 *
 * ⚠️ `id` IS THE IDENTITY and it is client-minted (`crypto.randomUUID()`). The
 * `File` itself cannot be the key — a `Set` of `File` objects works, but the
 * organiser has to serialise an id through `dataTransfer` (which only carries
 * strings) and through a `<select>` value, and neither can hold an object.
 */
export interface StagedFile {
  readonly id: string;
  readonly file: File;
  readonly kind: EditAssetKind;
  readonly sizeBytes: number;
}

/** One video the creator is building out of the pile. */
export interface ClipGroup {
  /** Client-local, stable for the life of the batch. Never sent to the server. */
  readonly id: string;
  /** In assignment order — the order the editor will see them in. */
  readonly fileIds: readonly string[];
}

/** Files in one group = files on one post. Not a second number. */
export const MAX_FILES_PER_GROUP = MAX_EDIT_ASSETS_PER_POST;

/** Bytes in one group = bytes on one post. Also not a second number. */
export const MAX_GROUP_BYTES = MAX_EDIT_ASSET_TOTAL_BYTES;

/**
 * Groups in one batch. Local, because there is no server-side batch to inherit
 * it from: the run is a client loop over per-post endpoints. It is an
 * ANTI-RUNAWAY bound, not a product limit — the real ceiling on how many posts
 * a creator can make in a day is the plan's `postsPerDay`, applied by
 * `planDayCap` in `./batch-send`.
 */
export const MAX_CLIP_GROUPS = 10;

/** Files in the tray. Same anti-runaway argument, one level up. */
export const MAX_STAGED_FILES = 50;

/**
 * The drop-target id meaning "back to the pile".
 *
 * A literal string because `dataTransfer` only carries strings, so the pile
 * needs a name a group id can never take. Exported so the organiser and this
 * module cannot disagree about which one it is.
 */
export const UNASSIGNED_DROP_ID = "__unassigned__";

/**
 * A new, empty group.
 *
 * ⚠️ THE ID IS DERIVED FROM THE HIGHEST ONE EVER USED ON THIS BOARD, not from
 * `length`. After a delete, `length` re-issues an id a stale drag handler or a
 * mid-flight click still refers to — and those files would land in a group the
 * creator did not aim at.
 */
export function newClipGroup(existing: readonly ClipGroup[]): ClipGroup {
  const highest = existing.reduce((max, g) => {
    const n = Number(g.id.replace(/^video-/, ""));
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  return { id: `video-${highest + 1}`, fileIds: [] };
}

/** Is there room for another group? The organiser disables "Add" on this. */
export function canAddClipGroup(groups: readonly ClipGroup[]): boolean {
  return groups.length < MAX_CLIP_GROUPS;
}

/** True once this group holds as many files as one post's hand-off may carry. */
export function clipGroupIsFull(group: ClipGroup): boolean {
  return group.fileIds.length >= MAX_FILES_PER_GROUP;
}

/** Total bytes filed under one group. */
export function clipGroupBytes(
  group: ClipGroup,
  staged: readonly StagedFile[],
): number {
  const sizeById = new Map(staged.map((s) => [s.id, s.sizeBytes]));
  return group.fileIds.reduce((sum, id) => sum + (sizeById.get(id) ?? 0), 0);
}

/**
 * Put `fileId` in `targetId`, or back in the pile when `targetId` is null.
 *
 * THE REMOVE ALWAYS HAPPENS FIRST — that single `map` is the rule "one file
 * belongs to exactly one group", made STRUCTURAL rather than something three
 * call sites have to remember. There is no ordering of clicks, drags or
 * re-renders that can produce a file filed under two groups, and no caller ever
 * has to check "is it already somewhere".
 *
 * A full target, an over-cap target and an unknown target are all NO-OPS rather
 * than partial moves: dropping the file out of its current group and failing to
 * land it would lose the creator's work to a cap they cannot see mid-drag.
 *
 * `staged` is needed only for the byte cap. A group that busts 1 GB is a group
 * whose upload the server refuses part-way through, after the creator has
 * already waited for 900 MB of it.
 */
export function assignFile(
  groups: readonly ClipGroup[],
  staged: readonly StagedFile[],
  fileId: string,
  targetId: string | null,
): readonly ClipGroup[] {
  if (targetId !== null) {
    const target = groups.find((g) => g.id === targetId);
    // Unknown id: a stale handler. Silently dropping the file into nowhere is
    // the failure this guard exists to prevent.
    if (!target) return groups;
    // Already there — and re-running the move would append a duplicate id.
    if (target.fileIds.includes(fileId)) return groups;
    if (clipGroupIsFull(target)) return groups;
    const incoming = staged.find((s) => s.id === fileId);
    // A file that is not in the tray cannot be filed. Same stale-handler case.
    if (!incoming) return groups;
    if (clipGroupBytes(target, staged) + incoming.sizeBytes > MAX_GROUP_BYTES) {
      return groups;
    }
  }

  return groups.map((group) => {
    const held = group.fileIds.includes(fileId);
    if (group.id === targetId) {
      return held ? group : { ...group, fileIds: [...group.fileIds, fileId] };
    }
    if (!held) return group;
    return { ...group, fileIds: group.fileIds.filter((id) => id !== fileId) };
  });
}

/**
 * Everything in the tray no group has claimed, in the tray's own order.
 *
 * DERIVED, NEVER STORED. A stored pile is a second source of truth that goes
 * wrong the first time a file leaves the tray while it sits inside a group.
 */
export function unassignedIds(
  staged: readonly StagedFile[],
  groups: readonly ClipGroup[],
): readonly string[] {
  const claimed = new Set(groups.flatMap((g) => g.fileIds));
  return staged.map((s) => s.id).filter((id) => !claimed.has(id));
}

/**
 * Delete a group. Its files return to the pile — they are NOT discarded.
 * Nothing has been uploaded yet, but losing the creator's selection to a
 * mis-click is still the worse failure, and re-filing them is one press.
 */
export function removeClipGroup(
  groups: readonly ClipGroup[],
  id: string,
): readonly ClipGroup[] {
  return groups.filter((g) => g.id !== id);
}

/**
 * A file left the tray entirely (the creator removed it). Take it out of
 * whichever group held it, so no group can name a file that no longer exists.
 *
 * Returns the SAME array when nothing held it, so React skips the re-render.
 */
export function dropFile(
  groups: readonly ClipGroup[],
  fileId: string,
): readonly ClipGroup[] {
  if (!groups.some((g) => g.fileIds.includes(fileId))) return groups;
  return groups.map((g) =>
    g.fileIds.includes(fileId)
      ? { ...g, fileIds: g.fileIds.filter((id) => id !== fileId) }
      : g,
  );
}

/**
 * May the creator leave the organiser?
 *
 * `null` when they may. An EMPTY GROUP is the blocker, because it would mint a
 * post with no footage and the hand-off PATCH then 409s
 * ("Upload your clips before sending them to your editor") — an enabled control
 * that fails on the server, which is the shape this repo has shipped three
 * times.
 *
 * Leftover unassigned files are NOT a blocker. They are a warning the organiser
 * prints, because "I only want to send some of these" is a real intention.
 */
export function clipGroupsBlocker(groups: readonly ClipGroup[]): string | null {
  if (groups.length === 0) return "Make at least one video out of your clips.";
  if (groups.some((g) => g.fileIds.length === 0)) {
    return "Every video needs at least one clip. Fill it or remove it.";
  }
  return null;
}
