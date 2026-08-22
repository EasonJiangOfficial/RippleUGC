import { notFound } from "next/navigation";
import { AskLinkOnlyStates } from "@/e2e/visual/harness-components/AskLinkOnlyStates";

/**
 * Visual-verification harness — the link-only Ask (retrieval skipped, one
 * source: the pasted video) beside the comparative Ask it must not be
 * confused with. Shell-less so it renders without auth locally. Gated out of
 * production builds.
 */
export default function AskLinkOnlyHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AskLinkOnlyStates />;
}
