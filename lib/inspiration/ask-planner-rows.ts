/**
 * lib/inspiration/ask-planner-rows.ts — WHAT THE AGENT IS ALLOWED TO UN-PLAN.
 *
 * ═══ THE GAP THIS CLOSES ════════════════════════════════════════════════════
 * `propose_planner_rows` (#1431) gave the agent ADD and ATTACH. The owner asked
 * for a third verb — *"attach reference videos, get rid of some"* — and there
 * was no path to it: the agent could fill a planner and never tidy one.
 *
 * ═══ ⛔ THE LINE, AND IT IS ONE QUERY ═══════════════════════════════════════
 * A planner row is a removal candidate ONLY when every one of these holds. The
 * list lives here, once, so no caller can assemble a looser version of it:
 *
 *   1. `userId` is the asker's.        The agent never sees anyone else's rows.
 *   2. It is EMPTY (`videoId` is null) OR it has a reference video to take
 *      off.                            ⛳ DELETE still cannot destroy footage.
 *      `DELETE /api/posts/[id]` deletes the Supabase storage object for a row
 *      that has a video. The worker refuses `removeRefs` on a row with
 *      footage. `detachRefs` is the only action those rows may take.
 *   3. status is SCHEDULED or PENDING_APPROVAL. Never PUBLISHING / PUBLISHED /
 *      PARTIALLY_PUBLISHED — the delete door already 409s those, but they must
 *      not reach the card either: an offer the door will refuse is a broken
 *      promise, not a safe one.
 *   4. `editorHoldReason(row) === null`. A row out at an editor is somebody
 *      else's work in flight. The predicate is IMPORTED, never restated — see
 *      lib/posts/editor-hold.ts, which is the single authority on the publish
 *      path and stays the single authority here.
 *
 * Past SCHEDULED empty rows still show on the planner as missed slots. They
 * are a plan that did not happen, not a published record, so they stay listed.
 * Optional `campaignIds` narrows to a named UGC Deal.
 *
 * ═══ NO IDS EVER REACH THE MODEL ════════════════════════════════════════════
 * {@link formatPlannerRowBlock} prints a POSITION and a date. The model names
 * positions back; the worker maps them to `ScheduledPost.id`s it already holds.
 * There is no id-shaped field for a model to hallucinate into, which is the
 * same safety argument the `[n]` citation indices make on the add path.
 */
import { prisma } from "@/lib/prisma";
import {
  editorHoldReason,
  EDIT_HOLD_REQUEST_SELECT,
  type EditorHoldRow,
} from "@/lib/posts/editor-hold";
import { MAX_ASK_PROPOSAL_ROWS } from "@/lib/inspiration/ask-proposal";

/** Statuses a planner row may be un-planned from. Rule 3 above. */
export const REMOVABLE_POST_STATUSES = ["SCHEDULED", "PENDING_APPROVAL"] as const;

/** One row the agent may offer to un-plan. Carries no model-written text. */
export interface RemovablePlannerRow extends EditorHoldRow {
  id: string;
  scheduledAt: Date;
  description: string;
  referenceVideoId: string | null;
  campaignId: string | null;
  campaignName: string | null;
  /// Staged clips on this row. Part of {@link hasStagedFootage} — a row can
  /// carry a gigabyte of creator clips with `videoId` still null.
  editAssetCount: number;
}

/**
 * Does this row hold footage the creator would lose if it were deleted?
 *
 * A VIDEO **or** STAGED CLIPS. `videoId` alone is not the answer: clips
 * uploaded through ClipsHandoffPanel land as `PostEditAsset` rows and leave
 * `videoId` null until hand-off, and `PostEditAsset.post` is `onDelete:
 * Cascade`, so deleting the row destroys them — with no stored path left to
 * find the storage objects by.
 *
 * This exists as ONE predicate because the same question is asked in four
 * places (the prompt block, the pre-LLM refusal, the post-LLM re-check, and
 * the emptyOnly guard in DELETE /api/posts/[id]). They drifted apart once and
 * the creator lost clips the agent had called "empty (no footage)".
 */
export function hasStagedFootage(row: {
  videoId?: string | null;
  editAssetCount?: number;
}): boolean {
  return row.videoId != null || (row.editAssetCount ?? 0) > 0;
}

/**
 * Every planner row this creator could un-plan, soonest first, capped.
 *
 * Over-fetches 2x and filters with {@link editorHoldReason} because the hold is
 * a PREDICATE, not a column, and restating it as a `where` clause is exactly
 * how the two definitions drift apart. Under-filling when many rows are held is
 * the right failure: fewer candidates offered, never a held row offered.
 *
 * `now` is kept so existing callers and tests keep their signature. The query
 * no longer requires `scheduledAt > now`: today's empty rows whose slot time
 * has passed are still on the planner and are what "clear empty rows" means.
 */
