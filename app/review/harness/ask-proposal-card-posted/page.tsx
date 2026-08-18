import { notFound } from "next/navigation";
import { AskProposalCardStates } from "@/e2e/visual/harness-components/AskProposalCardStates";

/**
 * Visual-verification harness — AskProposalCard with Stage = Posted.
 *
 * A focused sibling of `/review/harness/ask-proposal-card` so a screenshot can
 * judge the Stage row and the Posted warning without the other eight panels.
 * Gated out of production builds. See `e2e/visual/README.md`.
 */
export default function AskProposalCardPostedHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AskProposalCardStates only="pending-posted" />;
}
