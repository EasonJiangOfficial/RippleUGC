import { describe, it, expect } from "vitest";
import {
  DEFAULT_PORTFOLIO_DISPLAY,
  hasSavedMarketplaceOverlay,
  normalizePortfolioDisplay,
  parseMarketplaceOverlay,
} from "@/lib/marketplace/profile-display";

describe("normalizePortfolioDisplay", () => {
  it("defaults every stat and chart on when raw is empty", () => {
    expect(normalizePortfolioDisplay(undefined)).toEqual(DEFAULT_PORTFOLIO_DISPLAY);
    expect(normalizePortfolioDisplay({})).toEqual(DEFAULT_PORTFOLIO_DISPLAY);
  });

  it("keeps omitted keys on so existing portfolios do not go blank", () => {
    const next = normalizePortfolioDisplay({
      stats: { totalViews: false },
      charts: { viewsOverTime: false },
    });
    expect(next.stats.totalViews).toBe(false);
    expect(next.stats.followers).toBe(true);
    expect(next.charts.viewsOverTime).toBe(false);
    expect(next.charts.dealViews).toBe(true);
  });
});

describe("parseMarketplaceOverlay", () => {
  it("reads niches, public email, and display from the overlay blob", () => {
    const parsed = parseMarketplaceOverlay({
      niches: ["Beauty", "  ", "fitness"],
      publicEmail: "  work@brand.example  ",
      display: { stats: { videos: false } },
    });
    expect(parsed.niches).toEqual(["Beauty", "fitness"]);
    expect(parsed.publicEmail).toBe("work@brand.example");
    expect(parsed.display.stats.videos).toBe(false);
    expect(parsed.display.stats.totalViews).toBe(true);
  });

  it("treats blank email as unset", () => {
    expect(parseMarketplaceOverlay({ publicEmail: "   " }).publicEmail).toBeNull();
  });
});

describe("hasSavedMarketplaceOverlay", () => {
  it("is false until the creator has saved the overlay blob", () => {
    expect(hasSavedMarketplaceOverlay(null)).toBe(false);
    expect(hasSavedMarketplaceOverlay(undefined)).toBe(false);
    expect(hasSavedMarketplaceOverlay({ publicEmail: "work@brand.example" })).toBe(true);
  });
});
