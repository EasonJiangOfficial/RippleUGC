/**
 * Which planner rows may have their date/time changed FROM THE ROW.
 *
 * Owner 2026-08-02: *"same with the date and time, use the calendar component
 * thats already built and just have it show up when I hover"* — the phase
 * pill's new hover affordance, applied to the DATE column.
 *
 * The affordance must only appear where the write would actually succeed.
 * `PATCH /api/posts/[id]` gates every mutating field (`scheduledAt` included)
 * behind `editableStatuses`, and separately 403s any tutorial post. A hover
 * calendar on a PUBLISHED row would open, accept a date, and then 409 —
 * a control that looks live and isn't is the same class of defect as the
 * "Assign Staff" button the redesign deleted for being unable to assign staff.
 *
 * Kept as a pure function next to the table so the two lists (here and the
 * route) can be diffed by eye, and so the rule is testable without a DOM.
 */

/**
 * Mirrors `editableStatuses` in `app/api/posts/[id]/route.ts`. If that list
 * ever changes, this one changes with it — the route stays the authority; this
 * only decides whether to draw the control.
 */
export const INLINE_RESCHEDULABLE_STATUSES = [
  "SCHEDULED",
  "FAILED",
  "PENDING_APPROVAL",
  "REJECTED",
] as const;

/** Same marker the PATCH route uses to identify a tutorial row. */
export const TUTORIAL_DESCRIPTION_PREFIX = "[Tutorial] ";

export interface InlineRescheduleArgs {
  readonly status: string;
  /**
   * Synthetic quota placeholder — not a real ScheduledPost, so a PATCH to
   * `/api/posts/placeholder:…` would 404.
   */
  readonly isPlaceholder?: boolean;
  readonly description?: string | null;
}

export function canRescheduleInline({
  status,
  isPlaceholder,
  description,
}: InlineRescheduleArgs): boolean {
  if (isPlaceholder) return false;
  if (
    typeof description === "string" &&
    description.startsWith(TUTORIAL_DESCRIPTION_PREFIX)
  ) {
    return false;
  }
  return (INLINE_RESCHEDULABLE_STATUSES as readonly string[]).includes(status);
}
