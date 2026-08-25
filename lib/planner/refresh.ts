/**
 * Same-document signal that planner rows changed outside the table.
 *
 * `PostPlannerTable`, `PostCalendar`, and the Auto Poster page listen for
 * this and refetch `GET /api/posts`. The Ripple agent confirms writes in
 * `AskProposalCard`, which lives in a different React tree (the HelpWidget
 * overlay), so those writes must dispatch this event or the open planner
 * stays stale until a full reload.
 *
 * Do not invent a second store. Dispatch this. That is the invalidate the
 * rest of the app already uses for planner writes.
 */
export const PLANNER_REFRESH_EVENT = "ripple:planner-refresh";

/** Tell every mounted planner view to refetch. No-op on the server. */
export function notifyPlannerRefresh(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(PLANNER_REFRESH_EVENT));
}
