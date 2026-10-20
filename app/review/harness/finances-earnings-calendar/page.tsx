import { notFound } from "next/navigation";

import { FinancesEarningsCalendarHarness } from "./FinancesEarningsCalendarHarness";

/**
 * Visual-verification harness for the Finances money calendar.
 * `?state=empty`: a month with no earnings (every miss priced by fallback).
 * `?state=floor`: no source has a rate, so every miss prices at the floor.
 * `?state=navigating`: pager on Jul 2026, August still up, grid dimmed.
 * `?state=july`: the settled July month.
 * Gated out of production. Fixture only. No query.
 */
export default async function FinancesEarningsCalendarHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  return (
    <FinancesEarningsCalendarHarness
      empty={sp.state === "empty"}
      floor={sp.state === "floor"}
      nav={
        sp.state === "navigating" || sp.state === "july" ? sp.state : undefined
      }
    />
  );
}
