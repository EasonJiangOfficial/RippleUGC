import { notFound } from "next/navigation";

import { DealCapSurfaces } from "@/e2e/visual/harness-components/DealCapSurfaces";

/**
 * Visual-verification harness — the UGC-Deal cap (owner, 2026-09-02).
 *
 * The two states the pricing card cannot show: what a capped creator reads when
 * they try to create one too many, and the downgrade chooser they are held on
 * when a plan change leaves them over the cap. See the component's docblock for
 * why the chooser is the REAL page with a stubbed fetch.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default function DealCapHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <div>
          <h1 className="text-heading-2 text-themed">Harness: UGC Deal cap</h1>
          <p className="mt-1 text-body-sm text-themed-muted">
            Lite holds 3 UGC Deals, Pro holds 5, boosted or normal. Nothing is
            ever deleted to enforce that.
          </p>
        </div>
        <DealCapSurfaces />
      </div>
    </div>
  );
}
