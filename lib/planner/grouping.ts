/**
 * Notion-style two-level grouping for the post planner.
 *
 * Top-level group: post status (PostStatus enum from prisma/schema.prisma).
 * Sub-group: brand label (campaign.brand.brandName ?? campaign.name).
 *
 * The grouping is pure / synchronous so it can be unit tested without
 * a DOM, React, or a database.
 */

// ─── PostStatus enum mirror ─────────────────────────────────────────────────
// Mirrors the Prisma `PostStatus` enum exactly (prisma/schema.prisma:319).
// Keep this list in sync if the enum changes.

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

/**
 * Display order for top-level status groups.
 *
 * Active states first (things the user needs to act on), then terminal
 * states (no more work to do).
 */
export const STATUS_ORDER: ReadonlyArray<PostStatus> = [
  "PUBLISHING",
  "SCHEDULED",
  "PENDING_APPROVAL",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
  "FAILED",
  "REJECTED",
  "CANCELLED",
];

/** Whether a status group should default to expanded. */
export const ACTIVE_STATUSES: ReadonlySet<PostStatus> = new Set<PostStatus>([
  "PUBLISHING",
  "SCHEDULED",
  "PENDING_APPROVAL",
]);

/** Status pill label + Tailwind color classes (Notion-style). */
export interface StatusPillStyle {
  label: string;
  /** Pill background + text classes (no border). */
  className: string;
}

export const STATUS_PILL_STYLES: Readonly<Record<PostStatus, StatusPillStyle>> = {
  PENDING_APPROVAL: {
    label: "In review",
    className: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  },
  SCHEDULED: {
    label: "Scheduled",
    className: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  },
  PUBLISHING: {
    label: "Posting",
    className: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  },
  PUBLISHED: {
    label: "Published",
    className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  },
  PARTIALLY_PUBLISHED: {
    label: "Partial",
    className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  FAILED: {
    label: "Failed",
    className: "bg-red-500/15 text-red-700 dark:text-red-300",
  },
  REJECTED: {
    label: "Rejected",
    className: "bg-red-500/10 text-red-600 dark:text-red-400",
  },
  CANCELLED: {
    label: "Cancelled",
    className: "bg-black/5 dark:bg-white/10 text-themed-muted",
  },
};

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
  connectedAccount: {
    platform: string;
  } | null;
}

export interface PlannerPost {
  id: string;
  status: string; // PostStatus or unknown — coerced below
  description: string | null;
  scheduledAt: string;
  campaignId: string | null;
  video?: {
    id: string;
    thumbnailUrl: string | null;
  } | null;
  targets?: PlannerPostTarget[];
}

// ─── Output shapes ──────────────────────────────────────────────────────────

export interface BrandGroup {
  /** Stable key used for collapse state. */
  key: string;
  /** Display label, lowercased like Notion ("liftoff", "phrasly"). */
  label: string;
  /** Hex color from the underlying campaign (for the pill dot). */
  color: string;
  /** Underlying posts, pre-sorted by scheduledAt desc. */
  posts: PlannerPost[];
}

export interface StatusGroup {
  status: PostStatus;
  /** Sum of posts across all brand groups. */
  totalPosts: number;
  brandGroups: BrandGroup[];
}

// ─── Pure helpers ───────────────────────────────────────────────────────────

/**
 * Coerce a raw status string into a known `PostStatus`. Unknown values
 * fall back to "SCHEDULED" so we never silently drop posts — better to
 * show them in a reasonable bucket than vanish.
 */
export function coerceStatus(raw: string): PostStatus {
  if ((POST_STATUSES as ReadonlyArray<string>).includes(raw)) {
    return raw as PostStatus;
  }
  return "SCHEDULED";
}

/**
 * Brand label for a campaign:
 *   1. campaign.brand.brandName (set on brand campaigns)
 *   2. campaign.name (creator-only campaigns)
 *   3. "Uncategorized" (post with no campaign)
 *
 * Notion screenshot has lowercase pill text — we lowercase here to keep
 * the visual identity consistent. Underlying campaign name is preserved
 * elsewhere if we need it.
 */
export function brandLabelForCampaign(
  campaign: PlannerCampaign | undefined | null,
): string {
  if (!campaign) return "uncategorized";
  const fromBrand = campaign.brand?.brandName?.trim();
  if (fromBrand) return fromBrand.toLowerCase();
  return campaign.name.trim().toLowerCase();
}

/**
 * Stable brand-group key. Brand-id when a campaign is part of a brand
 * (multiple campaigns merge into one brand row), else campaign-id so
 * each personal campaign is its own group.
 */
export function brandGroupKey(
  campaign: PlannerCampaign | undefined | null,
): string {
  if (!campaign) return "uncategorized";
  return campaign.brandId ?? campaign.id;
}

