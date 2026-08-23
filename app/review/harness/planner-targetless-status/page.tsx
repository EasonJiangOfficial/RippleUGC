import { notFound } from "next/navigation";
import { PlannerTargetlessStatusRows } from "@/e2e/visual/harness-components/PlannerTargetlessStatusRows";

/**
 * Visual-verification harness — task #129, "the planner presents a
 * targetless draft as SCHEDULED". See `e2e/visual/README.md` for how this is
 * captured and why it exists.
 *
 * Renders the REAL `PostPlannerTable` against stubbed fixture data (its
 * `fetch` is stubbed in the browser), so nothing here queries a database.
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this route only exists under
 * `next dev`.
 */
export default function PlannerTargetlessStatusHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-4">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: targetless-row planner display (task #129)
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            The real <code>PostPlannerTable</code>. Row 1 has a finished video
            and zero targets — the 2026-07-30 production-incident class — and
            must show a red &ldquo;Incomplete&rdquo; marker with an actionable
            reason, never a bare SCHEDULED promise. Row 2 is videoless and
            targetless too, but carries a live UGC deal (exactly
            lib/posts/ensure-daily-rows.ts&apos;s daily planner-grid slot
            shape) — it must NOT be mislabeled Incomplete; it carries no marker
            at all. (Its attach affordance moved into the slide-out on
            2026-08-02 — see the <code>planner-attach-video</code> harness.)
            Row 3 has a target attached and renders with no marker at all.
          </p>
        </div>
        <PlannerTargetlessStatusRows />
      </div>
    </div>
  );
}
