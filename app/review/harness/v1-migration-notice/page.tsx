import { notFound } from "next/navigation";

import { V1MigrationNoticePanel } from "@/components/plan/V1MigrationNotice";

/**
 * Visual-verification harness: the V1 migration notice, both decks.
 *
 * The plan rows come from the one display price source (lib/pricing-display),
 * so this is where a wrong price or a Lite row would show. Gated out of
 * production builds: this route only renders under `next dev`.
 */
const MIGRATED = "2026-08-15T00:00:00.000Z";

export default function V1MigrationNoticeHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl space-y-6">
        <h1 className="text-heading-2 text-themed">Harness: V1 migration notice</h1>
        <p className="text-body-sm text-themed-muted">Trial cohort</p>
        <V1MigrationNoticePanel
          user={{ migratedFromV1At: MIGRATED, v1NoticeDismissedAt: null, creatorTrialGrantedAt: MIGRATED, hasPaidSubscription: false }}
        />
        <p className="text-body-sm text-themed-muted">Payer cohort</p>
        <V1MigrationNoticePanel
          user={{ migratedFromV1At: MIGRATED, v1NoticeDismissedAt: null, creatorTrialGrantedAt: null, hasPaidSubscription: true }}
        />
      </div>
    </div>
  );
}
