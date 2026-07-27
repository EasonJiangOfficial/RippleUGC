import { notFound } from "next/navigation";
import { TRENDING_FULL } from "@/e2e/visual/fixtures/trending-now";
import { TrendingNowHarness } from "@/e2e/visual/harness-components/TrendingNowHarness";

/**
 * Visual-verification harness — "Trending Now", full 24-item feed (All range) — two full pages plus a short third.
 * Renders the REAL TrendingNowSection against stubbed fixture data (see
 * e2e/visual/README.md and TrendingNowHarness.tsx). Gated out of production
 * builds.
 */
export default function TrendingNowHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return <TrendingNowHarness items={TRENDING_FULL} selectedNicheName={null} />;
}
