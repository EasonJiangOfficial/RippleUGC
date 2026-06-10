/**
 * Pure, client-safe model helpers for the creator-share donut band:
 * Top-10-plus-Others bucketing and the STABLE per-creator color assignment
 * shared by every card (same creator = same hue everywhere).
 *
 * No React/recharts/prisma imports — node-env unit-testable. The section /
 * card components consume these; the server rollup lives in
 * `lib/community/dashboard/creator-shares.ts`.
 */
import type { CreatorShareRollup } from "@/lib/community/dashboard-types";

/** Max named creators per donut — ranks 11+ collapse into "Others". */
export const TOP_CREATOR_LIMIT = 10;

/** Slice/legend id reserved for the aggregated "Others" bucket. */
export const OTHERS_ID = "__others__";

/** Muted slice color for the "Others" bucket (never assigned to a creator). */
export const OTHERS_COLOR = "var(--chart-neutral)";

/**
 * Ten distinct hues for the Top-10 creators, sourced from the shared
 * `--chart-*` palette so the band re-themes for light/dark like every other
 * visual. Entries 9–10 are `color-mix` blends of the base ramp (indigo
 * between blue/violet, orange between amber/rose) so a FULL Top-10 legend
 * stays distinct without adding new CSS variables.
 */
export const CREATOR_SHARE_PALETTE: readonly string[] = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
  "var(--chart-7)",
  "var(--chart-8)",
  "color-mix(in srgb, var(--chart-1) 45%, var(--chart-3) 55%)",
  "color-mix(in srgb, var(--chart-5) 55%, var(--chart-8) 45%)",
];

/**
 * Deterministic creatorId → color assignment shared by EVERY card in the
 * band. Creators are ranked by the payload's headline metric (all-platform
 * `totalViews` desc, then `videos` desc, then `creatorId` asc — a TOTAL
 * order) and assigned palette hues in rank order, so:
 *  - the same creator gets the SAME color on every card in a render, and
 *  - the global Top 10 — the creators most likely to appear in every donut —
 *    get the 10 distinct hues (ranks 11+ wrap the palette).
 */
export function buildCreatorColorMap(
  creators: readonly CreatorShareRollup[],
): Map<string, string> {
  const ranked = [...creators].sort((a, b) => {
    if (b.totalViews !== a.totalViews) return b.totalViews - a.totalViews;
    if (b.videos !== a.videos) return b.videos - a.videos;
    return a.creatorId < b.creatorId ? -1 : a.creatorId > b.creatorId ? 1 : 0;
  });
  return new Map(
    ranked.map((c, i) => [
      c.creatorId,
      CREATOR_SHARE_PALETTE[i % CREATOR_SHARE_PALETTE.length],
    ]),
  );
}

/** One creator's value for a single card's metric. */
export interface ShareEntry {
  creatorId: string;
  name: string | null;
  value: number;
}

/** One bucketed slice — `id` is a creatorId or {@link OTHERS_ID}. */
export interface ShareSlice {
  id: string;
  label: string;
  value: number;
}

/** A card's bucketed slices + the center total (sum of every slice). */
export interface ShareBucket {
  slices: ShareSlice[];
  total: number;
}

/**
 * Rank a card's entries by value desc (creatorId asc tie-break — stable) and
 * bucket: the top `limit` become named slices, ranks `limit+1`+ collapse into
 * one trailing "Others" slice. Zero/negative values are dropped (no invisible
 * slices / zero legend rows); `total` sums every kept slice INCLUDING Others,
 * so the center readout always equals the legend sum.
 */
export function bucketTopCreators(
  entries: readonly ShareEntry[],
  limit = TOP_CREATOR_LIMIT,
): ShareBucket {
  const ranked = entries
    .filter((e) => e.value > 0)
    .sort((a, b) => {
      if (b.value !== a.value) return b.value - a.value;
      return a.creatorId < b.creatorId ? -1 : a.creatorId > b.creatorId ? 1 : 0;
    });

  const top = ranked.slice(0, limit);
  const othersValue = ranked
    .slice(limit)
    .reduce((sum, e) => sum + e.value, 0);

  const slices: ShareSlice[] = top.map((e) => ({
    id: e.creatorId,
    label: e.name?.trim() || "Unknown Creator",
    value: e.value,
  }));
  if (othersValue > 0) {
    slices.push({ id: OTHERS_ID, label: "Others", value: othersValue });
  }

  return {
    slices,
    total: slices.reduce((sum, s) => sum + s.value, 0),
  };
}
