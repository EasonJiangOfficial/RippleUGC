import { notFound } from "next/navigation";
import { AskPanelHarness } from "@/e2e/visual/harness-components/AskPanelHarness";

/**
 * Visual-verification harness — Ask console suggestion chips with ZERO
 * campaigns and ZERO niches: the general-only fallback row
 * (buildAskSuggestions returns exactly GENERAL_ASK_SUGGESTIONS). Renders the
 * REAL AskPanel against stubbed fixture data. Gated out of production builds.
 */
export default function AskPanelGeneralFallbackHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return <AskPanelHarness campaigns={[]} niches={[]} />;
}
