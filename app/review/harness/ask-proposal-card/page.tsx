import { notFound } from "next/navigation";
import { AskProposalCardStates } from "@/e2e/visual/harness-components/AskProposalCardStates";

/**
 * Visual-verification harness — AskProposalCard, all eight panels (the six
 * card states, with `applied` shown in both of its readings: a fresh apply and
 * a replay, which is the distinction the card exists to keep honest).
 *
 * Renders the REAL component against a stubbed `window.fetch`. Gated out of
 * production builds. See `e2e/visual/README.md`.
 */
export default function AskProposalCardHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AskProposalCardStates />;
}
