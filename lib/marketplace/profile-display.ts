/**
 * Public portfolio show/hide toggles for hero stats and analytics charts.
 *
 * Defaults are ALL on so existing portfolios do not go blank. Omitted keys
 * resolve to on. Callers: save schema, ProfileEditor, CreatorProfileView.
 */
export const PORTFOLIO_STAT_KEYS = [
  "totalViews",
  "campaignViews",
  "videos",
  "followers",
  "engagement",
] as const;

export const PORTFOLIO_CHART_KEYS = [
  "viewsOverTime",
  "engagement",
  "dealViews",
  "platformViews",
  "platformVideos",
  "viewDistribution",
] as const;

export type PortfolioStatKey = (typeof PORTFOLIO_STAT_KEYS)[number];
export type PortfolioChartKey = (typeof PORTFOLIO_CHART_KEYS)[number];

export interface PortfolioDisplay {
  stats: Record<PortfolioStatKey, boolean>;
  charts: Record<PortfolioChartKey, boolean>;
}

export const DEFAULT_PORTFOLIO_DISPLAY: PortfolioDisplay = {
  stats: {
    totalViews: true,
    campaignViews: true,
    videos: true,
    followers: true,
    engagement: true,
  },
  charts: {
    viewsOverTime: true,
    engagement: true,
    dealViews: true,
    platformViews: true,
    platformVideos: true,
    viewDistribution: true,
  },
};

export const PORTFOLIO_STAT_LABELS: Record<PortfolioStatKey, string> = {
  totalViews: "Total views",
  campaignViews: "UGC Deal views",
  videos: "Videos",
  followers: "Followers",
  engagement: "Engagement",
};

export const PORTFOLIO_CHART_LABELS: Record<PortfolioChartKey, string> = {
  viewsOverTime: "Views over time",
  engagement: "Engagement",
  dealViews: "Views by UGC Deal",
  platformViews: "Views by platform",
  platformVideos: "Videos by platform",
  viewDistribution: "View distribution",
};

function asFlag(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function normalizePortfolioDisplay(raw: unknown): PortfolioDisplay {
  const src =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const statsIn =
    src.stats && typeof src.stats === "object"
      ? (src.stats as Record<string, unknown>)
      : {};
  const chartsIn =
    src.charts && typeof src.charts === "object"
      ? (src.charts as Record<string, unknown>)
      : {};
  const stats = { ...DEFAULT_PORTFOLIO_DISPLAY.stats };
  const charts = { ...DEFAULT_PORTFOLIO_DISPLAY.charts };
  for (const key of PORTFOLIO_STAT_KEYS) {
    stats[key] = asFlag(statsIn[key], true);
  }
  for (const key of PORTFOLIO_CHART_KEYS) {
    charts[key] = asFlag(chartsIn[key], true);
  }
  return { stats, charts };
}

export interface OverlayShowcaseBrand {
  key: string;
  name: string;
  logoUrl: string | null;
  websiteUrl: string | null;
}

export interface MarketplaceProfileOverlay {
  niches: string[];
  publicEmail: string | null;
  display: PortfolioDisplay;
  featuredBrandIds: string[];
  hiddenBrandIds: string[];
  showcaseBrands: OverlayShowcaseBrand[];
}

/** True when the creator has saved the settings overlay at least once. */
export function hasSavedMarketplaceOverlay(raw: unknown): boolean {
  return raw != null && typeof raw === "object";
}

function isSafePublicUrl(value: string): boolean {
  return (
    value.startsWith("https://") ||
    value.startsWith("http://") ||
    value.startsWith("/")
  );
}

function parseFeaturedBrandIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const key = item.trim();
    if (!key || key.length > 120 || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= 30) break;
  }
  return out;
}

function parseShowcaseBrands(raw: unknown): OverlayShowcaseBrand[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: OverlayShowcaseBrand[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const key = typeof o.key === "string" ? o.key.trim() : "";
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!key || !name || key.length > 120 || name.length > 80) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    const logoRaw = typeof o.logoUrl === "string" ? o.logoUrl.trim() : "";
    const siteRaw = typeof o.websiteUrl === "string" ? o.websiteUrl.trim() : "";
    out.push({
      key,
      name,
      logoUrl: logoRaw && isSafePublicUrl(logoRaw) ? logoRaw : null,
      websiteUrl: siteRaw && isSafePublicUrl(siteRaw) ? siteRaw : null,
    });
    if (out.length >= 30) break;
  }
  return out;
}

export function parseMarketplaceOverlay(raw: unknown): MarketplaceProfileOverlay {
  const src =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const niches = Array.isArray(src.niches)
    ? src.niches
        .filter((n): n is string => typeof n === "string")
        .map((n) => n.trim())
        .filter(Boolean)
        .slice(0, 8)
    : [];
  const email =
    typeof src.publicEmail === "string" && src.publicEmail.trim()
      ? src.publicEmail.trim()
      : null;
  return {
    niches,
    publicEmail: email,
    display: normalizePortfolioDisplay(src.display ?? src.profileDisplay),
    featuredBrandIds: parseFeaturedBrandIds(src.featuredBrandIds),
    hiddenBrandIds: parseFeaturedBrandIds(src.hiddenBrandIds),
    showcaseBrands: parseShowcaseBrands(src.showcaseBrands),
  };
}

/** Joinable catalog fields the portfolio picker uses (same GET /api/campaigns/joinable). */
export interface OpenUgcDeal {
  id: string;
  name: string;
  color: string;
  logoUrl: string | null;
  brandLabel: string;
  niche: string | null;
  brandId?: string | null;
}

export function openDealCatalogKey(deal: OpenUgcDeal): string {
  const brandId = deal.brandId?.trim();
  if (brandId) return brandId;
  return `open:${deal.id}`;
}

