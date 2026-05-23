/**
 * Brand-breakdown derivation.
 *
 * The `BrandBreakdown` section needs per-brand result rows, but the brief does
 * not carry a dedicated brand-stats field. Rather than invent data, this
 * helper DERIVES rows from what the brief already has: it groups VIRAL
 * SCREENSHOT assets by their `brand` tag and rolls up the per-asset view
 * counts into a single headline stat per brand.
 *
 * This keeps the new section honest — it only ever shows numbers the creator
 * actually entered against their viral screenshots — and self-hiding: a
 * creator with no branded, view-counted viral screenshots produces zero rows
 * and the section disappears.
 *
 * Pure, static-safe: no network, no runtime deps.
 *
 * Background: this used to read from `form.featuredVideos` — the legacy
 * "Featured work" section. That section was removed (redundant with the
 * viral showcase, embed-heavy, and the embed iframes were fragile) and the
 * brand+viewCount metadata migrated to viral screenshots per asset.
 */
import type { BriefAsset, PortfolioBrandRef } from "./types";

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
 * For every brand tagged on at least one VIRAL_SCREENSHOT asset, emit a row
 * with the asset count and the summed views. `brands` supplies the canonical
 * ordering and lets a logo path be threaded in by name. Brands with no
 * qualifying viral assets are dropped — the row would carry no real detail,
 * and `BrandBreakdown` self-hides when no row qualifies.
 *
 * @param viralAssets — every VIRAL_SCREENSHOT asset from the brief; the
 *   caller usually passes `assetsByKind(assets, "VIRAL_SCREENSHOT")`.
 * @param brands — `brief.form.brands` for ordering + name lookup.
 * @param logoByName — public logo path keyed by brand name.
 */
export function deriveBrandBreakdown(
  viralAssets: readonly BriefAsset[],
  brands: readonly PortfolioBrandRef[],
  logoByName: ReadonlyMap<string, string>,
): BrandBreakdownRow[] {
  const grouped = new Map<string, { count: number; views: number }>();

  for (const asset of viralAssets) {
    const brand = asset.brand?.trim();
    if (!brand) continue;
    const entry = grouped.get(brand) ?? { count: 0, views: 0 };
    entry.count += 1;
    if (asset.viewCount?.trim()) {
      entry.views += parseCount(asset.viewCount);
    }
    grouped.set(brand, entry);
  }

  // Order by the brand list, then append any brand only seen in viral assets.
  const ordered: string[] = [];
  for (const b of brands) {
    if (grouped.has(b.name) && !ordered.includes(b.name)) {
      ordered.push(b.name);
    }
  }
  for (const name of grouped.keys()) {
    if (!ordered.includes(name)) ordered.push(name);
  }

  return (
    ordered
      .map((name) => {
        const entry = grouped.get(name)!;
        const stats: string[] = [
          `${entry.count} ${entry.count === 1 ? "video" : "videos"}`,
        ];
        if (entry.views > 0) {
          stats.push(`${formatCount(entry.views)} views`);
        }
        return {
          name,
          stats,
          views: entry.views,
          logo: logoByName.get(name) ?? null,
        };
      })
      // A "BrandBreakdown" row is supposed to be RESULTS, not just a brand
      // count. Drop rows where the brand is tagged on screenshots that
      // carry no parseable viewCount — those rows would render as a weak
      // "1 video" with no headline number, which contradicts the
      // section's "results behind the logos" promise.
      .filter((row) => row.views > 0)
      // Strip the internal `views` scratch field before returning.
      .map(({ views: _views, ...rest }) => rest)
  );
}
