import { notFound } from "next/navigation";
import { DealFilterHarness } from "./DealFilterHarness";

/**
 * Visual-verification harness — the Inspiration page's UGC deal filter
 * (owner, 2026-10-28). Renders the REAL InspirationCreatorsPage against
 * stubbed fixtures (see ./DealFilterHarness.tsx). Pick "Phrasly" in the deal
 * select for filled sections, "Gym reels" for the empty states.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default function InspirationDealFilterHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <DealFilterHarness />;
}
