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
 *   2. `videoId` is null.              ⛳ THE LOAD-BEARING RULE. `DELETE
 *      /api/posts/[id]` deletes the Supabase storage object for a row that has
 *      a video, and that is irreversible. The agent may UN-PLAN; it may never
 *      destroy footage. A videoless row has no storage object and no targets.
 *   3. status is SCHEDULED or PENDING_APPROVAL. Never PUBLISHING / PUBLISHED /
 *      PARTIALLY_PUBLISHED — the delete door already 409s those, but they must
 *      not reach the card either: an offer the door will refuse is a broken
 *      promise, not a safe one.
 *   4. `scheduledAt` is in the future. The past is a record, not a plan.
 *   5. `editorHoldReason(row) === null`. A row out at an editor is somebody
 *      else's work in flight. The predicate is IMPORTED, never restated — see
 *      lib/posts/editor-hold.ts, which is the single authority on the publish
 *      path and stays the single authority here.
 *
 * ═══ NO IDS EVER REACH THE MODEL ════════════════════════════════════════════
 * {@link formatPlannerRowBlock} prints a POSITION and a date. The model names
 * positions back; the worker maps them to `ScheduledPost.id`s it already holds.
 * There is no id-shaped field for a model to hallucinate into, which is the
 * same safety argument the `[n]` citation indices make on the add path.
 */
import { prisma } from "@/lib/prisma";
import { editorHoldReason, type EditorHoldRow } from "@/lib/posts/editor-hold";
import { MAX_ASK_PROPOSAL_ROWS } from "@/lib/inspiration/ask-proposal";

/** Statuses a planner row may be un-planned from. Rule 3 above. */
export const REMOVABLE_POST_STATUSES = ["SCHEDULED", "PENDING_APPROVAL"] as const;

/** One row the agent may offer to un-plan. Carries no model-written text. */
export interface RemovablePlannerRow extends EditorHoldRow {
  id: string;
  scheduledAt: Date;
  description: string;
  referenceVideoId: string | null;
}

/**
 * Every planner row this creator could un-plan, soonest first, capped.
 *
 * Over-fetches 2x and filters with {@link editorHoldReason} because the hold is
 * a PREDICATE, not a column, and restating it as a `where` clause is exactly
 * how the two definitions drift apart. Under-filling when many rows are held is
 * the right failure: fewer candidates offered, never a held row offered.
 */
export async function listRemovableRows(
  userId: string,
  limit: number = MAX_ASK_PROPOSAL_ROWS,
  now: Date = new Date(),
): Promise<RemovablePlannerRow[]> {
  const rows = await prisma.scheduledPost.findMany({
    where: {
      userId,
      // Rule 2 — the footage line. Nothing below this matters as much.
      videoId: null,
      status: { in: [...REMOVABLE_POST_STATUSES] },
      scheduledAt: { gt: now },
    },
    orderBy: { scheduledAt: "asc" },
    take: limit * 2,
    select: {
      id: true,
      scheduledAt: true,
      description: true,
      referenceVideoId: true,
      // Read only so `editorHoldReason` can judge. Never rendered.
      creativePhase: true,
      videoId: true,
      editedVideoId: true,
    },
  });
  return rows.filter((r) => editorHoldReason(r) === null).slice(0, limit);
}

/**
 * One `[Planner row n]` block for the prompt. A position, a date, the first
 * words of the caption, and whether a reference is attached — enough for the
 * model to say which rows it means and nothing it could turn into an id.
 */
export function formatPlannerRowBlock(
  row: Pick<RemovablePlannerRow, "scheduledAt" | "description" | "referenceVideoId">,
  n: number,
): string {
  const caption = row.description.trim().replace(/\s+/g, " ").slice(0, 80);
  return [
    `[Planner row ${n}]`,
    `scheduled ${row.scheduledAt.toISOString()}`,
    caption ? `caption: ${caption}` : "no caption yet",
    row.referenceVideoId ? "reference video attached" : "no reference video",
  ].join(" — ");
}

/** The prompt section, or undefined when the creator has nothing removable. */
export function formatPlannerRowsNote(
  rows: readonly RemovablePlannerRow[],
): string | undefined {
  if (rows.length === 0) return undefined;
  return (
    "Planner rows you may offer to remove (empty future rows only — rows with " +
    "footage, published rows and rows out at an editor are not listed and " +
    "cannot be touched):\n\n" +
    rows.map((r, i) => formatPlannerRowBlock(r, i + 1)).join("\n")
  );
}