export function openDealToBrand(deal: OpenUgcDeal): OverlayShowcaseBrand {
  const name = deal.name.trim() || deal.brandLabel.trim() || "UGC Deal";
  return {
    key: openDealCatalogKey(deal),
    name,
    logoUrl: deal.logoUrl,
    websiteUrl: null,
  };
}

export function filterOpenUgcDeals(
  deals: readonly OpenUgcDeal[],
  query: string,
): OpenUgcDeal[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...deals];
  return deals.filter(
    (d) =>
      d.name.toLowerCase().includes(q) ||
      d.brandLabel.toLowerCase().includes(q) ||
      (d.niche?.toLowerCase().includes(q) ?? false),
  );
}

/** Settings "Brands to show" checklist: 5 rows per page. */
export const PORTFOLIO_BRANDS_PAGE_SIZE = 5;

/** Public portfolio analytics pills start on All time, not last 30 days. */
export const PORTFOLIO_PUBLIC_DEFAULT_RANGE = "all" as const;

export type BrandPickerRow = OverlayShowcaseBrand & {
  kind: "membership" | "catalog";
  brandLabel?: string;
  niche?: string | null;
};

/**
 * Default-checked keys: live memberships (minus opt-outs) plus saved catalog
 * extras. Open-catalog rows that were never picked stay unchecked.
 */
export function defaultCheckedBrandKeys(
  memberships: readonly OverlayShowcaseBrand[],
  hiddenBrandIds: readonly string[] = [],
  showcaseBrands: readonly OverlayShowcaseBrand[] = [],
): string[] {
  const hidden = new Set(hiddenBrandIds);
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const b of memberships) {
    if (!b.key || hidden.has(b.key) || seen.has(b.key)) continue;
    seen.add(b.key);
    keys.push(b.key);
  }
  const memberKeys = new Set(memberships.map((b) => b.key));
  for (const b of showcaseBrands) {
    if (!b.key || memberKeys.has(b.key) || seen.has(b.key)) continue;
    seen.add(b.key);
    keys.push(b.key);
  }
  return keys;
}

export function buildBrandPickerRows(
  memberships: readonly OverlayShowcaseBrand[],
  catalog: readonly OpenUgcDeal[],
): BrandPickerRow[] {
  const rows: BrandPickerRow[] = [];
  const seenKeys = new Set<string>();
  const seenNames = new Set<string>();
  for (const b of memberships) {
    if (!b.key || seenKeys.has(b.key)) continue;
    seenKeys.add(b.key);
    seenNames.add(b.name.trim().toLowerCase());
    rows.push({ ...b, kind: "membership" });
  }
  for (const d of catalog) {
    const brand = openDealToBrand(d);
    const nameKey = brand.name.trim().toLowerCase();
    if (seenKeys.has(brand.key) || seenNames.has(nameKey)) continue;
    seenKeys.add(brand.key);
    seenNames.add(nameKey);
    rows.push({
      ...brand,
      kind: "catalog",
      brandLabel: d.brandLabel,
      niche: d.niche,
    });
  }
  return rows;
}

export function filterBrandPickerRows(
  rows: readonly BrandPickerRow[],
  query: string,
): BrandPickerRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter(
    (r) =>
      r.name.toLowerCase().includes(q) ||
      (r.brandLabel?.toLowerCase().includes(q) ?? false) ||
      (r.niche?.toLowerCase().includes(q) ?? false),
  );
}

export function paginateBrandPickerRows<T>(
  rows: readonly T[],
  page: number,
  pageSize: number = PORTFOLIO_BRANDS_PAGE_SIZE,
): { page: number; pageCount: number; items: T[] } {
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const clamped = Math.min(Math.max(1, page), pageCount);
  const start = (clamped - 1) * pageSize;
  return {
    page: clamped,
    pageCount,
    items: rows.slice(start, start + pageSize),
  };
}

/**
 * Live memberships are the source of truth. New joins/creates appear without
 * a portfolio save. Hidden ids are an opt-out. Catalog extras are optional
 * showcase picks that are not memberships.
 */
export function resolveShowcaseDeals(
  memberships: readonly OverlayShowcaseBrand[],
  overlay: {
    hiddenBrandIds?: readonly string[];
    showcaseBrands: readonly OverlayShowcaseBrand[];
  },
): OverlayShowcaseBrand[] {
  const hidden = new Set(overlay.hiddenBrandIds ?? []);
  const out: OverlayShowcaseBrand[] = [];
  const seen = new Set<string>();
  for (const b of memberships) {
    if (!b.key || hidden.has(b.key) || seen.has(b.key)) continue;
    seen.add(b.key);
    out.push(b);
  }
  for (const b of overlay.showcaseBrands) {
    if (!b.key || hidden.has(b.key) || seen.has(b.key)) continue;
    seen.add(b.key);
    out.push(b);
  }
  return out;
}

export function parseOpenUgcDealList(raw: unknown): OpenUgcDeal[] {
  if (!raw || typeof raw !== "object") return [];
  const campaigns = (raw as { campaigns?: unknown }).campaigns;
  if (!Array.isArray(campaigns)) return [];
  const out: OpenUgcDeal[] = [];
  for (const item of campaigns) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id.trim()) continue;
    if (typeof o.name !== "string") continue;
    out.push({
      id: o.id,
      name: o.name,
      color: typeof o.color === "string" ? o.color : "#3b82f6",
      logoUrl: typeof o.logoUrl === "string" ? o.logoUrl : null,
        brandLabel:
        typeof o.brandLabel === "string" ? o.brandLabel : "Ripple UGC Deal",
      niche: typeof o.niche === "string" ? o.niche : null,
      brandId: typeof o.brandId === "string" ? o.brandId : null,
    });
  }
  return out;
}
