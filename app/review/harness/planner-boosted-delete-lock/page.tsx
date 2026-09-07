import { notFound } from "next/navigation";
import { PlannerBoostedDeleteLock } from "@/e2e/visual/harness-components/PlannerBoostedDeleteLock";

/**
 * Visual-verification harness — the boosted change freeze on the planner row's
 * delete control. See `e2e/visual/README.md`.
 *
 * Renders the REAL `PostPlannerTable` against stubbed fixture data (its `fetch`
 * is stubbed in the browser), so nothing here queries a database. Gated out of
 * production builds: this route only exists under `next dev`.
 */
export default function PlannerBoostedDeleteLockHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-4">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: boosted rows lock their delete inside 3 hours
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            The first row is boosted and goes live in 40 minutes, so its hover
            X is dead and carries the reason. The second is boosted but 5 hours
            out, so it deletes normally. The third is a normal post 40 minutes
            out: never frozen, because nobody is holding a phone for it, and it
            wears no BOOSTED pill either. The last two carry the remaining
            badge cases: a boosted deal where the row never chose a rail (it
            follows the deal, so it is badged), and a normal deal whose row
            stores a stray rail flag (never badged).
          </p>
        </div>
        <PlannerBoostedDeleteLock />
      </div>
    </div>
  );
}
