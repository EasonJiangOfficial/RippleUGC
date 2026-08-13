/**
 * "Qualified videos" — a video counts when it (1) passed the campaign's base
 * pay view minimum and (2) was NOT marked irrelevant by the brand.
 *
 * Both halves reuse EXISTING sources of truth rather than inventing a third
 * definition:
 *   - view minimum + cross-platform view aggregation: the SAME
 *     `groupPayViews`/`resolveViewAggregationMode` pair the pay cycle, the
 *     brand earnings breakdown and the dashboard earnings all resolve a
 *     video's payable views through (lib/pay-aggregate.ts). Convention:
 *     `basePayMinViews <= 0` means "no minimum" — every video passes (the
 *     documented convention in lib/pay-overrides.ts and the
 *     `Campaign.basePayMinViews` column comment in prisma/schema.prisma).
 *   - "not marked irrelevant": `markedIrrelevantAt == null`, the SAME filter
 *     the per-creator Top Videos route hides brand-marked-irrelevant videos
 *     with (app/api/brand/creators/[id]/top-videos/route.ts →
 *     lib/community/dashboard/content.ts::aggregateTopVideos's
 *     `hideMarkedIrrelevant` opt-in).
 *
 * ponytail: gates on the CAMPAIGN's basePayMinViews, not a per-creator
 * CreatorPaymentOverride-adjusted threshold (lib/pay-overrides.ts) — the
 * brief that requested this KPI calls it "the campaign's view minimum"
 * (singular), and a brand has exactly one campaign
 * (lib/brand-campaign.ts::getOrCreateBrandCampaign). Add override-awareness
 * if a brand ever asks why one creator's video reads unqualified despite
 * passing their own custom per-creator minimum.
 */
import {
  groupPayViews,
  resolveViewAggregationMode,
  type ViewAggregationMode,
} from "@/lib/pay-aggregate";

/** Minimal PlatformPost row the qualification gate needs. */
export interface QualifiedVideoPostRow {
  /** PlatformPost id — the de-dup key for a standalone (non-cross-posted) row. */
  id: string;
  /** Shared UnifiedVideo id when this row is one platform copy of a
   *  cross-posted video; null for a standalone post. */
  unifiedVideoId: string | null;
  viewCount: number;
  /** Non-null = brand- or creator-marked irrelevant; never qualifies. */
  markedIrrelevantAt: Date | null;
}

/** Campaign fields the qualification gate needs. */
export interface QualifiedVideoCampaignConfig {
  /** 0 = no minimum set (every non-irrelevant video qualifies). */
  basePayMinViews: number;
  viewAggregationMode?: string | null;
}

/**
 * Count de-duped videos passing BOTH qualification halves. `rows` should be
 * the SAME post rows already fetched for the other Overview tiles — no
 * second query. De-dup groups by `unifiedVideoId` (cross-platform copies of
 * one video collapse to one payable-views figure via `groupPayViews`,
 * mirroring the real pay path); a standalone row groups alone, matching
 * `buildPlatformVideos`'s convention (lib/community/dashboard/content.ts).
 */
export function countQualifiedVideos(
  rows: readonly QualifiedVideoPostRow[],
  campaign: QualifiedVideoCampaignConfig,
): number {
  const mode: ViewAggregationMode = resolveViewAggregationMode({
    viewAggregationMode: campaign.viewAggregationMode ?? null,
  });
  const minViews = campaign.basePayMinViews;

  const groups = new Map<string, number[]>();
  for (const r of rows) {
    if (r.markedIrrelevantAt != null) continue; // never qualifies
    const key = r.unifiedVideoId ? `uv:${r.unifiedVideoId}` : `post:${r.id}`;
    const existing = groups.get(key);
    if (existing) existing.push(r.viewCount);
    else groups.set(key, [r.viewCount]);
  }

  let qualified = 0;
  for (const viewCounts of groups.values()) {
    const payableViews = groupPayViews(viewCounts, mode);
    if (minViews <= 0 || payableViews >= minViews) qualified++;
  }
  return qualified;
}
