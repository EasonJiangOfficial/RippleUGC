import { notFound } from "next/navigation";
import {
  ALERT_GROUPS_FIXTURE,
  ALERT_GROUP_MEMBERS_FIXTURE,
} from "@/e2e/visual/fixtures/alert-groups";
import {
  AlertGroupFeed,
  AlertFeedEmptyState,
} from "@/e2e/visual/harness-components/AlertGroupFeed";

/**
 * Visual-verification harness — the GROUPED admin alert feed.
 * See `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It ships stubbed fixture data only — never a live query, and the
 * drill-down `fetch` is stubbed in the browser so nothing reaches the admin
 * API.
 *
 * The thing to judge: the Google Drive incident must read as ONE row that says
 * "22 alerts". Before grouping it was 22 separate CRITICAL rows, which the
 * owner reasonably read as 22 users needing to reconnect Drive.
 */
export default function AlertGroupsHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-4xl space-y-8">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: grouped alert feed
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            Real <code>AlertGroupCard</code>, real production numbers from the
            2026-07-26 sweep. 42 unresolved rows fold into 9 lines. One incident
            = one row.
          </p>
        </div>

        <section className="space-y-2">
          <h2 className="text-xs uppercase tracking-wide text-themed-dim font-mono">
            Collapsed — 9 problem types
          </h2>
          <AlertGroupFeed
            groups={ALERT_GROUPS_FIXTURE}
            members={ALERT_GROUP_MEMBERS_FIXTURE}
            stateFilter="all"
          />
        </section>

        <section className="space-y-2">
          <h2 className="text-xs uppercase tracking-wide text-themed-dim font-mono">
            Expanded — drilling into the 22-row Drive incident
          </h2>
          <AlertGroupFeed
            groups={ALERT_GROUPS_FIXTURE.slice(0, 3)}
            members={ALERT_GROUP_MEMBERS_FIXTURE}
            expandedKey="worker/drive-watch/DRIVE_AUTH_FAILED"
            stateFilter="all"
          />
        </section>

        <section className="space-y-2">
          <h2 className="text-xs uppercase tracking-wide text-themed-dim font-mono">
            Empty state
          </h2>
          <div className="rounded-md border border-[var(--glass-border)]">
            <AlertFeedEmptyState stateFilter="open" />
          </div>
        </section>
      </div>
    </div>
  );
}
