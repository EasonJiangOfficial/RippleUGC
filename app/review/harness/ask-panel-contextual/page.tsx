import { notFound } from "next/navigation";
import {
  ASK_CONTEXTUAL_CAMPAIGNS,
  ASK_CONTEXTUAL_NICHES,
} from "@/e2e/visual/fixtures/ask-suggestions";
import { AskPanelHarness } from "@/e2e/visual/harness-components/AskPanelHarness";

/**
 * Visual-verification harness — Ask console contextual suggestion chips with
 * both campaign and niche data present (a mix of tiers, plus one very long
 * campaign name to prove the chip row doesn't blow out). Renders the REAL
 * AskPanel against stubbed fixture data. Gated out of production builds.
 */
export default function AskPanelContextualHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <AskPanelHarness
      campaigns={ASK_CONTEXTUAL_CAMPAIGNS}
      niches={ASK_CONTEXTUAL_NICHES}
    />
  );
}
