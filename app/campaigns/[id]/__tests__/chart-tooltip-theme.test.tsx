// @vitest-environment jsdom
/**
 * Regression test: the campaign-detail performance chart's CustomTooltip
 * used `bg-white/95 dark:bg-[var(--background)]` — the byte-identical bug
 * fixed on /finances (see app/finances/__tests__/chart-tooltip-theme.test.tsx):
 * a hardcoded light background in light mode, and the PAGE's own background
 * (not an elevated surface) in dark mode, so the dark-mode tooltip had no
 * visible boundary against the page/chart behind it. Fixed to the house
 * pattern `bg-[var(--surface)]` (CampaignViewsChart's Tooltip contentStyle,
 * CampaignsPageContent's CustomTooltip), which is already theme-aware.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { CustomTooltip } from "@/app/campaigns/[id]/page";

describe("Campaign detail performance chart CustomTooltip theming (dark-mode contrast)", () => {
  it("uses the theme-aware --surface background, not a hardcoded light color or the page background", () => {
    const payload = [{ name: "views", value: 1234, color: "#3b82f6" }];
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
