import { notFound } from "next/navigation";

import { EarningsChartHarness } from "./EarningsChartHarness";

/**
 * Visual-verification harness — THE EARNINGS CHART'S EMPTY STATE.
 *
 * `/finances` is behind auth, so it cannot be photographed by a headless
 * capture. Worse, its empty case needs a creator whose published posts all sit
 * OUTSIDE the selected window — the exact state that stayed invisible through
 * fourteen design rounds because the test account had no recent posts, and
 * which hid a chart-colour defect until round thirteen.
 *
 * This route is public (every `/review/harness/*` route is) and renders the
 * SHIPPED `UnifiedEarningsChart` — never a copy — in all three states: empty,
 * real data, and projected-with-no-earnings-yet.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query — every fixture is a literal.
 */
export default function EarningsChartHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <EarningsChartHarness />;
}
