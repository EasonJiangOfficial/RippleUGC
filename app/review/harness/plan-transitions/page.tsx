import { notFound } from "next/navigation";

import { PlanTransitionSurfaces } from "@/e2e/visual/harness-components/PlanTransitionSurfaces";

/**
 * Visual-verification harness — the plan-transition repairs. See
 * `e2e/visual/README.md` for the capture command.
 *
 * Two things could not be seen before this route existed:
 *   · `/billing`, because it did not exist at all, and now because it is an
 *     authenticated server component — the e2e login that would reach it
 *     WRITES to a `.env.local` that points at the PRODUCTION database.
 *   · The boosted upsells' REFUSAL states. The existing boosted harness only
 *     ever fed an eligible PRO fixture, so the branches that said "Upgrade to
 *     Pro or Max" with no link had never been rendered in front of anyone.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this route only exists under
 * `next dev`.
 */
export default function PlanTransitionsHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-4xl space-y-8">
        <div>
          <h1 className="text-heading-2 text-themed">
            Harness: plan transitions
          </h1>
          <p className="mt-1 text-body-sm text-themed-muted">
            The new /billing page in three states, and the three boosted upsells
            that were dead text. Every upsell below must show a control a
            creator can actually press.
          </p>
        </div>
        <PlanTransitionSurfaces />
      </div>
    </div>
  );
}
