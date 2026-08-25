import { notFound } from "next/navigation";

import { AnalyticsDayCalendarsHarness } from "./AnalyticsDayCalendarsHarness";

/**
 * Visual-verification harness for analytics Posts-by-day / Views-by-day
 * ChartCards beside the live donut and line card language.
 *
 * Gated out of production. Fixture only. No query.
 */
export default function AnalyticsDayCalendarsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AnalyticsDayCalendarsHarness />;
}
