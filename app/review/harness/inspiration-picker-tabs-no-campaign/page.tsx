import { notFound } from "next/navigation";
import {
  HARNESS_TABS_NO_CAMPAIGN,
  HARNESS_TAB_HINTS,
} from "@/e2e/visual/fixtures/picker-tabs";
import { InspirationPickerTabsHarness } from "@/e2e/visual/harness-components/InspirationPickerTabs";

/**
 * Visual-verification harness — the inspiration-picker's three-tab row
 * (campaign-less post: All / Trending / Creator accounts), for comparison
 * against the four-tab campaign-scoped case. Gated out of production builds.
 */
export default function InspirationPickerTabsNoCampaignHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <InspirationPickerTabsHarness
      tabs={HARNESS_TABS_NO_CAMPAIGN}
      hints={HARNESS_TAB_HINTS}
      initialTab="all"
      title="Inspiration & references"
    />
  );
}
