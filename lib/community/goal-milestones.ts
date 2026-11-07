export type GoalMilestone = "start" | "halfway" | "day-before";

interface GoalDates {
  createdAt: Date;
  weekStartDate: Date;
  dueDate: Date;
}

const DAY_MS = 86_400_000;
/** Day-before must land more than this after the start, or the two pings collide. */
export const MILESTONE_MIN_GAP_MS = 60 * 60 * 1000;

export function milestoneTimes({ createdAt, weekStartDate, dueDate }: GoalDates): {
  start: Date;
  halfway: Date | null;
  dayBefore: Date | null;
  dueEnd: Date;
} {
  const start = new Date(Math.max(createdAt.getTime(), weekStartDate.getTime()));
  const dueEnd = new Date(dueDate.getTime() + DAY_MS);
  const dayBeforeAt = new Date(dueDate.getTime() - DAY_MS + 14 * 60 * 60 * 1000);
  const dayBefore = dayBeforeAt.getTime() > start.getTime() + MILESTONE_MIN_GAP_MS ? dayBeforeAt : null;
  const duration = dueEnd.getTime() - start.getTime();
  const halfwayAt = new Date(start.getTime() + duration / 2);
  const halfway = duration >= 2 * DAY_MS && dayBefore && halfwayAt < dayBefore
    ? halfwayAt
    : null;
  return { start, halfway, dayBefore, dueEnd };
}

export function planMilestonePing(
  goal: GoalDates,
  sent: { start: Date | null; halfway: Date | null; dayBefore: Date | null },
  now: Date,
): { send: GoalMilestone | null; stamp: GoalMilestone[] } {
  const times = milestoneTimes(goal);
  const milestones = [
    { milestone: "start", time: times.start, sentAt: sent.start },
    { milestone: "halfway", time: times.halfway, sentAt: sent.halfway },
    { milestone: "day-before", time: times.dayBefore, sentAt: sent.dayBefore },
  ] as const;
  const stamp: GoalMilestone[] = [];
  let send: GoalMilestone | null = null;
  // Applicable times are strictly ordered, so at most one ping goes per run.
  for (const { milestone, time, sentAt } of milestones) {
    if (sentAt !== null) continue;
    if (time === null || time <= now) {
      stamp.push(milestone);
      if (time !== null) send = milestone;
    }
  }
  // An unsent start always goes first (through the due day): a catch-up
  // announces the goal once, with its deadline, and stamps the rest.
  if (stamp.includes("start")) return { send: now < times.dueEnd ? "start" : null, stamp };
  // Otherwise the latest due one wins; halfway and day-before are stale once
  // the due day has begun.
  return { send: now >= goal.dueDate ? null : send, stamp };
}
