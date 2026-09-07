import { notFound } from "next/navigation";

import { BoostedInclusionCap } from "@/e2e/visual/harness-components/BoostedInclusionCap";

/**
 * Visual-verification harness — PRO's three included boosted UGC Deals, MAX's
 * unlimited, and the refusal at the cap (owner, 2026-08-31).
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default function BoostedInclusionCapHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BoostedInclusionCap />;
}
