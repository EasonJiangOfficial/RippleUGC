// @vitest-environment jsdom
/**
 * Regression test: the "All Time" fallback earnings chart on /finances
 * (rendered when there are no projection buckets) used a CustomTooltip with
 * `bg-white/95 dark:bg-[var(--background)]` — a hardcoded light background
 * in light mode, and the PAGE's own background (not an elevated surface) in
 * dark mode. In dark theme the tooltip card blended into the page behind the
 * chart instead of reading as a raised card (reported: tooltip "invisible"
 * on /finances). The house pattern (CampaignViewsChart's Tooltip
 * contentStyle, CampaignsPageContent's CustomTooltip) uses `var(--surface)`,
 * which is already theme-aware — no light/dark split needed.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { CustomTooltip } from "@/app/finances/page";

describe("/finances fallback chart CustomTooltip theming (dark-mode contrast)", () => {
  it("uses the theme-aware --surface background, not a hardcoded light color or the page background", () => {
    const payload = [{ name: "earnings", value: 12.5, color: "#34d399" }];
    const { container } = render(
      <CustomTooltip active payload={payload} label="Jun 1" />,
    );
    const card = container.firstElementChild as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.className).toContain("var(--surface)");
    expect(card.className).not.toMatch(/bg-white/);
    expect(card.className).not.toContain("var(--background)");
  });
});
