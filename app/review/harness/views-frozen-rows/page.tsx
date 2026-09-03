import { notFound } from "next/navigation";
import { ViewsFrozenRows } from "@/e2e/visual/harness-components/ViewsFrozenRows";

/**
 * Visual-verification harness — the row-level "Views final" tag on the
 * creator's Posted Videos rows. See `e2e/visual/README.md`.
 *
 * Renders the REAL `ManualMatchPanel` (creator lens, inline) against stubbed
 * fixture data, so nothing here queries a database. Gated out of production
 * builds, so this route only exists under `next dev`.
 */
export default function ViewsFrozenRowsHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-4">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: &ldquo;Views final&rdquo; tag on creator video rows
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            The real <code>ManualMatchPanel</code>, creator lens, with a 14-day
            view window. In the matched group the Instagram row was posted 2
            days ago and still counts; the TikTok row was posted 60 days ago
            and carries the tag. The Unmatched tab holds four standalone posts,
            one per platform.
          </p>
        </div>
        <ViewsFrozenRows />
      </div>
    </div>
  );
}
