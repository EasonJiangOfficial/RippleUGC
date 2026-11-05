import { notFound } from "next/navigation";

import { BrandPostingCalendarHarness } from "./BrandPostingCalendarHarness";

/**
 * Visual-verification harness for the brand dashboard's month posting
 * calendar (MonthPostingCalendar), with every intensity bucket on screen.
 *
 * Gated out of production. Fixture only. No query.
 */
export default function BrandPostingCalendarHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BrandPostingCalendarHarness />;
}
