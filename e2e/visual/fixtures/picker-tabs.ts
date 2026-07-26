/**
 * Fixture tab sets for the inspiration-picker tab-row visual harness.
 * Mirrors `TABS` / `TAB_HINTS` in `components/posts/InspirationPickerPanel.tsx`
 * on branch `fix/inspiration-picker-tabs` (PR #1091), SHA 6f82dc80.
 */

export type HarnessPickerTab = "campaign" | "all" | "trend" | "public_creator";

export const HARNESS_TAB_HINTS: Record<HarnessPickerTab, string> = {
  campaign:
    "Videos scraped from the inspiration accounts added to this campaign.",
  all: "Everything in the inspiration library, newest first and spread across creators.",
  trend:
    "The fastest-moving videos right now — ranked by views per hour, same as Trending Now on the Inspiration page.",
  public_creator:
    "Recent posts from individual creator accounts in the inspiration library.",
};

/** The four-tab set — a campaign-scoped post ("This campaign" shown first).
 *  This is the known-risk case: four tabs at a 390px viewport. */
export const HARNESS_TABS_WITH_CAMPAIGN: ReadonlyArray<{
  id: HarnessPickerTab;
  label: string;
}> = [
  { id: "campaign", label: "This campaign" },
  { id: "all", label: "All" },
  { id: "trend", label: "Trending" },
  { id: "public_creator", label: "Creator accounts" },
];

/** The three-tab set — a campaign-less post. */
export const HARNESS_TABS_NO_CAMPAIGN: ReadonlyArray<{
  id: HarnessPickerTab;
  label: string;
}> = [
  { id: "all", label: "All" },
  { id: "trend", label: "Trending" },
  { id: "public_creator", label: "Creator accounts" },
];
