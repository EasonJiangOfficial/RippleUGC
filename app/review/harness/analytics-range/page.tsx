import { notFound } from "next/navigation";

import { AnalyticsRangeHarness } from "./AnalyticsRangeHarness";

/**
 * Visual-verification harness — the analytics range controls.
 *
 * The creator analytics page is behind auth and needs a seeded creator with
 * posts, so its range row cannot be photographed by a headless capture. This
 * public dev-only route renders the SHIPPED `SegmentedTabs` and
 * `CustomRangePicker` — never a copy — so the two states the owner asked about
 * can be seen: the custom range OPEN (our own calendar, not the OS one), and
 * the Earnings tile's equal-width segments.
 *
 * Gated out of production builds. It holds no data and makes no query.
 */
export default function AnalyticsRangeHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AnalyticsRangeHarness />;
}
