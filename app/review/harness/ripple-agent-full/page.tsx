import { notFound } from "next/navigation";
import { RippleAgentHarness } from "@/e2e/visual/harness-components/RippleAgentHarness";

/**
 * Visual-verification harness — the full-screen Ripple agent for a PRO / MAX creator (the full agent).
 * Renders the REAL AskPanel in takeover mode against stubbed fixture data.
 * Gated out of production builds.
 */
export default function RippleAgentFullHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <RippleAgentHarness plan="max" />
  );
}
