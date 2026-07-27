/**
 * Leaf module for the trending-feed row shape + its source→thumbnail-type
 * mapper.
 *
 * WHY THIS FILE EXISTS — it breaks a value-level import cycle, not a style
 * preference. `TrendingNowSection` renders `AddToPlannerSlideout`, and
 * `AddToPlannerSlideout` needed `trendingThumbType` (a VALUE, not just a type)
 * back from `TrendingNowSection`. That mutual `import` made the two modules a
 * strongly-connected component in the bundle graph, so whichever one the
 * bundler evaluates second reads a `const`/`class` binding from a partner that
 * has not finished evaluating yet — a temporal dead zone. In production that
 * surfaced as `ReferenceError: Cannot access 'sW' before initialization`
 * (also 'sH', 'sB', 's_' — the minified name differs per deploy), recorded as
 * client/runtime CLIENT_UNHANDLED_REJECTION on route "/campaigns/:id", which
 * loads this component pair. A pure leaf — no imports from either partner —
 * gives both a single evaluation order and removes the cycle at the root.
 *
 * `components/inspiration/__tests__/no-import-cycles.test.ts` fails the build
 * if a cycle is reintroduced here or anywhere else in the inspiration tree.
 */
import type { SelfHealingThumbSource } from "@/lib/inspiration/thumbnail-proxy";
import type { ReferenceVideoType } from "@/lib/planner/reference-video";

/**
 * Map a trending-feed row's source model to the self-healing thumbnail
 * endpoint's source type. The feed is primarily TrendVideo but pads with
 * PublicCreatorVideos (getTrendingFeed); the thumbnail route resolves the id
 * against the model named by `type`, so a padded row MUST be resolved as
 * PUBLIC_CREATOR_VIDEO or it 404s into a blank tile. Exported for direct test.
 *
 * The return type is the INTERSECTION of the thumbnail-source union and the
 * reference-video enum: the two values this mapper produces are members of
 * both, so the one mapping doubles as the `type` for the reference-video
 * PATCH + transcript hook (AddToPlannerSlideout) without a cast.
 */
export function trendingThumbType(
  source: "TREND_VIDEO" | "PUBLIC_CREATOR",
): SelfHealingThumbSource & ReferenceVideoType {
  return source === "PUBLIC_CREATOR" ? "PUBLIC_CREATOR_VIDEO" : "TREND_VIDEO";
}

export interface TrendingItem {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  creatorHandle: string;
  caption: string | null;
  hook: string | null;
  format: string | null;
  thumbnailUrl: string | null;
  postUrl: string;
  viewCount: number;
  velocity: number;
  trendScore: number;
  direction: "rising" | "played-out" | "steady";
  /**
   * ISO 8601 — when the video was actually POSTED, not when we scraped the
   * row. Null when unknown (never happened in production as of 2026-07-26,
   * but the API stays defensive — see trending-feed.ts). A null MUST render
   * as omitted, never as a scrape date or an epoch-derived "56 years ago".
   */
  postedAt: string | null;
  /**
   * Which model this row came from. The feed is PRIMARILY TrendVideo, but it
   * pads with admin-curated PublicCreatorVideos when the trend corpus is thin
   * (getTrendingFeed). The thumbnail endpoint resolves by source model, so a
   * padded row's id must be looked up in PublicCreatorVideo — NOT TrendVideo —
   * or it 404s into a blank tile (the exact bug when ingest goes stale and the
   * feed is mostly padded).
   */
  source: "TREND_VIDEO" | "PUBLIC_CREATOR";
}
