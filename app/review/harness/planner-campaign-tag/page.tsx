import { notFound } from "next/navigation";
import { PlannerCampaignTagRows } from "@/e2e/visual/harness-components/PlannerCampaignTagRows";

/**
 * Visual-verification harness — the campaign-name tag on planner rows.
 * See `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Renders the REAL `PostPlannerTable` against stubbed fixture data (its
 * `fetch` is stubbed in the browser), so nothing here queries a database.
 * Gated out of production builds: `next build` / `next start` / every
 * Vercel deploy run with NODE_ENV=production, so this route only exists
 * under `next dev`.
 */
export default function PlannerCampaignTagHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-4">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: campaign name tag on planner rows
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            The real <code>PostPlannerTable</code>, default (flat, date-grouped)
            view. Three rows each belong to a different campaign — the
            campaign name now renders under the title, next to a dot in the
            same colour as the row&apos;s left border. One row (Q4 Holiday
            Gift Guide) has a long campaign name to check truncation at
            390px. The last row has no campaign attached and renders no tag
            at all.
          </p>
        </div>
        <PlannerCampaignTagRows />
      </div>
    </div>
  );
}
