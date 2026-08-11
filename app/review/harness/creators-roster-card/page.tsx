"use client";

import { notFound } from "next/navigation";
import { OrgCreatorsRoster } from "@/components/org/OrgCreatorsRoster";
import { CreatorTracker } from "@/components/org/CreatorTracker";
import {
  ROSTER_CARD_FIXTURES,
  TRACKER_CARD_FIXTURES,
} from "@/e2e/visual/fixtures/creators-roster-card";

/**
 * Visual-verification harness — the creator card on the roster (brand +
 * community, shared component) and its Tracker-view counterpart.
 *
 * Imports the REAL `components/org/OrgCreatorsRoster` and
 * `components/org/CreatorTracker` (both are fetch-free at render time — the
 * tracker only fetches on an inline PATCH interaction this harness never
 * fires), not copies — so this cannot drift. Fixture data only, never a live
 * query. See e2e/visual/README.md.
 *
 * Jomar/Discord, 2026-08-10: remove "no about yet" / "no updates yet" / "no
 * active campaigns" noise, keep the connected-account dropdown, add "date
 * joined" + "days in program" to the Tracker table.
 */
export default function CreatorsRosterCardHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl space-y-10">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: creator roster card + tracker
          </h1>
          <p className="mt-1 text-xs text-themed/50">
            Three cards: a fully-populated one, an empty-state one (the exact
            shape of Jomar&apos;s report — a 213-video, 20.8M-view creator
            with no bio/updates/deals), and an accountless one. Below that,
            the Tracker view with the new Date joined / Days in program
            columns.
          </p>
        </div>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-themed">
            Roster (card grid)
          </h2>
          <OrgCreatorsRoster
            orgKind="community"
            creators={ROSTER_CARD_FIXTURES}
            viewingAs={null}
            onViewAs={() => {}}
            canRemove
            onRemove={() => {}}
            statusOptions={[
              { id: "s1", label: "On track", color: "var(--color-success)" },
            ]}
            onStatusChange={() => {}}
          />
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-themed">
            Tracker (Date joined / Days in program)
          </h2>
          <CreatorTracker
            orgKind="community"
            creators={TRACKER_CARD_FIXTURES}
            phaseOptions={[
              { id: "p1", label: "Onboarding", sortOrder: 0 },
              { id: "p2", label: "Scaling", sortOrder: 1 },
            ]}
          />
        </section>
      </div>
    </div>
  );
}
