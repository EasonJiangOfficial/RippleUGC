import { notFound } from "next/navigation";

import { FinancesEarningsCalendarHarness } from "./FinancesEarningsCalendarHarness";

/**
 * Visual-verification harness for the Finances money calendar.
 * Gated out of production. Fixture only. No query.
 */
export default function FinancesEarningsCalendarHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <FinancesEarningsCalendarHarness />;
}
