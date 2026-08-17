import { notFound } from "next/navigation";

import { BoostedUpgradeCtaSurfaces } from "@/e2e/visual/harness-components/BoostedUpgradeCtaSurfaces";

/**
 * Visual-verification harness — the three boosted refusal surfaces that named
 * Pro and Max and shipped nothing to press. `?state=ineligible` (default) or
 * `?state=spent` picks the boosted picker's branch; see the harness component.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default async function BoostedUpgradeCtaHarness({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const { state } = await searchParams;
  return <BoostedUpgradeCtaSurfaces state={state ?? "ineligible"} />;
}
