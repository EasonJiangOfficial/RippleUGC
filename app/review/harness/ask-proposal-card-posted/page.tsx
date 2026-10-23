import { notFound } from "next/navigation";
import { AskProposalCardStates } from "@/e2e/visual/harness-components/AskProposalCardStates";

/**
 * Visual-verification harness — AskProposalCard fed a `phase: "POSTED"` blob.
 *
 * A focused sibling of `/review/harness/ask-proposal-card` so a screenshot can
 * prove the card does NOT sprout a Stage row or an "already posted" warning
 * for it. V2 rendered both; main has no write path that carries a per-row
 * phase, so the warning would promise a permanence nothing implements.
 * Gated out of production builds. See `e2e/visual/README.md`.
 */
export default function AskProposalCardPostedHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AskProposalCardStates only="pending-posted" />;
}
