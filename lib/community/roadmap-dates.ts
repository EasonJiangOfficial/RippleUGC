/**
 * Pure roadmap date/window helpers — NO prisma import, so this module is safe to
 * import from BOTH server code and "use client" components (e.g. the leader
 * builder). `lib/community/roadmap.ts` re-exports these for server callers.
 *
 * Day model: a step has a DUE window `[startDayOffset, dueDayOffset]` in whole
 * days from the member's join date. `dueDayOffset` is the END = the deadline
 * (drives overdue). `startDayOffset` is nullable: null ⇒ a single-day step
 * (start = dueDayOffset). The UI shows 1-indexed days (offset 0 = "Day 1").
 */

export type StepStatus = "done" | "overdue" | "due" | "upcoming";

/** Due date for a step = the member's join date + a whole-day offset. */
export function dueDateFor(joinedAt: Date, dayOffset: number): Date {
  return new Date(joinedAt.getTime() + dayOffset * 24 * 60 * 60 * 1000);
}

/** Calendar-day status of a step given its due (deadline) date + completion. */
export function stepStatus(
  due: Date,
  completedAt: Date | null,
  now: Date,
): StepStatus {
  if (completedAt) return "done";
  const dueDay = Math.floor(due.getTime() / 86400000);
  const nowDay = Math.floor(now.getTime() / 86400000);
  if (dueDay < nowDay) return "overdue";
  if (dueDay === nowDay) return "due";
  return "upcoming";
}

/** Week label derived from a day offset (days 0–6 = Week 1, 7–13 = Week 2…). */
export function weekIndexFor(dayOffset: number): number {
  return Math.floor(Math.max(0, dayOffset) / 7) + 1;
}

/** The window START offset for a step — the start, or the deadline if single-day. */
export function startOffsetOf(step: {
  startDayOffset: number | null;
  dueDayOffset: number;
}): number {
  return step.startDayOffset ?? step.dueDayOffset;
}

/**
 * Human label for a step's day window, 1-indexed:
 *  - single day  → "Day 3"
 *  - a range     → "Days 1–3"
 * Treats start ≥ end (incl. null) as a single day on the deadline.
 */
export function formatDayRange(
  startDayOffset: number | null,
  dueDayOffset: number,
): string {
  const endDay = dueDayOffset + 1;
  const startDay = (startDayOffset ?? dueDayOffset) + 1;
  return startDay >= endDay ? `Day ${endDay}` : `Days ${startDay}–${endDay}`;
}

/**
 * The value to PERSIST for `startDayOffset`: null for a single-day step (start
 * absent OR start ≥ end), else the start. Does NOT validate start > end — the
 * caller rejects that before persisting; this only canonicalizes a valid window.
 */
export function canonicalStartOffset(
  startDayOffset: number | null | undefined,
  dueDayOffset: number,
): number | null {
  if (startDayOffset == null) return null;
  return startDayOffset < dueDayOffset ? startDayOffset : null;
}
