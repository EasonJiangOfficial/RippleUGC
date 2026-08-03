/**
 * Fixture tab sets for the inspiration-picker tab-row visual harness.
 * Mirrors `TABS` / `TAB_HINTS` in `components/posts/InspirationPickerPanel.tsx`.
 *
 * "Creator accounts" (`public_creator`) was removed from the picker UI
 * (owner ruling 2026-07-27). The API `?type=public_creator` filter still
 * exists; it is simply no longer exposed as a tab.
 */

export type HarnessPickerTab = "campaign" | "niche" | "all" | "trend";

export const HARNESS_TAB_HINTS: Record<HarnessPickerTab, string> = {
  campaign:
    "Videos scraped from the inspiration accounts added to this campaign.",
  niche:
    "Everything in the library that shares this campaign's niche — not only the accounts it tracks.",
  all: "Everything in the inspiration library, newest first and spread across creators.",
  trend:
    "The fastest-moving videos right now — ranked by views per hour, same as Trending Now on the Inspiration page.",
};

/** The four-tab set — a campaign-scoped post (the two campaign tabs first).
 *  Captured at 390px: all four still fit on ONE row; `flex-wrap` on the row is
 *  the guard against a future longer label, not something in play today. */
export const HARNESS_TABS_WITH_CAMPAIGN: ReadonlyArray<{
  id: HarnessPickerTab;
  label: string;
}> = [
  { id: "campaign", label: "This campaign" },
  { id: "niche", label: "Niche" },
  { id: "all", label: "All" },
  { id: "trend", label: "Trending" },
];

/** The two-tab set — a campaign-less post. */
export const HARNESS_TABS_NO_CAMPAIGN: ReadonlyArray<{
  id: HarnessPickerTab;
  label: string;
}> = [
  { id: "all", label: "All" },
  { id: "trend", label: "Trending" },
];
