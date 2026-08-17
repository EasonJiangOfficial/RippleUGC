import { notFound } from "next/navigation";
import {
  ASK_CONTEXTUAL_CAMPAIGNS,
  ASK_CONTEXTUAL_NICHES,
} from "@/e2e/visual/fixtures/ask-suggestions";
import { RippleAgentHarness } from "@/e2e/visual/harness-components/RippleAgentHarness";

/**
 * Visual-verification harness — the full-screen Ripple agent for a PAYING LITE creator: the limited
 * agent, where every Pro-only command is visible, greyed, carrying its reason
 * and an upgrade path. Nothing is hidden.
 * Renders the REAL AskPanel in takeover mode against stubbed fixture data.
 * Gated out of production builds.
 */
export default function RippleAgentLimitedHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <RippleAgentHarness
      access="limited"
      campaigns={ASK_CONTEXTUAL_CAMPAIGNS}
      niches={ASK_CONTEXTUAL_NICHES}
    />
  );
}
