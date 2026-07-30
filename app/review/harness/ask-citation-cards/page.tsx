import { notFound } from "next/navigation";
import { AskCitationCardStates } from "@/e2e/visual/harness-components/AskCitationCardStates";

/**
 * Visual-verification harness — Ask Sources citation cards, covering the
 * creator card's niche + campaign chip row (2026-07-29). Shell-less so it
 * renders without auth locally. Gated out of production builds.
 */
export default function AskCitationCardsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AskCitationCardStates />;
}
