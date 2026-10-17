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

import { SWELLO_EDITABLE_REMOTE_STATUSES, swelloEditLocked } from "@/lib/swello/edit-lock";
import { BOOSTED_MIN_LEAD_MINUTES, HELD_BOOSTED_MIN_LEAD_MINUTES } from "@/lib/scheduling/lead-time";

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
  /** Raw column: "SWELLO" = the post is at the posting partner (PATCH takes the remote-edit branch). */
  readonly publishTransport?: string | null;
  /**
   * The per-account times Swello returned. Accounts whose schedule is dead
   * (FAILED / CANCELLED) are skipped, as the server skips them; at Swello a
   * live account with no returned time or a non-editable Swello status refuses.
   */
  readonly targets?: ReadonlyArray<{ readonly status?: string | null; readonly remoteScheduledFor?: string | null; readonly providerStatus?: string | null }> | null;
  readonly now?: number;
}

export function canRescheduleInline({
  status,
  isPlaceholder,
  description,
  publishTransport,
  targets,
  now,
}: InlineRescheduleArgs): boolean {
  if (isPlaceholder) return false;
  if (
    typeof description === "string" &&
    description.startsWith(TUTORIAL_DESCRIPTION_PREFIX)
  ) {
    return false;
  }
  if (!(INLINE_RESCHEDULABLE_STATUSES as readonly string[]).includes(status)) return false;
  // At Swello the PATCH route refuses a new time for a denied post (409
  // POST_REJECTED) and for any live account inside Swello's 2h lock (423).
  if (publishTransport === "SWELLO" && status === "REJECTED") return false;
  const live = (targets ?? []).filter(target => !["FAILED", "CANCELLED"].includes(target.status ?? ""));
  if (publishTransport === "SWELLO" && live.some(target =>
    // No returned time = no Swello receipt for that account: 409 GROUP_NOT_CONFIRMED.
    !target.remoteScheduledFor || !Number.isFinite(Date.parse(target.remoteScheduledFor)) ||
    // Swello moved it past scheduled/queued/assigned: 409 TERMINAL.
    (target.providerStatus != null && !SWELLO_EDITABLE_REMOTE_STATUSES.includes(target.providerStatus)))) return false;
  return !swelloEditLocked(live.map(target => target.remoteScheduledFor), now);
}

/**
 * The earliest time the row's calendar offers, in minutes from now: the held
 * Boosted floor (HELD_BOOSTED_MIN_LEAD_MS, ruling 2026-10-17) for a held
 * Boosted row, the 3-hour Boosted floor otherwise, and none off the Boosted
 * rail. The same rule the post page and the slideout pass to the picker, so
 * the row cannot offer a time PATCH answers 400 BOOSTED_HELD_MIN_LEAD_TIME.
 */
export function inlineRescheduleMinLeadMinutes(row: { readonly premiumRail?: boolean | null; readonly status: string }): number {
  if (row.premiumRail !== true) return 0;
  return row.status === "PENDING_APPROVAL" ? HELD_BOOSTED_MIN_LEAD_MINUTES : BOOSTED_MIN_LEAD_MINUTES;
}
