import { notFound } from "next/navigation";

import { BoostedDifferentiation } from "@/e2e/visual/harness-components/BoostedDifferentiation";

/**
 * Visual-verification harness — BOOSTED vs NORMAL on every shared surface.
 *
 * Owner, 2026-08-14: *"with boosted posts and campaigns make sure that the
 * planner slideout and other surfaces that share the normal post thing are
 * differentiated"* and *"make sure people understand that a boosted campaign
 * allows them to auto-post and auto-warm up when they try to upgrade"*.
 *
 * Every section pairs a boosted item with a normal one so the question the
 * screenshot has to answer — *can a tired human tell these apart at a glance?*
 * — is actually askable. See `e2e/visual/README.md` for the capture command.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default function BoostedDifferentiationHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-8">
        <div>
          <h1 className="text-heading-2 text-themed">
            Harness: boosted vs normal
          </h1>
          <p className="mt-1 text-body-sm text-themed-muted">
            Boosted and normal are two different fulfilment rails with different
            costs and different failure modes. Each block below puts them next
            to each other at the same size, in the same theme.
          </p>
        </div>
        <BoostedDifferentiation />
      </div>
    </div>
  );
}
