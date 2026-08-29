import { notFound } from "next/navigation";
import { Suspense } from "react";
import { COMMUNITY_FUNDING_ENDS_AT } from "@/lib/plan-expiry";
import {
  CommunityFundingBannerState,
  CommunityFundingDecideState,
} from "@/e2e/visual/harness-components/CommunityFundingWarningStates";

/**
 * Visual-verification harness — the Creator Catalyst ADVANCE warning, both
 * surfaces: the app-shell banner row and the early (future-tense)
 * /pricing/decide screen. See `e2e/visual/README.md`.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 */
export default function CommunityFundingWarningHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  const endsAt = COMMUNITY_FUNDING_ENDS_AT.toISOString();

  return (
    <div className="min-h-screen bg-[var(--background)]">
      <div className="px-6 py-4">
        <h1 className="text-lg font-semibold text-themed">
          Harness: Creator Catalyst advance warning
        </h1>
        <p className="mt-1 text-xs text-themed-dim">
          The shell banner row, then the early decision screen. Both read the
          cutoff from COMMUNITY_FUNDING_ENDS_AT, so moving the constant moves
          every date below.
        </p>
      </div>
      <CommunityFundingBannerState endsAt={endsAt} />
      <Suspense fallback={null}>
        <CommunityFundingDecideState endsAt={endsAt} />
      </Suspense>
    </div>
  );
}
