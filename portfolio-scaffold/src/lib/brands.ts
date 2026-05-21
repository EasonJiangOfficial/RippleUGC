/**
 * Brand-breakdown derivation.
 *
 * The `BrandBreakdown` section needs per-brand result rows, but the brief does
 * not carry a dedicated brand-stats field. Rather than invent data, this
 * helper DERIVES rows from what the brief already has: it groups
 * `form.featuredVideos` by their `brand` and rolls up the per-video view
 * counts into a single headline stat per brand.
 *
 * This keeps the new section honest — it only ever shows numbers the creator
 * actually entered against their videos — and self-hiding: a creator with no
 * branded, view-counted videos produces zero rows and the section disappears.
 *
 * Pure, static-safe: no network, no runtime deps.
 */
import type { FeaturedVideo, PortfolioBrandRef } from "./types";

export interface BrandBreakdownRow {
  name: string;
  /** Engagement window — not in the brief today, so always undefined. The
   *  skill may fill this in when a future brief revision carries it. */
  period?: string;
  /** Short result strings, e.g. ["3 videos", "1.8M+ views"]. */
  stats: string[];
  /** Public path to a logo asset, or null. */
  logo: string | null;
}

/** Parse a verbatim view-count string ("1.2M+", "640k", "320,000") to a number. */
function parseCount(raw: string): number {
  const cleaned = raw.trim().toLowerCase().replace(/,/g, "");
  const match = cleaned.match(/^(\d*\.?\d+)\s*([kmb])?/);
  if (!match) return 0;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return 0;
  const mult =
    match[2] === "b"
      ? 1_000_000_000
      : match[2] === "m"
        ? 1_000_000
        : match[2] === "k"
          ? 1_000
          : 1;
  return value * mult;
}

/** Format a rolled-up number back to a compact, human display string. */
function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M+`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K+`;
  return `${n}`;
}

/**
 * Build `BrandBreakdown` rows from the brief.
 *
 * For every brand that has at least one branded, view-counted featured video,
 * emit a row with the video count and the summed views. `brands` supplies the
 * canonical ordering and lets a logo path be threaded in by name.
 *
 * Brands with no qualifying videos are dropped — the row would carry no real
 * detail, and `BrandBreakdown` self-hides when no row qualifies.
 */
export function deriveBrandBreakdown(
  featuredVideos: readonly FeaturedVideo[],
  brands: readonly PortfolioBrandRef[],
  logoByName: ReadonlyMap<string, string>,
): BrandBreakdownRow[] {
  const grouped = new Map<string, { count: number; views: number }>();

  for (const video of featuredVideos) {
    const brand = video.brand?.trim();
    if (!brand) continue;
    const entry = grouped.get(brand) ?? { count: 0, views: 0 };
    entry.count += 1;
    if (video.viewCount?.trim()) {
      entry.views += parseCount(video.viewCount);
    }
    grouped.set(brand, entry);
  }

  // Order by the brand list, then append any brand only seen in videos.
  const ordered: string[] = [];
  for (const b of brands) {
    if (grouped.has(b.name) && !ordered.includes(b.name)) {
      ordered.push(b.name);
    }
  }
  for (const name of grouped.keys()) {
    if (!ordered.includes(name)) ordered.push(name);
  }

  return ordered.map((name) => {
    const entry = grouped.get(name)!;
    const stats: string[] = [
      `${entry.count} ${entry.count === 1 ? "video" : "videos"}`,
    ];
    if (entry.views > 0) stats.push(`${formatCount(entry.views)} views`);
    return {
      name,
      stats,
      logo: logoByName.get(name) ?? null,
    };
  });
}
