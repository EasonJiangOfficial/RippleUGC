/**
 * The campaign-detail "Scheduled Posts" row-window contract, shared by
 * `GET /api/campaigns/[id]` (which enforces it) and the campaign page (which
 * filters against it and has to be able to SAY when it bit).
 *
 * ── THE DEFECT THIS EXISTS TO CLOSE (production, 2026-08-02) ──
 *
 * The route loaded `scheduledPosts: { orderBy: { scheduledAt: "desc" },
 * take: 20 }` and the page then dropped every FINISHED status from that
 * already-truncated slice. Two independent halves of one mistake:
 *
 *  1. The server chose rows by RECENCY while the client keeps rows by
 *     ACTIONABILITY. Those disagree in the worst possible direction —
 *     `scheduledAt DESC` sorts an OVERDUE post (the oldest scheduledAt, and
 *     the single most actionable row on the page) LAST, so it is the first
 *     thing the cap throws away. Probe over the exact old window: 15+
 *     campaigns hid actionable rows, and 2 live campaigns admitted ZERO
 *     actionable rows while having 11 and 1 — those pages rendered
 *     "No scheduled posts found." on top of overdue work.
 *  2. The truncation was SILENT. A display limit read as a count.
 *
 * Same class as the planner's 500-row window (fixed in 94870ef5 / PR #1235),
 * and fixed the same way: budget the cap on ACTIONABLE rows first, spend the
 * remainder on finished ones, and put the number of rows that did not fit on
 * the wire so the UI can say "N hidden" instead of implying zero.
 *
 * Client-safe: pure values, no server imports.
 */

/**
 * Maximum ScheduledPost rows `GET /api/campaigns/[id]` returns. Unchanged in
 * value — what changed is WHICH rows the budget is spent on.
 */
export const CAMPAIGN_SCHEDULED_POSTS_ROW_CAP = 20;

/**
 * Statuses the campaign page treats as DONE and removes from the Scheduled
 * Posts list — published content shows in the per-platform sections below;
 * cancelled / rejected are dead. SCHEDULED / PUBLISHING / FAILED (needs
 * retry) / PENDING_APPROVAL stay visible and actionable.
 *
 * ONE definition, imported by both sides. It used to be a literal in
 * `app/campaigns/[id]/page.tsx` that the server knew nothing about, which is
 * precisely how the server ended up spending its whole row budget on rows the
 * client was about to discard.
 */
export const CAMPAIGN_FINISHED_POST_STATUSES = [
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
  "CANCELLED",
  "REJECTED",
] as const;

export type CampaignFinishedPostStatus =
  (typeof CAMPAIGN_FINISHED_POST_STATUSES)[number];

/** True when the status is one the Scheduled Posts list drops. */
export function isFinishedCampaignPostStatus(status: string): boolean {
  return (CAMPAIGN_FINISHED_POST_STATUSES as readonly string[]).includes(status);
}

/** The subset of a row the wire comparator reads. */
export interface CampaignPostWireRow {
  id: string;
  scheduledAt: Date | string;
}

function timeOf(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/**
 * The canonical WIRE order of the campaign's `scheduledPosts` array:
 * `scheduledAt DESC, id ASC`.
 *
 * The route is now two capped legs (actionable rows first, finished rows only
 * with the budget left over), so the merged list is re-sorted in JS. This
 * comparator is that merge step, and it reproduces the ORIGINAL single-query
 * `orderBy: { scheduledAt: "desc" }` so a campaign under the cap gets the same
 * list it always got. `id ASC` is a tiebreak the old query lacked: two posts
 * routinely share a scheduled slot, and without it their relative order is
 * whatever Postgres happened to return that poll.
 */
export function compareCampaignPostWireOrder(
  a: CampaignPostWireRow,
  b: CampaignPostWireRow,
): number {
  const ta = timeOf(a.scheduledAt);
  const tb = timeOf(b.scheduledAt);
  if (ta !== tb) return tb - ta;
  return a.id.localeCompare(b.id);
}
