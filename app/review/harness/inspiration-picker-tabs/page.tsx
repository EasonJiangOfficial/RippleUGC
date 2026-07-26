import { notFound } from "next/navigation";
import {
  HARNESS_TABS_WITH_CAMPAIGN,
  HARNESS_TAB_HINTS,
} from "@/e2e/visual/fixtures/picker-tabs";
import { InspirationPickerTabsHarness } from "@/e2e/visual/harness-components/InspirationPickerTabs";

/**
 * Visual-verification harness — the inspiration-picker's four-tab row
 * ("This campaign" / All / Trending / Creator accounts), the campaign-scoped
 * case and the known risk: tab-row overflow at 390px. See
 * `e2e/visual/README.md`. Gated out of production builds.
 */
export default function InspirationPickerTabsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <InspirationPickerTabsHarness
      tabs={HARNESS_TABS_WITH_CAMPAIGN}
      hints={HARNESS_TAB_HINTS}
      initialTab="campaign"
      title="Inspiration & references"
    />
  );
}
