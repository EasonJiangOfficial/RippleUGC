import { notFound } from "next/navigation";
import { LoadingIndicators } from "@/e2e/visual/harness-components/LoadingIndicators";

/**
 * Visual-verification harness — the inline RippleLoader in every state E2 is
 * about, including the `hideLabel` + reduced-motion combination that used to
 * render an EMPTY span. The capture script visits this route twice: once with
 * `prefers-reduced-motion: reduce` emulated and once without.
 *
 * Gated out of production builds.
 */
export default function LoadingIndicatorsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <LoadingIndicators />;
}
