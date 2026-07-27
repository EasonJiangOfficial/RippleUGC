import { notFound } from "next/navigation";
import { TRENDING_EMPTY } from "@/e2e/visual/fixtures/trending-now";
import { TrendingNowHarness } from "@/e2e/visual/harness-components/TrendingNowHarness";

/**
 * Visual-verification harness — "Trending Now", empty state for a niche with no popular-creator posts in range.
 * Renders the REAL TrendingNowSection against stubbed fixture data (see
 * e2e/visual/README.md and TrendingNowHarness.tsx). Gated out of production
 * builds.
 */
export default function TrendingNowHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return <TrendingNowHarness items={TRENDING_EMPTY} selectedNicheName={"Gambling"} />;
}
