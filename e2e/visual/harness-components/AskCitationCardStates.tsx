"use client";

import { CitationCard } from "@/components/inspiration/CitationCard";
import { ASK_CITATION_CARDS } from "@/e2e/visual/fixtures/ask-citation-cards";

/**
 * Visual-verification harness for the REAL
 * `components/inspiration/CitationCard` — not a copy. Renders the Sources rail
 * states that matter for the 2026-07-29 creator-card change (niche + campaign
 * chips); see the fixture for why each state is here.
 *
 * Laid out as the real rail is (horizontal scroll, fixed-width cards) so the
 * 390px capture exercises the same overflow behaviour the panel has.
 */
export function AskCitationCardStates() {
  return (
    <div className="min-h-screen bg-themed p-6">
      <h1 className="mb-4 text-sm font-semibold text-themed">
        Ask citation cards — niche + campaign attribution
      </h1>
      <div className="flex items-start gap-3 overflow-x-auto pb-4">
        {ASK_CITATION_CARDS.map((c) => (
          <CitationCard key={`${c.kind}-${c.index}`} citation={c} />
        ))}
      </div>
      <div className="mt-8">
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-themed-muted">
          Wrapped (narrow rail)
        </h2>
        <div className="flex max-w-md flex-wrap items-start gap-3">
          {ASK_CITATION_CARDS.slice(0, 5).map((c) => (
            <CitationCard key={`w-${c.kind}-${c.index}`} citation={c} />
          ))}
        </div>
      </div>
    </div>
  );
}