/**
 * Build the full two-level structure: posts grouped by status, then by brand.
 *
 * Rules:
 *   - Sort top-level by `STATUS_ORDER`. Unknown statuses (shouldn't happen
 *     after coerceStatus) appear at the end alphabetically.
 *   - Sort brand groups alphabetically by label.
 *   - Sort posts within a brand by scheduledAt DESC (newest first — matches
 *     how Notion shows the most-relevant rows up top).
 *   - Empty status groups are skipped entirely (caller can rely on
 *     `result.length` for "how many groups to render").
 */
export function groupPosts(
  posts: ReadonlyArray<PlannerPost>,
  campaigns: ReadonlyArray<PlannerCampaign>,
): StatusGroup[] {
  const campaignMap = new Map<string, PlannerCampaign>();
  for (const c of campaigns) campaignMap.set(c.id, c);

  // Bucket: status -> brandKey -> { label, color, posts[] }
  const byStatus = new Map<
    PostStatus,
    Map<string, BrandGroup>
  >();

  for (const post of posts) {
    const status = coerceStatus(post.status);
    const campaign = post.campaignId ? campaignMap.get(post.campaignId) ?? null : null;
    const groupKey = brandGroupKey(campaign);
    const label = brandLabelForCampaign(campaign);
    const color = campaign?.color ?? "#6b7280";

    let brandBucket = byStatus.get(status);
    if (!brandBucket) {
      brandBucket = new Map<string, BrandGroup>();
      byStatus.set(status, brandBucket);
    }
    const existing = brandBucket.get(groupKey);
    if (existing) {
      existing.posts.push(post);
    } else {
      brandBucket.set(groupKey, {
        key: groupKey,
        label,
        color,
        posts: [post],
      });
    }
  }

  // Build output in STATUS_ORDER, skipping empty groups.
  const result: StatusGroup[] = [];

  const seen = new Set<PostStatus>();
  for (const status of STATUS_ORDER) {
    seen.add(status);
    const brandBucket = byStatus.get(status);
    if (!brandBucket || brandBucket.size === 0) continue;

    const brandGroups = [...brandBucket.values()]
      .map((g) => ({
        ...g,
        posts: [...g.posts].sort(
          (a, b) =>
            new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime(),
        ),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));

    const totalPosts = brandGroups.reduce((acc, g) => acc + g.posts.length, 0);
    if (totalPosts === 0) continue;
    result.push({ status, totalPosts, brandGroups });
  }

  // Any unknown statuses that snuck in (shouldn't happen after coerce, but
  // defensive). Append at the end, alphabetical.
  const extras = [...byStatus.keys()].filter((s) => !seen.has(s)).sort();
  for (const status of extras) {
    const brandBucket = byStatus.get(status);
    if (!brandBucket || brandBucket.size === 0) continue;
    const brandGroups = [...brandBucket.values()]
      .map((g) => ({
        ...g,
        posts: [...g.posts].sort(
          (a, b) =>
            new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime(),
        ),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const totalPosts = brandGroups.reduce((acc, g) => acc + g.posts.length, 0);
    if (totalPosts === 0) continue;
    result.push({ status, totalPosts, brandGroups });
  }

  return result;
}

// ─── Slideout arg derivation ────────────────────────────────────────────────

export interface SlideoutArgs {
  campaignId: string;
  /** Local "yyyy-MM-dd" derived from post.scheduledAt. */
  date: string;
  postId: string;
}

/**
 * Derive the (campaignId, localDate, postId) arguments to pass to the
 * existing PlannerSlideout when a planner row is clicked.
 *
 * `date` is in LOCAL time (not UTC) — this matches the legacy planner
 * convention and keeps the slideout's date picker on the right day for
 * users outside UTC.
 *
 * If `post.scheduledAt` is unparsable we fall back to `todayFallback` so
 * we never pass NaN-formatted strings to the slideout.
 */
export function deriveSlideoutArgs(
  post: PlannerPost,
  todayFallback: string,
): SlideoutArgs {
  const scheduled = new Date(post.scheduledAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = Number.isNaN(scheduled.getTime())
    ? todayFallback
    : `${scheduled.getFullYear()}-${pad(scheduled.getMonth() + 1)}-${pad(
        scheduled.getDate(),
      )}`;
  return {
    campaignId: post.campaignId ?? "",
    date,
    postId: post.id,
  };
}

/**
 * Aggregate view count across a post's PostTargets. PUBLISHED rows show
 * this in the Notion-style "Views" column.
 */
export function totalViewsForPost(post: PlannerPost): number {
  if (!post.targets || post.targets.length === 0) return 0;
  return post.targets.reduce((acc, t) => acc + (t.viewCount ?? 0), 0);
}

/**
 * Unique set of normalized platform identifiers for a post (used to render
 * the small icon strip in the platform column).
 *
 * Returns lowercase platform names — caller maps to icons.
 */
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
