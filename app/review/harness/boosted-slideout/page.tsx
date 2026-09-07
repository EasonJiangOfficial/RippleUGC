import { notFound } from "next/navigation";

import { BoostedSlideoutStates } from "@/e2e/visual/harness-components/BoostedSlideoutStates";

/**
 * Visual-verification harness — the planner slideout on a BOOSTED campaign vs
 * a NORMAL one. See the harness component for the `?state=` values,
 * including ineligible, rail-locked, and credit-short gates.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default async function BoostedSlideoutHarness({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const { state } = await searchParams;
  return <BoostedSlideoutStates state={state ?? "create-boosted"} />;
}
