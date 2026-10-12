import { notFound } from "next/navigation";

import { BoostedFacebookCrosspostWizardHarness } from "./BoostedFacebookCrosspostWizardHarness";

/**
 * Visual-verification harness: create/join wizard Step 6 (boosted) with the
 * "Cross-post to Facebook" switch. The REAL CreateWizardShell + StepPartnerCall,
 * fed a stubbed partner-call fetch. It starts ON (the default); the capture
 * drives the real switch to OFF.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query.
 */
export default function BoostedFacebookCrosspostWizardHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BoostedFacebookCrosspostWizardHarness />;
}
