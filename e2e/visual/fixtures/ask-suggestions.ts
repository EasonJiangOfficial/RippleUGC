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
  // Deliberately FIRST — buildAskSuggestions' round-robin interleave always
  // includes campaign[0] within the cap, so this is what actually exercises
  // the long-name clamp in the rendered chip row (a later index can get cut
  // by ASK_SUGGESTIONS_CAP before ever reaching the screen).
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
