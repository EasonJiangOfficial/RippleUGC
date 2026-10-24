import { notFound } from "next/navigation";
import { BatchResultsReviewLinks } from "@/e2e/visual/harness-components/BatchResultsReviewLinks";

/**
 * Visual-verification harness — the batch results screen's review links: a
 * live card, a rate-limited row, and a brand deal with approval off (no link).
 * Gated out of production builds.
 */
export default function BatchResultsReviewLinksHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BatchResultsReviewLinks />;
}
