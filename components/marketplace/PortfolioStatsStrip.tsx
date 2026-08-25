/**
 * Public + settings-preview hero KPIs. Equal tiles, reflow when a stat is
 * hidden. Same hairline strip as the creator dashboard. Production type only.
 */
import { fmtCompact } from "@/components/leaderboard/format";
import {
  PORTFOLIO_STAT_KEYS,
  PORTFOLIO_STAT_LABELS,
  normalizePortfolioDisplay,
  type PortfolioDisplay,
  type PortfolioStatKey,
} from "@/lib/marketplace/profile-display";
function formatEngagementRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0%";
  return `${(rate * 100).toFixed(1)}%`;
}

export function PortfolioStatsStrip({
  totalViews,
  campaignViews,
  videoCount,
  followers,
  engagementRate,
  display,
}: {
  totalViews: number;
  campaignViews: number;
  videoCount: number;
  followers: number;
  engagementRate: number;
  display?: PortfolioDisplay;
}) {
  const flags = normalizePortfolioDisplay(display).stats;
  const values: Record<PortfolioStatKey, string> = {
    totalViews: fmtCompact(totalViews),
    campaignViews: fmtCompact(campaignViews),
    videos: fmtCompact(videoCount),
    followers: fmtCompact(followers),
    engagement: formatEngagementRate(engagementRate),
  };
  const tiles = PORTFOLIO_STAT_KEYS.filter((key) => flags[key]).map((key) => ({
    key,
    label: PORTFOLIO_STAT_LABELS[key],
    value: values[key],
  }));
  if (tiles.length === 0) return null;

  const cols =
    tiles.length === 1
      ? "grid-cols-1"
      : tiles.length === 2
        ? "grid-cols-2"
        : tiles.length === 3
          ? "grid-cols-2 sm:grid-cols-3"
          : tiles.length === 4
            ? "grid-cols-2 sm:grid-cols-4"
            : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5";

  return (
    <div
      data-testid="portfolio-stats-strip"
      className={`mt-8 grid overflow-hidden rounded-xl border border-themed bg-[var(--glass-border)] ${cols} gap-px`}
    >
      {tiles.map((tile) => (
        <div key={tile.key} className="bg-[var(--surface)] px-4 py-4 sm:px-5 sm:py-5">
          <div className="text-2xl font-medium tabular-nums text-themed sm:text-3xl">
            {tile.value}
          </div>
          <div className="mt-0.5 text-xs font-medium uppercase tracking-[0.18em] text-themed-dim">
            {tile.label}
          </div>
        </div>
      ))}
    </div>
  );
}
