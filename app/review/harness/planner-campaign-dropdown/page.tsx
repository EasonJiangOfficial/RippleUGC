"use client";

import { notFound } from "next/navigation";
import { PlannerCampaignDropdownStates } from "@/e2e/visual/harness-components/PlannerCampaignDropdownStates";

/**
 * Visual-verification harness — the campaign picker on the Auto Poster
 * slideout, backported from V2's shadcn `Select` dropdown. See
 * `e2e/visual/README.md` and PlannerCampaignDropdownStates.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`.
 */
export default function PlannerCampaignDropdownHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerCampaignDropdownStates />;
}
