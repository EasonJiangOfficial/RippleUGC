/**
 * Fixture tab sets for the inspiration-picker tab-row visual harness.
 * Mirrors `TABS` / `TAB_HINTS` in `components/posts/InspirationPickerPanel.tsx`.
 *
 * "Creator accounts" (`public_creator`) was removed from the picker UI
 * (owner ruling 2026-07-27). The API `?type=public_creator` filter still
 * exists; it is simply no longer exposed as a tab.
 */

export type HarnessPickerTab = "campaign" | "all" | "trend";

export const HARNESS_TAB_HINTS: Record<HarnessPickerTab, string> = {
  campaign:
    "Videos scraped from the inspiration accounts added to this campaign.",
  all: "Everything in the inspiration library, newest first and spread across creators.",
  trend:
    "The fastest-moving videos right now — ranked by views per hour, same as Trending Now on the Inspiration page.",
};

/** The three-tab set — a campaign-scoped post ("This campaign" shown first).
 *  Known-risk case at a 390px viewport (was four tabs before the removal). */
export const HARNESS_TABS_WITH_CAMPAIGN: ReadonlyArray<{
  id: HarnessPickerTab;
  label: string;
}> = [
  { id: "campaign", label: "This campaign" },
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
