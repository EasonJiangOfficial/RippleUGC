import { notFound } from "next/navigation";

import { CreatorTargetCalendarStates } from "@/e2e/visual/harness-components/CreatorTargetCalendarStates";

/**
 * Visual-verification harness for the coach's daily video target calendar
 * (components/org/CreatorTargetCalendar.tsx), the REAL component over a
 * stubbed fetch. `?state=new`: the screenshot creator (one TikTok account,
 * one UGC deal, two videos). Default: an active student's month.
 * Gated out of production. Fixture only. No query.
 */
export default async function CreatorTargetCalendarHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  return <CreatorTargetCalendarStates state={sp.state === "new" ? "new" : "active"} />;
}
