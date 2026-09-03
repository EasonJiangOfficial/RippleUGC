import { notFound } from "next/navigation";

import { DecideDirectionsHarness } from "./DecideDirectionsHarness";

/**
 * Visual-verification harness — THE THREE VISUAL DIRECTIONS FOR /pricing/decide.
 *
 * Owner, 2026-09-03: *"for the design can you execute all 3 and i'll see which
 * one looks good in the end."* This is the side-by-side. It renders the REAL
 * `<EarningsFlow />` — the same component, the same ten questions, the same
 * recommender — and only swaps the `direction` prop, which is the only thing
 * that differs between them.
 *
 * ⚠️ IT DOES NOT MOCK THE FLOW. A harness that re-implements the surface it is
 * verifying proves nothing about the surface. The switcher below changes one
 * prop and remounts; everything under it is production code.
 *
 * "Jump to reveal" seeds a sample month and opens on the result, so the three
 * reveals can be compared without answering ten questions three times.
 *
 * Gated out of production builds, like every harness surface.
 */
export const metadata = {
  title: "Harness: /pricing/decide visual directions",
};

export default function DecideDirectionsPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <DecideDirectionsHarness />;
}
