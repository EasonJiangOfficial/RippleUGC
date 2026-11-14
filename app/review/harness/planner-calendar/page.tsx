import { notFound } from "next/navigation";
import { PlannerCalendarHarness } from "./PlannerCalendarHarness";

/**
 * Visual-verification harness — the Metricool-style planner calendar
 * (`components/posts/PostCalendar.tsx`) with earnings on. Stubbed fetch, no
 * database. Gated out of production builds: this route only exists under
 * `next dev`.
 *
 *   ?view=month   opens the Month view (default Week; below 640px the agenda)
 *   ?earnings=0   earnings off
 *   ?finances=fail  the finances read fails (earnings hide, calendar stays)
 *   ?empty=1      no posts
 */
export default function PlannerCalendarHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerCalendarHarness />;
}
