import { notFound } from "next/navigation";
import {
  HARNESS_POPULAR_CREATORS,
  HARNESS_NICHES,
  HARNESS_CAMPAIGNS,
} from "@/e2e/visual/fixtures/popular-creators";
import { PopularCreatorRow } from "@/e2e/visual/harness-components/PopularCreatorRow";

/**
 * Visual-verification harness — admin popular-creator panel row states.
 * See `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It ships stubbed fixture data only — never a live query.
 */
export default function PopularCreatorPanelHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  // Container mirrors app/admin/page.tsx's real chrome exactly — /admin is
  // classified public + SHELL-LESS (lib/route-classification.ts), so it
  // renders its own full-width page shell rather than AppLayout's, and
  // AdminInspirationTab / PopularCreatorsView add no additional max-width of
  // their own. An arbitrary narrower wrapper here (e.g. max-w-3xl) would
  // make the row wrap earlier than it actually does in the real app —
  // exactly the kind of false positive this harness exists to avoid.
  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div>
          <h1 className="text-lg font-semibold text-themed">
            Harness: admin popular-creator panel rows
          </h1>
          <p className="text-xs text-themed/50 mt-1">
            Four fixture rows, one per `popularState()` outcome (Auto-qualified
            / Manual / Excluded / Below bar). The Manual and Excluded rows also
            carry a &quot;Connected&quot; provenance chip, an assigned campaign,
            and a long username — the worst case for row crowding, since the
            source row&apos;s outer container is a plain{" "}
            <code>flex items-center gap-3</code> with no wrap.
          </p>
        </div>
        <div className="space-y-2" data-testid="harness-popular-creator-rows">
          {HARNESS_POPULAR_CREATORS.map((c) => (
            <PopularCreatorRow
              key={c.id}
              c={c}
              niches={HARNESS_NICHES}
              campaigns={HARNESS_CAMPAIGNS}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