export async function listRemovableRows(
  userId: string,
  limit: number = MAX_ASK_PROPOSAL_ROWS,
  now: Date = new Date(),
  campaignIds?: readonly string[],
  /**
   * Re-read THESE EXACT ROWS rather than taking another top-N.
   *
   * ⛳ WHY THIS EXISTS. The post-LLM re-check used to call this with no
   * arguments beyond the user, while the list the model was SHOWN had been
   * built with `campaignIds` and a limit. A second top-N over a different
   * filter is a different set: a row the model legitimately picked could be
   * absent from the re-read, and the caller drops any pick it cannot find —
   * so the creator's "clear the empty rows for this deal" silently did
   * nothing, or did less than it said, with no error.
   *
   * Passing ids makes the re-check answer the only question it is asking:
   * "are THESE rows still removable?" The staleness guard is unaffected — the
   * rows are still re-read from the database, and a row that gained footage
   * still fails `hasStagedFootage` on the fresh copy.
   */
  ids?: readonly string[],
): Promise<RemovablePlannerRow[]> {
  void now;
  const rows = await prisma.scheduledPost.findMany({
    where: {
      userId,
      status: { in: [...REMOVABLE_POST_STATUSES] },
      OR: [{ videoId: null }, { referenceVideoId: { not: null } }],
      ...(ids && ids.length > 0 ? { id: { in: [...ids] } } : {}),
      ...(campaignIds && campaignIds.length > 0
        ? { campaignId: { in: [...campaignIds] } }
        : {}),
    },
    orderBy: { scheduledAt: "asc" },
    take: limit * 2,
    select: {
      id: true,
      scheduledAt: true,
      description: true,
      referenceVideoId: true,
      campaignId: true,
      campaign: { select: { name: true } },
      // Read only so `editorHoldReason` can judge. Never rendered as an id.
      creativePhase: true, editClaimDueAt: true, editDeliveryDueAt: true,
      videoId: true,
      editedVideoId: true,
      // Reason 3 of the hold: without this the filter below fails open and
      // offers a row whose paid Ripple-pool edit is still out as an "ask"
      // candidate. See lib/posts/editor-hold.ts.
      plannedEditRequests: { select: EDIT_HOLD_REQUEST_SELECT },
      batchEditRequest: { select: EDIT_HOLD_REQUEST_SELECT },
      _count: { select: { editAssets: true } },
    },
  });
  return rows
    .filter((r) => editorHoldReason(r) === null)
    .slice(0, limit)
    .map((r) => ({
      id: r.id,
      scheduledAt: r.scheduledAt,
      description: r.description,
      referenceVideoId: r.referenceVideoId,
      campaignId: r.campaignId,
      campaignName: r.campaign?.name ?? null,
      creativePhase: r.creativePhase,
      videoId: r.videoId,
      editedVideoId: r.editedVideoId,
      editAssetCount: r._count.editAssets,
    }));
}

/**
 * One `[Planner row n]` block for the prompt. A position, a date, the first
 * words of the caption, and whether a reference is attached — enough for the
 * model to say which rows it means and nothing it could turn into an id.
 */
export function formatPlannerRowBlock(
  row: Pick<RemovablePlannerRow, "scheduledAt" | "description" | "referenceVideoId"> & {
    campaignName?: string | null;
    videoId?: string | null;
    editAssetCount?: number;
  },
  n: number,
): string {
  const caption = row.description.trim().replace(/\s+/g, " ").slice(0, 80);
  const empty = !hasStagedFootage(row);
  return [
    `[Planner row ${n}]`,
    `scheduled ${row.scheduledAt.toISOString()}`,
    row.campaignName ? `UGC Deal: ${row.campaignName}` : "no UGC Deal",
    caption ? `caption: ${caption}` : "no caption yet",
    row.referenceVideoId ? "reference video attached" : "no reference video",
    empty
      ? "empty (no footage). You may remove this row, or take the reference off."
      : "has footage. You may only take the reference video off. You cannot remove the row.",
  ].join(" | ");
}

/**
 * The prompt section. Always a string: an empty list still tells the model
 * the unplan tool exists, so it cannot claim add is the only planner action.
 */
export function formatPlannerRowsNote(
  rows: readonly RemovablePlannerRow[],
): string {
  const preamble =
    "You have unplan_planner_rows as well as propose_planner_rows. Add is not the only planner write. " +
    "unplan_planner_rows proposes a confirm card, the same pattern as add: NOTHING is deleted or detached until the creator presses Confirm. " +
    "removeRefs deletes an EMPTY row (no footage). detachRefs takes the reference video off an EXISTING row and keeps the row. " +
    "Never say you can only propose new rows. Never say the available planner action only proposes new rows.";
  if (rows.length === 0) {
    return (
      preamble +
      " There are currently no matching rows you may change (published rows, rows out at an editor, and rows with footage but no reference are not listed). " +
      "Tell the creator you found no matching rows to clear or detach."
    );
  }
  return (
    preamble +
    " Planner rows you may offer to change:\n\n" +
    rows.map((r, i) => formatPlannerRowBlock(r, i + 1)).join("\n")
  );
}
