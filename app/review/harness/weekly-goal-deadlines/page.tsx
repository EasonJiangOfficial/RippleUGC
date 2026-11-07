import { notFound } from "next/navigation";

import { WeeklyGoalDeadlinesHarness } from "./WeeklyGoalDeadlinesHarness";

/**
 * Visual-verification harness for goal deadlines (owner 2026-11-07: "allow me
 * to set when the deadline of the goal is"): the REAL leader editor, the REAL
 * student Weekly goals tab and dashboard card, and the REAL Discord alert
 * routing grid, over an in-memory fake of their routes. Dates are relative to
 * today, so the fixture never rots:
 *
 *   a weekly goal due this Sunday, a /goal-set goal due Friday next week, a
 *   goal set LAST week that is still open and runs into this one (due
 *   yesterday, so overdue; due today on a Monday), a goal due today, a done
 *   goal, and an old goal that must NOT show this week. Lists use the
 *   student-summary order: open by deadline, done last.
 */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return <WeeklyGoalDeadlinesHarness />;
}
