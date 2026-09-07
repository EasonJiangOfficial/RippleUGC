/**
 * Fixtures for the Ask console's contextual suggestion chips harness — see
 * e2e/visual/harness-components/AskPanelHarness.tsx.
 *
 * `HarnessAskCampaign` mirrors the subset of GET /api/campaigns rows
 * AskPanel reads (see its `AskCampaignWire` interface); one entry has a
 * deliberately very long name to prove the chip row doesn't blow out.
 */
export interface HarnessAskCampaign {
  readonly id: string;
  readonly name: string;
  readonly brand?: { readonly orgType?: string | null } | null;
}

export interface HarnessAskNiche {
  readonly id: string;
  readonly name: string;
}

export const ASK_CONTEXTUAL_CAMPAIGNS: HarnessAskCampaign[] = [
  // Deliberately FIRST — campaign[0] is the deal the ADD write pill names, so
  // this is what actually exercises the long-name clamp in the rendered chip
  // row. (Since the 2026-09-02 cut to four starters, campaigns no longer feed
  // the QUESTION chips at all; only the write pills name a UGC Deal.)
  {
    id: "c1",
    name: "Summer Skincare Refresh — Extremely Long Campaign Name For Wrap Testing",
  },
  { id: "c2", name: "Phrasly" },
  { id: "c3", name: "Higgsfield" },
];

export const ASK_CONTEXTUAL_NICHES: HarnessAskNiche[] = [
  { id: "n1", name: "Skincare" },
  { id: "n2", name: "Fitness" },
];
