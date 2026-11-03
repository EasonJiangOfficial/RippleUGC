/**
 * Notion-style two-level grouping for the post planner.
 *
 * Top-level group: creative-production phase (`CreativePhase` enum from
 * prisma/schema.prisma — see lib/planner/creative-phase.ts).
 * Sub-group: brand label (campaign.brand.brandName ?? campaign.name).
 *
 * The grouping is pure / synchronous so it can be unit tested without a
 * DOM, React, or a database.
 *
 * NOTE — the underlying `PostStatus` enum is still exported and still
 * drives the small secondary badge on each planner row (so creators see
 * worker-side state), but it no longer drives section grouping.
 */

import {
  coerceCreativePhase,
  PHASE_ORDER,
  type CreativePhase,
} from "./creative-phase";

// ─── PostStatus mirror (secondary badge only) ───────────────────────────────

export const POST_STATUSES = [
  "PENDING_APPROVAL",
  "SCHEDULED",
  "PUBLISHING",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
  "FAILED",
  "CANCELLED",
  "REJECTED",
] as const;

export type PostStatus = (typeof POST_STATUSES)[number];

export interface StatusPillStyle {
  label: string;
  className: string;
}

export const STATUS_PILL_STYLES: Readonly<Record<PostStatus, StatusPillStyle>> = {
  PENDING_APPROVAL: { label: "In review", className: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  SCHEDULED: { label: "Scheduled", className: "bg-blue-500/15 text-blue-700 dark:text-blue-300" },
  PUBLISHING: { label: "Posting", className: "bg-violet-500/15 text-violet-700 dark:text-violet-300" },
  PUBLISHED: { label: "Published", className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  PARTIALLY_PUBLISHED: { label: "Partial error", className: "bg-red-500/15 text-red-700 dark:text-red-300" },
  FAILED: { label: "Failed", className: "bg-red-500/15 text-red-700 dark:text-red-300" },
  REJECTED: { label: "Rejected", className: "bg-red-500/10 text-red-600 dark:text-red-400" },
  CANCELLED: { label: "Cancelled", className: "bg-black/5 dark:bg-white/10 text-themed-muted" },
};

export function coerceStatus(raw: string): PostStatus {
  if ((POST_STATUSES as ReadonlyArray<string>).includes(raw)) {
    return raw as PostStatus;
  }
  return "SCHEDULED";
}

// ─── Input shapes ───────────────────────────────────────────────────────────

export interface PlannerCampaign {
  id: string;
  name: string;
  color: string | null;
  brandId: string | null;
  brand?: { id: string; brandName: string | null } | null;
}

export interface PlannerPostTarget {
  viewCount: number | null;
  connectedAccount: { platform: string; username?: string } | null;
  remoteScheduledFor?: string | null;
  providerStatus?: string | null;
  providerPermalink?: string | null;
}

export interface PlannerPost {
  id: string;
  status: string;
  /** CreativePhase — drives section grouping. Server-default NOT_STARTED. */
  creativePhase?: string | null;
  description: string | null;
  scheduledAt: string;
  campaignId: string | null;
  video?: { id: string; thumbnailUrl: string | null } | null;
  targets?: PlannerPostTarget[];
  /**
   * FIX 4 — DnD-driven row order within a phase section. Optional on
   * the type because synthetic placeholder rows and legacy clients
   * don't carry it.
   */
  sortOrder?: number | null;
}

// ─── Output shapes ──────────────────────────────────────────────────────────

export interface BrandGroup {
  key: string;
  label: string;
  color: string;
  posts: PlannerPost[];
}

export interface PhaseGroup {
  phase: CreativePhase;
  totalPosts: number;
  brandGroups: BrandGroup[];
}

/** @deprecated Legacy alias. Use `PhaseGroup`. */
export type StatusGroup = PhaseGroup;

// ─── Pure helpers ───────────────────────────────────────────────────────────

/**
 * The label a post with no campaign carries. Exported because it is a SENTINEL,
 * not copy: the only string in this function that is not a brand's own name, so
 * a localised board can tell "no campaign" apart from a campaign that happens
 * to be called that. Do not translate it HERE — the value is also a grouping
 * key and is compared, lower-cased, elsewhere.
 */
export const UNCATEGORIZED_BRAND_LABEL = "uncategorized";

export function brandLabelForCampaign(campaign: PlannerCampaign | undefined | null): string {
  if (!campaign) return UNCATEGORIZED_BRAND_LABEL;
  const fromBrand = campaign.brand?.brandName?.trim();
  if (fromBrand) return fromBrand.toLowerCase();
  return campaign.name.trim().toLowerCase();
}

export function brandGroupKey(campaign: PlannerCampaign | undefined | null): string {
  if (!campaign) return "uncategorized";
  return campaign.brandId ?? campaign.id;
}

/**
 * The order rows render in inside a deal group: sortOrder DESC, then
 * scheduledAt DESC, then id. Exported so the drop rebalance re-codes exactly
 * this order (lib/planner/sort-order.ts `buildFlatDropRebalancePlan`).
 */
export function compareGroupedPosts(
  a: { readonly id: string; readonly sortOrder?: number | null; readonly scheduledAt?: string | null },
  b: { readonly id: string; readonly sortOrder?: number | null; readonly scheduledAt?: string | null },
): number {
  const sa = a.sortOrder ?? -Infinity;
  const sb = b.sortOrder ?? -Infinity;
  if (sa !== sb) return sb - sa;
  const ta = new Date(a.scheduledAt ?? 0).getTime();
  const tb = new Date(b.scheduledAt ?? 0).getTime();
  if (ta !== tb) return tb - ta;
  return a.id.localeCompare(b.id);
}

/**
 * Build the full two-level structure: posts grouped by creative phase,
 * then by brand. Empty phase groups are skipped.
 */
export function groupPosts(
  posts: ReadonlyArray<PlannerPost>,
  campaigns: ReadonlyArray<PlannerCampaign>,
): PhaseGroup[] {
  const campaignMap = new Map<string, PlannerCampaign>();
  for (const c of campaigns) campaignMap.set(c.id, c);

  const byPhase = new Map<CreativePhase, Map<string, BrandGroup>>();

  for (const post of posts) {
    const phase = coerceCreativePhase(post.creativePhase);
    const campaign = post.campaignId ? campaignMap.get(post.campaignId) ?? null : null;
    const groupKey = brandGroupKey(campaign);
    const label = brandLabelForCampaign(campaign);
    const color = campaign?.color ?? "#6b7280";

    let brandBucket = byPhase.get(phase);
    if (!brandBucket) {
      brandBucket = new Map<string, BrandGroup>();
      byPhase.set(phase, brandBucket);
    }
    const existing = brandBucket.get(groupKey);
    if (existing) {
      existing.posts.push(post);
    } else {
      brandBucket.set(groupKey, { key: groupKey, label, color, posts: [post] });
    }
  }

  const result: PhaseGroup[] = [];
  const seen = new Set<CreativePhase>();
  for (const phase of PHASE_ORDER) {
    seen.add(phase);
    const brandBucket = byPhase.get(phase);
    if (!brandBucket || brandBucket.size === 0) continue;
    const brandGroups = [...brandBucket.values()]
      .map((g) => ({
        ...g,
        // FIX 4 — render order is sortOrder DESC. Falls back to
        // scheduledAt DESC for legacy rows that haven't been touched
        // since the backfill (sortOrder === undefined / null) so the
        // existing newest-first feel survives.
        //
        // Hardening #9 — sortOrder AND scheduledAt can both legitimately
        // tie (duplicate sortOrders are a known accepted transient; equal
        // scheduledAt slots are normal). Array.sort is stable, but that
        // only preserves whatever order the rows ARRIVED in — it can't
        // manufacture determinism the server didn't already provide. Add
        // an `id` tiebreak so a full tie still sorts the same way every
        // time, matching the server's `orderBy` in app/api/posts/route.ts.
        posts: [...g.posts].sort(compareGroupedPosts),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const totalPosts = brandGroups.reduce((acc, g) => acc + g.posts.length, 0);
    if (totalPosts === 0) continue;
    result.push({ phase, totalPosts, brandGroups });
  }

  const extras = [...byPhase.keys()].filter((s) => !seen.has(s)).sort();
  for (const phase of extras) {
    const brandBucket = byPhase.get(phase);
    if (!brandBucket || brandBucket.size === 0) continue;
    const brandGroups = [...brandBucket.values()]
      .map((g) => ({
        ...g,
        // FIX 4 — render order is sortOrder DESC. Falls back to
        // scheduledAt DESC for legacy rows that haven't been touched
        // since the backfill (sortOrder === undefined / null) so the
        // existing newest-first feel survives.
        //
        // Hardening #9 — see the identical comment on the block above:
        // add an `id` tiebreak so a full sortOrder+scheduledAt tie is
        // still deterministic.
        posts: [...g.posts].sort(compareGroupedPosts),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const totalPosts = brandGroups.reduce((acc, g) => acc + g.posts.length, 0);
    if (totalPosts === 0) continue;
    result.push({ phase, totalPosts, brandGroups });
  }

  return result;
}

// ─── Slideout arg derivation ────────────────────────────────────────────────

export interface SlideoutArgs {
  campaignId: string;
  date: string;
  postId: string;
}

export function deriveSlideoutArgs(post: PlannerPost, todayFallback: string): SlideoutArgs {
  const scheduled = new Date(post.scheduledAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = Number.isNaN(scheduled.getTime())
    ? todayFallback
    : `${scheduled.getFullYear()}-${pad(scheduled.getMonth() + 1)}-${pad(scheduled.getDate())}`;
  return { campaignId: post.campaignId ?? "", date, postId: post.id };
}

export function totalViewsForPost(post: PlannerPost): number {
  if (!post.targets || post.targets.length === 0) return 0;
  // Best platform, never the sum of a cross-posted video's copies.
  return post.targets.reduce((acc, t) => Math.max(acc, t.viewCount ?? 0), 0);
}

export function platformsForPost(post: PlannerPost): string[] {
  if (!post.targets || post.targets.length === 0) return [];
  const set = new Set<string>();
  for (const t of post.targets) {
    const p = t.connectedAccount?.platform;
    if (!p) continue;
    set.add(p.toLowerCase());
  }
  return [...set].sort();
}

// `PHASE_PILL_STYLES` is deliberately NOT re-exported here any more: it moved
// to `components/posts/phase-pill-styles.ts` because its Tailwind class
// literals were being purged from `lib/`. Re-exporting it through a lib module
// would let a consumer import it from a path that makes it look lib-owned
// again, which is how it would drift back.
export {
  CREATIVE_PHASES,
  PHASE_ORDER,
  ACTIVE_PHASES,
  coerceCreativePhase,
  type CreativePhase,
} from "./creative-phase";
