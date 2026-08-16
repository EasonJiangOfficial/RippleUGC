import { notFound } from "next/navigation";
import { AdminCostsPerUserHarness } from "@/e2e/visual/harness-components/AdminCostsPerUserHarness";

/**
 * Visual-verification harness — admin per-user costs table, sortable columns.
 * See `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Renders the REAL AdminCostsPerUserSection against stubbed fixture data (its
 * `fetch` is stubbed in the browser, and orders the fixtures with the REAL
 * server comparator), so nothing here queries a database.
 * Gated out of production builds: `next build`/`next start`/every Vercel
 * deploy run with NODE_ENV=production, so this route only exists under
 * `next dev`.
 */
export default function AdminCostsSortingHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-4">
        <h1 className="text-lg font-semibold text-themed">
          Harness: Per-user costs — sortable columns
        </h1>
        <AdminCostsPerUserHarness />
      </div>
    </div>
  );
}
