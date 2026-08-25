import { describe, it, expect } from "vitest";
import {
  DEFAULT_PORTFOLIO_DISPLAY,
  PORTFOLIO_BRANDS_PAGE_SIZE,
  PORTFOLIO_PUBLIC_DEFAULT_RANGE,
  buildBrandPickerRows,
  defaultCheckedBrandKeys,
  filterBrandPickerRows,
  hasSavedMarketplaceOverlay,
  normalizePortfolioDisplay,
  paginateBrandPickerRows,
  parseMarketplaceOverlay,
  resolveShowcaseDeals,
  type OpenUgcDeal,
  type OverlayShowcaseBrand,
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


describe("resolveShowcaseDeals", () => {
  const folk = { key: "folk", name: "Folk", logoUrl: null, websiteUrl: null };
  const motion = { key: "motion", name: "Motion", logoUrl: null, websiteUrl: null };
  const extra = { key: "open:1", name: "Lovable", logoUrl: null, websiteUrl: null };

  it("includes live memberships even when featured ids omit them", () => {
    expect(
      resolveShowcaseDeals([folk, motion], {
        showcaseBrands: [],
        hiddenBrandIds: [],
      }).map((b) => b.key),
    ).toEqual(["folk", "motion"]);
  });

  it("hides opted-out memberships and keeps catalog extras", () => {
    expect(
      resolveShowcaseDeals([folk, motion], {
        showcaseBrands: [extra],
        hiddenBrandIds: ["motion"],
      }).map((b) => b.key),
    ).toEqual(["folk", "open:1"]);
  });

  it("drops a left membership that is no longer in the live list", () => {
    expect(
      resolveShowcaseDeals([folk], {
        showcaseBrands: [],
        hiddenBrandIds: [],
      }).map((b) => b.key),
    ).toEqual(["folk"]);
  });
});

const brand = (
  key: string,
  name: string,
): OverlayShowcaseBrand => ({
  key,
  name,
  logoUrl: null,
  websiteUrl: null,
});

const openDeal = (
  id: string,
  name: string,
  extra: Partial<OpenUgcDeal> = {},
): OpenUgcDeal => ({
  id,
  name,
  color: "#111",
  logoUrl: null,
  brandLabel: extra.brandLabel ?? name,
  niche: extra.niche ?? null,
  brandId: extra.brandId,
});

describe("defaultCheckedBrandKeys", () => {
  it("defaults checked to memberships only", () => {
    expect(
      defaultCheckedBrandKeys(
        [brand("folk", "Folk"), brand("motion", "Motion")],
        [],
        [],
      ),
    ).toEqual(["folk", "motion"]);
  });

  it("leaves catalog extras unchecked", () => {
    const memberships = [brand("folk", "Folk")];
    const catalog = [
      openDeal("master-lovable", "Lovable", { brandId: "lovable" }),
      openDeal("master-acme", "Acme", { brandId: "acme" }),
    ];
    const rows = buildBrandPickerRows(memberships, catalog);
    const checked = new Set(defaultCheckedBrandKeys(memberships, [], []));
    expect(rows.map((r) => r.key)).toEqual(["folk", "lovable", "acme"]);
    expect(checked.has("folk")).toBe(true);
    expect(checked.has("lovable")).toBe(false);
    expect(checked.has("acme")).toBe(false);
  });

  it("does not dump every open deal as checked when the list is memberships-only", () => {
    const memberships = [brand("folk", "Folk")];
    const checked = defaultCheckedBrandKeys(memberships, [], []);
    expect(checked).toEqual(["folk"]);
    expect(checked).not.toContain("lovable");
  });

  it("keeps opted-out memberships unchecked and restores saved showcase extras", () => {
    expect(
      defaultCheckedBrandKeys(
        [brand("folk", "Folk"), brand("motion", "Motion")],
        ["motion"],
        [brand("open:1", "Lovable")],
      ),
    ).toEqual(["folk", "open:1"]);
  });
});

describe("buildBrandPickerRows", () => {
  it("does not duplicate a membership that also appears in the open catalog", () => {
    const rows = buildBrandPickerRows(
      [brand("folk", "Folk")],
      [openDeal("master-folk", "Folk Summer", { brandId: "folk", brandLabel: "Folk" })],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "folk", kind: "membership" });
  });
});

describe("filterBrandPickerRows", () => {
  const rows = buildBrandPickerRows(
    [brand("folk", "Folk"), brand("motion", "Motion")],
    [openDeal("master-glow", "GlowCo Beauty", { brandId: "glow", niche: "skincare" })],
  );

  it("filters by UGC Deal name", () => {
    expect(filterBrandPickerRows(rows, "folk").map((r) => r.key)).toEqual(["folk"]);
  });

  it("filters by brand label and niche", () => {
    expect(filterBrandPickerRows(rows, "SKIN").map((r) => r.key)).toEqual(["glow"]);
  });

  it("returns every row when the query is blank", () => {
    expect(filterBrandPickerRows(rows, "  ").map((r) => r.key)).toEqual([
      "folk",
      "motion",
      "glow",
    ]);
  });
});

describe("paginateBrandPickerRows", () => {
  const rows = Array.from({ length: 12 }, (_, i) => brand(`b${i + 1}`, `Brand ${i + 1}`));

  it("loads 5 rows per page", () => {
    expect(PORTFOLIO_BRANDS_PAGE_SIZE).toBe(5);
    const page1 = paginateBrandPickerRows(rows, 1);
    expect(page1.items.map((b) => b.key)).toEqual(["b1", "b2", "b3", "b4", "b5"]);
    expect(page1.pageCount).toBe(3);
    const page2 = paginateBrandPickerRows(rows, 2);
    expect(page2.items.map((b) => b.key)).toEqual(["b6", "b7", "b8", "b9", "b10"]);
  });

  it("clamps a stale page onto the last page", () => {
    expect(paginateBrandPickerRows(rows, 99).page).toBe(3);
    expect(paginateBrandPickerRows(rows, 0).page).toBe(1);
  });
});

describe("PORTFOLIO_PUBLIC_DEFAULT_RANGE", () => {
  it("defaults the public portfolio selector to all-time", () => {
    expect(PORTFOLIO_PUBLIC_DEFAULT_RANGE).toBe("all");
  });
});
