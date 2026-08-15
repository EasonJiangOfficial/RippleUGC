/**
 * lib/editor/creator-request-queue.ts — ORDERING AND ATTENTION for the Editing
 * queue view (`/auto-edit`, the Queue tab).
 *
 * Owner, 2026-08-14: *"add a editing page too showing all things editing in
 * que, posts in post planner that are using auto editing should sync with stuff
 * in here, it should just be kinda a different view"*.
 *
 * ═══ THIS MODULE ADDS NO STATE, AND THAT IS THE POINT ══════════════════════
 * "A different view" is taken literally. There is no queue table, no mirror, no
 * cache and no reconciling job here — the queue IS `EditRequest` rows read
 * through `listCreatorEditRequests`, which is the same read the deliveries tab
 * and the planner row slideout already use. What this file contributes is
 * ORDER and one derived question ("does this need the creator?"), both computed
 * from fields already on the row. Nothing here can drift from the planner,
 * because there is nothing here to drift.
 *
 * Pure: types only, no Prisma, no `next/*`, no React. Callable from a server
 * component, a client component and a node test alike.
 */
import type { CreatorRequestDto } from "@/components/editing/edit-request-dto";

/**
 * How urgently a row wants the creator.
 *
 * Deliberately THREE buckets over the SEVEN states in
 * `CREATOR_REQUEST_STATE_META`, and it never replaces them: the seven states
 * are what each row SAYS, this is only what the list SORTS BY. A row still
 * renders its own exact label, so collapsing "refunded: nobody claimed it" and
 * "refunded: the editor didn't deliver" into one bucket here loses nothing the
 * creator can see.
 */
export type CreatorRequestAttention = "NEEDS_YOU" | "IN_FLIGHT" | "CLOSED";

/** Sort weight. Lower sorts first. */
const ATTENTION_RANK: Record<CreatorRequestAttention, number> = {
  NEEDS_YOU: 0,
  IN_FLIGHT: 1,
  CLOSED: 2,
};

/**
 * Which bucket one request falls in.
 *
 * ⚠️ `DELIVERED` SPLITS ON WHETHER THE CREATOR HAS ACTED, NOT ON THE STATUS
 * COLUMN. A delivered cut the creator has not yet put anywhere is the single
 * most actionable row on the page; the same row once it is on the planner is
 * finished work. `addedScheduledPostId` is the fact that separates them, and it
 * is resolved server-side by the SAME lookup `addDeliveredEditToPlanner` uses
 * to decide idempotently (`plannerRowsForDeliveries`) — so the button the queue
 * offers and the answer the server would give come from one fact, not two.
 *
 * ⚠️ A DELIVERED ROW WITH NO ASSET IS NOT ACTIONABLE. `hasDelivery` is
 * `Boolean(deliveredAssetPath)`; without it there is nothing to download and
 * nothing to add, so telling the creator to review it would send them to a
 * dead button.
 */
export function creatorRequestAttention(
  r: Pick<CreatorRequestDto, "state" | "hasDelivery" | "addedScheduledPostId">,
): CreatorRequestAttention {
  switch (r.state) {
    case "AVAILABLE":
    case "CLAIMED":
      return "IN_FLIGHT";
    case "DELIVERED":
      return r.hasDelivery && !r.addedScheduledPostId ? "NEEDS_YOU" : "CLOSED";
    // Both Q14 timeouts refunded the creator's credits and produced NO edit.
    // The video they wanted still does not exist, so the next move is theirs.
    case "TIMED_OUT_UNCLAIMED":
    case "TIMED_OUT_UNDELIVERED":
      return "NEEDS_YOU";
    // The creator withdrew it themselves, or it was cancelled outright. Neither
    // is waiting on them.
    case "WITHDRAWN":
    case "CANCELLED":
      return "CLOSED";
    default:
      // An unknown state from a newer server must never be silently promoted to
      // the top of the list nor buried; treat it as in flight and let its own
      // label speak.
      return "IN_FLIGHT";
  }
}

/**
 * A queue row: the request plus its bucket. The request object is passed
 * through UNCHANGED (never copied field-by-field) so a field added to
 * `CreatorRequestDto` reaches the renderer without a change here.
 */
export interface CreatorQueueRow {
  readonly request: CreatorRequestDto;
  readonly attention: CreatorRequestAttention;
}

/**
 * Order the creator's requests for the queue: what needs them first, then work
 * in flight, then closed work. Newest first inside each bucket.
 *
 * Returns a NEW array; never mutates the input (the caller holds the fetched
 * list in React state).
 */
export function orderCreatorQueue(
  requests: readonly CreatorRequestDto[],
): CreatorQueueRow[] {
  return requests
    .map((request) => ({ request, attention: creatorRequestAttention(request) }))
    .sort((a, b) => {
      const byRank = ATTENTION_RANK[a.attention] - ATTENTION_RANK[b.attention];
      if (byRank !== 0) return byRank;
      const at = Date.parse(a.request.createdAt);
      const bt = Date.parse(b.request.createdAt);
      // An unparseable date must not reorder the list arbitrarily — fall
      // through to the id so the order is total and stable across renders.
      if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return bt - at;
      return a.request.id.localeCompare(b.request.id);
    });
}

/**
 * "This job is holding a planner row." TRUE exactly when the row is one that
 * `EDIT_GATED_WHERE` (lib/posts/edit-gates.ts) selects.
 *
 * ⚠️ THE ANSWER IS NOT COMPUTED HERE. `isLiveAutoEditRequest` is imported from
 * the gate module and called on the same two columns (`autoEdit`, `status`)
 * that the Prisma predicate `LIVE_AUTO_EDIT_REQUEST` names — so this view and
 * the publish pipeline cannot disagree about which posts are "using auto
 * editing". Re-expressing the rule as `autoEdit && state !== "CANCELLED"` here
 * would have been the drift.
 *
 * The wire state is WIDER than the column (`CreatorRequestState` splits
 * CANCELLED into three outcomes by `cancelReason`), so the three cancelled
 * flavours are folded back to the column value before the gate sees them. That
 * fold is the inverse of `creatorRequestState` and is asserted against it in
 * the tests.
 */
export function holdsPlannerRow(
  r: Pick<CreatorRequestDto, "state" | "autoEdit" | "scheduledPostId">,
  isLive: (row: { autoEdit?: boolean | null; status?: string | null }) => boolean,
): boolean {
  if (!r.scheduledPostId) return false;
  return isLive({ autoEdit: r.autoEdit ?? false, status: toRequestStatus(r.state) });
}

/**
 * Fold a creator-facing state back to the raw `EditRequest.status` column.
 * The exact inverse of `creatorRequestState` (lib/editor/creator-requests.ts).
 */
export function toRequestStatus(state: CreatorRequestDto["state"]): string {
  switch (state) {
    case "TIMED_OUT_UNCLAIMED":
    case "TIMED_OUT_UNDELIVERED":
    case "WITHDRAWN":
    case "CANCELLED":
      return "CANCELLED";
    default:
      return state;
  }
}
