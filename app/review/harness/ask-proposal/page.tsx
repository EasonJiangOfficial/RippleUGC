import { notFound } from "next/navigation";

import { AskProposalHarness } from "@/e2e/visual/harness-components/AskProposalHarness";

/**
 * Visual-verification harness — the Ask agent's confirm card, in every state
 * it can be in. Renders the REAL `AskProposalCard` against a stubbed
 * `window.fetch` (the proposal store is Redis-backed and `.env.local` points
 * at PRODUCTION, so no request may reach a server). Gated out of production
 * builds.
 */
export default function AskProposalHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AskProposalHarness />;
}
