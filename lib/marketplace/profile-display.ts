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

export interface MarketplaceProfileOverlay {
  niches: string[];
  publicEmail: string | null;
  display: PortfolioDisplay;
}

/** True when the creator has saved the settings overlay at least once. */
export function hasSavedMarketplaceOverlay(raw: unknown): boolean {
  return raw != null && typeof raw === "object";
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
  };
}
