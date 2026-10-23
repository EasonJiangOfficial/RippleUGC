/**
 * Named TS types for the BRAND OVERVIEW band (GET /api/brand/overview) — the
 * range-filterable hero metrics (Videos · Views · Audience · Payouts · CPM)
 * with per-platform IG/TT/YT splits and a pay-cycle range option.
 *
 * CLIENT-SAFE: types only, no prisma/server import. The server aggregation
 * lives in `lib/brand/overview.ts` (server-only); the client section
 * (`app/brand/dashboard/BrandOverviewSection.tsx`) imports ONLY this module.
 * All money fields are already serialized from Prisma.Decimal via `toNum` at
 * the boundary — no Decimal ever reaches the client.
 */

import type { KpiDelta } from "@/lib/community/dashboard-types";

/**
 * Time-range preset for the brand Overview band. Extends the Top-Videos
 * presets ({@link import("@/lib/community/dashboard-types").TopVideosRange})
 * with `"cycle"` — a window pinned to one of the brand's pay cycles
 * (`?cycleId=`). `day`/`week`/`month` are trailing windows ending "now"
 * (last 24h / 7d / 30d by `postedAt`); `all` applies no window; `custom`
 * pairs with explicit `start`/`end` ISO dates (end inclusive of its day).
 */
export type BrandOverviewRange =
  | "all"
  | "day"
  | "week"
  | "month"
  | "cycle"
  | "custom";

/** Client-facing period selected by the shared Overview band. */
export interface BrandOverviewPeriod {
  range: BrandOverviewRange;
  start: string;
  end: string;
  cycleId: string | null;
}

/** Per-platform split rendered as the IG/TT/YT/FB chips under a hero number.
 *  The FACEBOOK chip renders only when its value is non-zero, so FB-less
 *  brands see the band exactly as before. */
export interface OverviewPlatformSplit {
  INSTAGRAM: number;
  TIKTOK: number;
  YOUTUBE: number;
  FACEBOOK: number;
}

/** One ranged hero metric: the headline total + its per-platform split. */
export interface OverviewMetric {
  total: number;
  byPlatform: OverviewPlatformSplit;
}

/**
 * De-duped QUALIFIED videos in range: passed the campaign's base pay view
 * minimum AND were not marked irrelevant (lib/brand/qualified-videos.ts).
 * `viewMinimum` echoes the campaign's `basePayMinViews` this count was gated
 * on — 0 means no minimum was set (so `total` equals every relevant video
 * posted in range); the client renders a different caption for that case
 * rather than leaving the reason implicit.
 */
export interface QualifiedVideosMetric {
  total: number;
  viewMinimum: number;
}

/**
 * Ranged payouts rollup from the brand's Payment rows. `paid` is settled money
 * (SENT/CONFIRMED), `pending` is committed-but-unsettled (PENDING/APPROVED);
 * FAILED rows count in neither. `total` = paid + pending. No per-platform
 * split — a Payment is per-creator, not per-platform — so the Payouts tile
 * shows Paid/Pending chips instead.
 */
export interface OverviewPayouts {
  total: number;
  paid: number;
  pending: number;
}

/**
 * One pay cycle in the "Cycle ▾" dropdown. Current (OPEN) cycles list first,
 * then recent past ones, each labeled by its date range on the client.
 */
export interface OverviewCycleOption {
  id: string;
  /** Owning campaign's display name (dropdown context), or null if deleted. */
  campaignName: string | null;
  periodStart: string; // ISO
  periodEnd: string; // ISO
  status: "OPEN" | "CLOSED" | "PAID";
}

/**
 * Trailing-window deltas (current vs the equal-length prior window). Present
 * ONLY for `day`/`week`/`month` — all-time has no prior period, and a
 * custom/cycle window's "prior period" is not a comparison the owner asked
 * for — so the tiles hide the ▲/▼ pill for those ranges. Audience is a
 * point-in-time snapshot and payouts are settlement events, so neither
 * carries a delta.
 */
export interface OverviewDeltas {
  videos: KpiDelta;
  views: KpiDelta;
}

/** Full GET /api/brand/overview response. */
export interface BrandOverviewData {
  /** The range the server actually resolved (echoes the request). */
  range: BrandOverviewRange;
  /** Resolved window bounds (ISO); null side = unbounded (e.g. all-time). */
  start: string | null;
  end: string | null;
  /** Echo of the resolved cycle when `range === "cycle"`, else null. */
  cycleId: string | null;
  /** De-duped videos posted in range (one cross-posted UnifiedVideo = 1;
   *  `byPlatform` de-dupes within each platform). */
  videos: OverviewMetric;
  /** Total reach: every in-range post's views (cross-platform copies each
   *  count — matches the dashboard's views convention). */
  views: OverviewMetric;
  /** De-duped videos in range that passed the view minimum AND are not
   *  marked irrelevant — brand-only (money/relevance are per-campaign
   *  concepts the community lens has no single campaign to gate on). */
  qualifiedVideos: QualifiedVideosMetric;
  /** CURRENT followers across the brand's connected accounts — a snapshot,
   *  NOT windowed by the range (follower history isn't stored). */
  audience: OverviewMetric;
  payouts: OverviewPayouts;
  /** Trailing-window deltas; null for all-time/custom/cycle (documented on
   *  {@link OverviewDeltas}). */
  deltas: OverviewDeltas | null;
  /** The brand's pay cycles for the Cycle ▾ dropdown — current first. */
  cycles: OverviewCycleOption[];
}

/**
 * Time-range preset for the COMMUNITY Overview band — the brand presets minus
 * `"cycle"` (a pay-cycle window is a money construct; the community lens is
 * money-free, so its selector never offers it).
 */
export type CommunityOverviewRange = Exclude<BrandOverviewRange, "cycle">;

/** Community variant of the selected Overview period (no pay-cycle range). */
export interface CommunityOverviewPeriod {
  range: CommunityOverviewRange;
  start: string;
  end: string;
  cycleId: null;
}

/**
 * Full GET /api/community/overview response — the MONEY-FREE port of
 * {@link BrandOverviewData} for the community dashboard's Overview band:
 * NO `payouts`, NO `cycles`, NO `cycleId` (pay constructs never cross to the
 * community lens), plus the community's own `members` headline (the roster is
 * THE community metric the brand band has no equivalent for).
 */
export interface CommunityOverviewData {
  /** The range the server actually resolved (echoes the request). */
  range: CommunityOverviewRange;
  /** Resolved window bounds (ISO); null side = unbounded (e.g. all-time). */
  start: string | null;
  end: string | null;
  /** Same semantics as {@link BrandOverviewData.videos}, community-scoped. */
  videos: OverviewMetric;
  /** Same semantics as {@link BrandOverviewData.views}, community-scoped. */
  views: OverviewMetric;
  /** Same semantics as {@link BrandOverviewData.audience} — followers across
   *  ALL the members' connected accounts (no brand-campaign pin). */
  audience: OverviewMetric;
  /** Current community roster size — a point-in-time snapshot (membership
   *  history isn't range-filtered here), so it carries no delta. */
  members: { total: number };
  /**
   * LEADER-ONLY total payouts across all members (sum of Payment by member
   * creatorId). The one money figure the community lens surfaces — owner-
   * requested for the leader dashboard. Still NEVER sent on the member-facing
   * path. Optional so older callers/tests stay valid.
   */
  payouts?: OverviewPayouts;
  /** Trailing-window deltas; null for all-time/custom. */
  deltas: OverviewDeltas | null;
}
