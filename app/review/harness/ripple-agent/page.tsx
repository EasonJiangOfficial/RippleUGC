import { notFound } from "next/navigation";
import { RippleAgentHarness } from "@/e2e/visual/harness-components/RippleAgentHarness";

/**
 * Visual-verification harness — the merged Ripple agent. Renders the REAL
 * HelpWidget trigger and the REAL AskPanel takeover against stubbed fetches.
 * Gated out of production builds.
 *
 * `?plan=free` renders the help-only agent (every research command greyed with
 * the reason); anything else renders the full agent.
 */
export default async function RippleAgentHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const { plan } = await searchParams;
  return <RippleAgentHarness plan={plan === "free" ? "free" : "max"} />;
}
