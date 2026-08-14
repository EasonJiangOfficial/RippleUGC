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
            and zero targets — the 2026-07-30 production-incident class. It
            must carry <strong>no marker at all</strong>. The owner removed the
            red &ldquo;Incomplete&rdquo; pill on 2026-08-03, asked twice
            (&ldquo;there shouldn&apos;t be this incomplete thing... on the
            rows&rdquo;), so this page exists to prove it has not crept back —
            do not read a missing pill here as a regression, and do not re-add
            one. The planner surface shows this state to the creator{" "}
            <em>nowhere</em> now; the row is caught server-side instead, by{" "}
            <code>lib/posts/recover-scheduled.ts</code>&apos;s sweep. The
            honest <code>NOT SCHEDULED</code> label (
            <code>TARGETLESS_STATUS_LABEL</code> in{" "}
            <code>lib/posts/targetless-status.ts</code>) belongs to the
            surfaces that DO print a status badge —{" "}
            <code>PostCard</code>, <code>PostCalendar</code>{" "}
            and the post-detail page — and is judged on their own harnesses, not
            here. Rows 2 and 3 carry no marker either: row 2 is videoless and
            targetless but has a
            live campaign (exactly lib/posts/ensure-daily-rows.ts&apos;s daily
            planner-grid slot shape, the mid-pipeline exception), and row 3 has
            a target attached. (Row 2&apos;s attach affordance moved into the
            slide-out on 2026-08-02 — see the{" "}
            <code>planner-attach-video</code> harness.)
          </p>
        </div>
        <PlannerTargetlessStatusRows />
      </div>
    </div>
  );
}
